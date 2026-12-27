// Notices when the video goes to a new scene, so Follow (follow.js) lets go instead of following whatever is there now.
// Works on tiny copies of the picture; no video or page access (tested in test/track.test.mjs).

const N = 32;

/** px: a 64 × 64 RGBA picture → its 32 × 32 copy, one plane per colour. */
export function shrink(px, side = 64) {
  const out = new Float32Array(N * N * 3), f = side / N;
  for (let y = 0; y < side; y++) for (let x = 0; x < side; x++) {
    const i = (y * side + x) * 4, k = ((y / f) | 0) * N + ((x / f) | 0);
    for (let c = 0; c < 3; c++) out[c * N * N + k] += px[i + c] / (f * f);
  }
  return out;
}

function match(a, b, dx, dy) {
  const x0 = Math.max(0, dx), x1 = N + Math.min(0, dx), y0 = Math.max(0, dy), y1 = N + Math.min(0, dy), n = (x1 - x0) * (y1 - y0);
  let ab = 0, aa = 0, bb = 0;
  for (let c = 0; c < 3; c++) {
    let sa = 0, sb = 0, p = 0, q = 0, r = 0;
    for (let y = y0; y < y1; y++) for (let x = x0; x < x1; x++) {
      const u = a[(c * N + y) * N + x], v = b[(c * N + y - dy) * N + x - dx];
      sa += u; sb += v; p += u * v; q += u * u; r += v * v;
    }
    ab += p - sa * sb / n; aa += q - sa * sa / n; bb += r - sb * sb / n;
  }
  return ab / (Math.sqrt(aa * bb) + 3000);
}
/** How alike two pictures are, -1 … 1. Not fooled by a moving camera (small shifts) or by a flash (brightness). */
export function alike(a, b, reach = 4) {
  let best = match(a, b, 0, 0);
  if (best > 0.92) return best;
  for (let dy = -reach; dy <= reach; dy++) for (let dx = -reach; dx <= reach; dx++) if (dx || dy) best = Math.max(best, match(a, b, dx, dy));
  return best;
}
export function change(a, b) { let s = 0; for (let i = 0; i < a.length; i++) s += Math.abs(a[i] - b[i]); return s / a.length; }
function flat(a) {                                       // black, or one plain colour
  let s = 0, q = 0;
  for (const v of a) s += v;
  s /= a.length;
  for (const v of a) q += (v - s) ** 2;
  return s < 20 && Math.sqrt(q / a.length) < 5;
}

/** Is m a mix of a and b (a·p + b·q)? A moving picture isn't: things are in new places in it, not see-through. */
function mix(a, m, b) {
  let ma = 0, mm = 0, mb = 0;
  const n = a.length;
  for (let i = 0; i < n; i++) { ma += a[i]; mm += m[i]; mb += b[i]; }
  ma /= n; mm /= n; mb /= n;
  let aa = 0, bb = 0, ab = 0, am = 0, bm = 0, vm = 0;
  for (let i = 0; i < n; i++) { const x = a[i] - ma, y = b[i] - mb, z = m[i] - mm; aa += x * x; bb += y * y; ab += x * y; am += x * z; bm += y * z; vm += z * z; }
  const det = aa * bb - ab * ab;
  if (det < aa * bb * 0.05) return 0;
  const p = (am * bb - bm * ab) / det, q = (bm * aa - am * ab) / det;
  return p > 0.2 && q > 0.2 && p < 0.85 && q < 0.85 ? (p * am + q * bm) / vm : 0;
}

export class SceneWatch {
  constructor() { this.prev = null; this.usual = 0.03; this.old = []; }

  /**
   * whole = the picture now (from shrink()), t = its time in the video, s.
   * skipped = the viewer jumped to another moment. Returns why this is a new scene, or ''.
   */
  next(whole, t, skipped = false) {
    const p = this.prev;
    this.prev = whole;
    if (!p) { this.old = [{ t, whole }]; return ''; }
    const s = alike(p, whole), d = change(p, whole);
    if (skipped) { this.old = [{ t, whole }]; return s < 0.5 && d > 8 ? 'skip' : ''; }
    if (s < 0.58 && d > 10) return 'cut';
    // Two shots framed alike: a smaller step, but far out of line with the pictures before it.
    if (s < 0.8 && d > 10 && 1 - s > 7 * this.usual) return 'cut';
    this.usual += (Math.max(0.01, 1 - s) - this.usual) * 0.15;
    // Fades and dissolves are slow, so look back over the last two seconds.
    if (flat(whole) && !flat(this.old[0].whole)) return 'fade';
    if (t - this.old[this.old.length - 1].t >= 0.12) {
      this.old.push({ t, whole });
      while (this.old.length > 1 && t - this.old[1].t >= 2) this.old.shift();
      for (const span of [0.6, 1.1, 2]) if (this.blended(span)) return 'dissolve';
    }
    return '';
  }

  blended(span) {
    const o = this.old, b = o[o.length - 1];
    const at = (t) => o.reduce((x, y) => (Math.abs(y.t - t) < Math.abs(x.t - t) ? y : x));
    if (b.t - o[0].t < span * 0.9) return false;
    const a = at(b.t - span), m = at(b.t - span / 2);
    if (a === m || m === b || change(a.whole, b.whole) < 10 || alike(a.whole, b.whole, 2) > BLEND.unlike) return false;
    return mix(a.whole, m.whole, b.whole) > BLEND.fit;
  }
}
export const BLEND = { unlike: 0.55, fit: 0.92 };
