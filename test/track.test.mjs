// Follow: does the tracker stay on the picked thing? Pictures are drawn here, so the right answer is known exactly.
import assert from 'node:assert';
import { Tracker, SIDE, fft2 } from '../src/track.js';
import { SceneWatch, shrink } from '../src/cut.js';

let seed = 7;
const rnd = () => { seed = (seed * 1664525 + 1013904223) >>> 0; return seed / 4294967296; };
/** A smooth, colourful texture of the given size. */
function texture(w, h, cell, base, swing) {
  const gw = Math.ceil(w / cell) + 2, gh = Math.ceil(h / cell) + 2;
  const g = Float32Array.from({ length: gw * gh * 3 }, (_, i) => base[i % 3] + (rnd() - 0.5) * swing);
  const out = new Uint8ClampedArray(w * h * 3);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const fx = x / cell, fy = y / cell, x0 = fx | 0, y0 = fy | 0, a = fx - x0, b = fy - y0;
    for (let c = 0; c < 3; c++) {
      const at = (u, v) => g[(v * gw + u) * 3 + c];
      out[(y * w + x) * 3 + c] = (at(x0, y0) * (1 - a) + at(x0 + 1, y0) * a) * (1 - b) + (at(x0, y0 + 1) * (1 - a) + at(x0 + 1, y0 + 1) * a) * b;
    }
  }
  return out;
}
const W = 640, H = 360;
const street = texture(W, H, 14, [120, 125, 115], 150), other = texture(W, H, 22, [90, 80, 130], 170);
const thing = texture(64, 64, 9, [150, 110, 90], 190);

/** draw(i) → what picture i shows: { x, y, size, post, bg }. */
export function world(draw, noise = 10) {
  const now = { s: null, n: 0 };
  const colour = (x, y, out) => {
    const { s } = now;
    if (s.post && x > s.post[0] && x < s.post[1]) { out[0] = 60; out[1] = 62; out[2] = 66; return; }
    const u = (x - s.x) / s.size + 0.5, v = (y - s.y) / s.size + 0.5;
    const on = s.x != null && u >= 0 && u < 1 && v >= 0 && v < 1;
    const t = on ? thing : s.bg || street;
    const k = on ? ((v * 64 | 0) * 64 + (u * 64 | 0)) * 3 : (Math.max(0, Math.min(H - 1, y | 0)) * W + Math.max(0, Math.min(W - 1, x | 0))) * 3;
    out[0] = t[k]; out[1] = t[k + 1]; out[2] = t[k + 2];
  };
  const grab = (rects) => {
    const out = new Uint8ClampedArray(rects.length * SIDE * SIDE * 4), c = [0, 0, 0];
    rects.forEach((r, n) => {
      const st = r.s / SIDE;
      for (let y = 0; y < SIDE; y++) for (let x = 0; x < SIDE; x++) {
        const o = ((n * SIDE + y) * SIDE + x) * 4;
        let R = 0, G = 0, B = 0;
        for (let q = 0; q < 4; q++) { colour(r.x - r.s / 2 + (x + 0.25 + (q & 1) / 2) * st, r.y - r.s / 2 + (y + 0.25 + (q >> 1) / 2) * st, c); R += c[0]; G += c[1]; B += c[2]; }
        const e = (rnd() - 0.5) * noise;
        out[o] = R / 4 + e; out[o + 1] = G / 4 + e; out[o + 2] = B / 4 + e; out[o + 3] = 255;
      }
    });
    return out;
  };
  return { grab, show(i) { now.s = draw(i); return now.s; } };
}
function follow(draw, frames, opts = {}) {
  const w = world(draw, opts.noise), a = w.show(0);
  const t = new Tracker({ x: a.x, y: a.y, w: a.size * 0.9, h: a.size * 0.9 }, { w: W, h: H }, w.grab);
  const log = [];
  for (let i = 1; i < frames; i++) {
    const s = w.show(i);
    t.step(!!s.jump);
    log.push({ i, err: s.x == null ? null : Math.hypot(t.x - s.x, t.y - s.y), ex: t.x - s.x, lost: t.lost, k: t.k, peak: t.seen.peak, sharp: t.seen.sharp, hue: t.seen.hue });
  }
  return log;
}
const worst = (l) => Math.max(...l.map((f) => f.err));
const show = process.env.SHOW;
const say = (name, l) => show && console.log(name, 'worst', worst(l.filter((f) => f.err != null)).toFixed(1), 'lost', l.filter((f) => f.lost).length, 'min peak', Math.min(...l.map((f) => f.peak)).toFixed(2), 'min sharp', Math.min(...l.map((f) => f.sharp)).toFixed(1));

{ // The transform and its inverse give the input back.
  const n = SIDE * SIDE / 4, re = Float32Array.from({ length: n }, rnd), im = new Float32Array(n), was = re.slice();
  fft2(re, im, -1); fft2(re, im, 1);
  assert(re.every((v, i) => Math.abs(v / n - was[i]) < 1e-4), 'fft round trip');
}
{ // Walking around: stays on it, and steadily (what shakes here shakes the whole zoomed picture).
  const l = follow((i) => ({ x: 200 + 120 * Math.sin(i / 40), y: 180 + 60 * Math.sin(i / 27), size: 56 }), 300);
  say('walk', l);
  assert(worst(l) < 3 && !l.some((f) => f.lost), `walking: worst ${worst(l)}`);
}
{ // Standing still: hardly any shaking.
  const l = follow(() => ({ x: 300, y: 180, size: 56 }), 120).slice(20);
  const m = l.reduce((s, f) => s + f.ex, 0) / l.length, sd = Math.sqrt(l.reduce((s, f) => s + (f.ex - m) ** 2, 0) / l.length);
  if (show) console.log('still sd', sd.toFixed(3), 'mean', m.toFixed(2));
  assert(sd < 0.35 && Math.abs(m) < 1.5, `still: shakes ${sd}`);
}
{ // Fast: up to 14 px per picture for a thing of 56 px.
  const l = follow((i) => ({ x: 320 + 230 * Math.sin(i / 16.5), y: 180, size: 56 }), 220);
  say('fast', l);
  assert(worst(l) < 14 && !l.some((f) => f.lost), `fast: worst ${worst(l)}`);
}
{ // Coming closer: twice as big at the end.
  const l = follow((i) => ({ x: 320 + 40 * Math.sin(i / 30), y: 180, size: 50 * (1 + i / 200) }), 200);
  say('closer', l); if (show) console.log('  size', l.at(-1).k.toFixed(2), 'should be 2');
  assert(worst(l) < 8 && Math.abs(l.at(-1).k - 2) < 0.35, `closer: worst ${worst(l)}, size ${l.at(-1).k}`);
}
{ // Small: 16 px.
  const l = follow((i) => ({ x: 320 + 90 * Math.sin(i / 40), y: 180, size: 16 }), 200, { noise: 6 });
  say('small', l);
  assert(worst(l) < 5, `small: worst ${worst(l)}`);
}
{ // Behind a post for about 25 pictures, out on the other side.
  const l = follow((i) => ({ x: 120 + 2.6 * i, y: 180, size: 50, post: [280, 345] }), 170);
  say('post', l);
  assert(l.slice(-25).every((f) => !f.lost && f.err < 5), 'found again behind the post');
}
{ // Leaves the picture, comes back somewhere else. Must say it is lost meanwhile, and not settle on anything.
  const l = follow((i) => (i < 60 ? { x: 420 + 5 * i, y: 200, size: 54 } : i < 160 ? { x: null } : { x: 150, y: 120, size: 54 }), 230);
  say('away', l);
  assert(l.slice(80, 158).every((f) => f.lost), 'knows it is gone');
  assert(l.slice(-30).every((f) => !f.lost && f.err < 5), 'found when it came back');
}
{ // The video skips: same thing, other place.
  const l = follow((i) => (i < 40 ? { x: 120, y: 100, size: 54 } : { x: 500, y: 260, size: 54, jump: i === 40 }), 70);
  say('skip', l);
  assert(l.slice(-20).every((f) => !f.lost && f.err < 5), 'found after a skip');
}
{ // Another scene without it: lost, and stays lost.
  const l = follow((i) => (i < 40 ? { x: 220, y: 150, size: 54 } : { x: null, bg: other }), 160);
  say('cut', l);
  assert(l.slice(50).every((f) => f.lost), 'does not follow something else in another scene');
}
// ---------------------------------------------------------------------------------------------- new scenes (src/cut.js)
{
  const pic = (tex, shift, light = 1) => {
    const px = new Uint8ClampedArray(64 * 64 * 4);
    for (let y = 0; y < 64; y++) for (let x = 0; x < 64; x++) {
      const k = ((y * 5.6 | 0) * W + Math.min(W - 1, (x * 9 + shift) | 0)) * 3, o = (y * 64 + x) * 4;
      for (let c = 0; c < 3; c++) px[o + c] = tex[k + c] * light + (rnd() - 0.5) * 8;
      px[o + 3] = 255;
    }
    return shrink(px);
  };
  const A = texture(W, H, 90, [120, 125, 115], 200), B = texture(W, H, 110, [90, 80, 130], 200);
  const blend = (a, b, q) => a.map((v, i) => v * (1 - q) + b[i] * q);
  const run = (n, f) => { const w = new SceneWatch(); for (let i = 0; i < n; i++) { const r = w.next(f(i), i / 25, false); if (r) return [i, r]; } return null; };
  assert.deepEqual(run(90, (i) => (i < 40 ? pic(A, i) : pic(B, 0))), [40, 'cut'], 'a cut, on the very picture');
  assert.equal(run(120, (i) => pic(A, i * 0.5)), null, 'a turning camera is not a new scene');
  assert.equal(run(60, (i) => pic(A, 0, i === 30 ? 1.6 : 1)), null, 'nor is a flash');
  for (const len of [12, 25, 50]) {
    const r = run(150, (i) => blend(pic(A, i * 0.3), pic(B, 0), Math.max(0, Math.min(1, (i - 50) / len))));
    assert(r && r[0] <= 50 + len + 30, `dissolve of ${len} pictures: ${r}`);
  }
  const f = run(150, (i) => (i < 70 ? pic(A, 0, Math.max(0, 1 - Math.max(0, i - 40) / 20)) : pic(B, 0, Math.min(1, (i - 70) / 20))));
  assert(f && f[0] <= 72, `through black: ${f}`);
  const w = new SceneWatch(); w.next(pic(A, 0), 1);
  assert.equal(w.next(pic(A, 20), 30, true), '', 'a skip within the scene');
  assert.equal(w.next(pic(B, 0), 60, true), 'skip', 'a skip to another scene');
}
console.log('track: all good');
