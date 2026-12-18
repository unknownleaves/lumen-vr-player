// Recognise VR / 3D layouts from the picture itself, for videos whose name and metadata say nothing.
//
// Works on a small grey (luma) copy of one frame, about 256 px wide. Pure functions, no DOM, so it runs
// in the player and in Node tests alike. Signals:
//   stereo     – two copies of the same view side by side (SBS) or stacked (TB). Compared on edge maps,
//                block by block, each block allowed its own sideways shift (parallax differs with depth).
//   fisheye    – a round picture with dark corners and content right up to the sides.
//   equirect   – (360°) the left and right edges join up seamlessly, and/or the top and bottom rows are
//                smeared sideways (the poles of a sphere stretched across the whole width);
//                (180°) square eyes and the same smeared poles.
// Ordinary videos are never switched to VR on aspect ratio alone: a 2:1 film needs the seam or pole
// evidence too.

export const SENSE_WIDTH = 256;

/** RGBA pixels (ImageData.data) → Float32Array luma 0..1. */
export function toLuma(rgba, w, h) {
  const L = new Float32Array(w * h);
  for (let i = 0, j = 0; i < L.length; i++, j += 4) L[i] = (0.2126 * rgba[j] + 0.7152 * rgba[j + 1] + 0.0722 * rgba[j + 2]) / 255;
  return L;
}

/** Size to sample a video frame at, keeping its shape. */
export function senseSize(vw, vh) {
  const s = Math.min(1, SENSE_WIDTH / Math.max(vw, vh / 1.0));
  return { w: Math.max(32, Math.round(vw * s)), h: Math.max(32, Math.round(vh * s)) };
}

function sub(L, W, x0, y0, w, h) {
  const out = new Float32Array(w * h);
  for (let y = 0; y < h; y++) out.set(L.subarray((y0 + y) * W + x0, (y0 + y) * W + x0 + w), y * w);
  return out;
}

function flip(a, w, h, horizontal) {
  const out = new Float32Array(w * h);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) out[y * w + x] = horizontal ? a[y * w + (w - 1 - x)] : a[(h - 1 - y) * w + x];
  return out;
}

function stats(a) {
  let s = 0, s2 = 0;
  for (let i = 0; i < a.length; i++) { s += a[i]; s2 += a[i] * a[i]; }
  const m = s / a.length;
  return { mean: m, std: Math.sqrt(Math.max(0, s2 / a.length - m * m)) };
}

/** Gradient magnitude (edge map). */
function edges(a, w, h) {
  const e = new Float32Array(w * h);
  for (let y = 1; y < h - 1; y++) for (let x = 1; x < w - 1; x++) {
    const i = y * w + x;
    e[i] = Math.abs(a[i + 1] - a[i - 1]) + Math.abs(a[i + w] - a[i - w]);
  }
  return e;
}

/**
 * How alike two equal-size views are once parallax is allowed for: the median, over a grid of blocks, of the
 * best edge-map correlation at any sideways shift up to ±maxShift. ~0.9 for real stereo pairs, ~0.2 for unrelated pictures.
 */
export function pairSimilarity(A, B, w, h) {
  const ea = edges(A, w, h), eb = edges(B, w, h);
  const GX = 4, GY = 4, bw = Math.floor(w / GX), bh = Math.floor(h / GY);
  const maxShift = Math.max(2, Math.round(w * 0.06));
  const scores = [];
  let textured = 0;
  for (let gy = 0; gy < GY; gy++) for (let gx = 0; gx < GX; gx++) {
    const x0 = gx * bw, y0 = gy * bh;
    // Block statistics on A.
    let sa = 0, sa2 = 0, n = 0;
    for (let y = y0 + 1; y < y0 + bh - 1; y++) for (let x = x0; x < x0 + bw; x++) { const v = ea[y * w + x]; sa += v; sa2 += v * v; n++; }
    const ma = sa / n, va = sa2 / n - ma * ma;
    if (va < 3e-4) continue;                                  // plain or blurry block: tells us nothing
    textured++;
    let best = -1;
    for (let dx = -maxShift; dx <= maxShift; dx++) {
      let sb = 0, sb2 = 0, sab = 0, m = 0;
      for (let y = y0 + 1; y < y0 + bh - 1; y++) {
        for (let x = x0; x < x0 + bw; x++) {
          const xb = x + dx;
          if (xb < 0 || xb >= w) continue;
          const a = ea[y * w + x], b = eb[y * w + xb];
          sb += b; sb2 += b * b; sab += a * b; m++;
        }
      }
      if (m < n * 0.6) continue;
      const mb = sb / m, vb = sb2 / m - mb * mb;
      if (vb < 1e-5) continue;
      // Correlation, using A's statistics over the whole block (close enough; shifts are small).
      const r = (sab / m - ma * mb) / Math.sqrt(va * vb);
      if (r > best) best = r;
    }
    scores.push(best);
  }
  if (textured < 2) return null;                              // too little detail in this frame to judge
  scores.sort((p, q) => p - q);
  const med = scores[Math.floor(scores.length / 2)];
  // With only a few detailed blocks (a title card with a logo in each half) the match must be near-perfect.
  if (textured < 6 && med < 0.9) return null;
  return med;
}

/** Dark, plain corners with picture reaching the sides = a fisheye circle. Returns 0..1. */
export function fisheyeScore(E, w, h) {
  const cx = (w - 1) / 2, cy = (h - 1) / 2, R = Math.min(w, h) / 2;
  const sample = (fx, fy) => E[Math.min(h - 1, Math.max(0, Math.round(cy + fy * R))) * w + Math.min(w - 1, Math.max(0, Math.round(cx + fx * R)))];
  // Corners: points outside the circle along the diagonals.
  const corner = [];
  for (const sx of [-1, 1]) for (const sy of [-1, 1]) for (const t of [0.8, 0.86, 0.92, 0.97]) corner.push(sample(sx * t, sy * t));
  // Inside: a ring at 0.6–0.85 of the radius, all the way round.
  const inside = [];
  for (let k = 0; k < 48; k++) { const a = (k / 48) * Math.PI * 2; for (const r of [0.6, 0.75, 0.85]) inside.push(sample(Math.cos(a) * r, Math.sin(a) * r)); }
  const c = stats(Float32Array.from(corner)), i = stats(Float32Array.from(inside));
  if (c.mean > 0.08 || c.std > 0.04) return 0;               // corners aren't dark and plain
  // Picture must reach the left/right/top/bottom of the circle (a letterboxed film is dark at top/bottom there).
  const sides = [sample(-0.9, 0), sample(0.9, 0), sample(0, -0.9), sample(0, 0.9)];
  const lit = sides.filter((v) => v > c.mean + 0.06).length;
  if (lit < 3) return 0;
  return Math.max(0, Math.min(1, (i.mean - c.mean - 0.05) / 0.15));
}

/** Left and right edges join up (a full 360° panorama wraps). Returns the edge mismatch relative to an ordinary column step; ~1 = seamless. */
export function seamRatio(E, w, h) {
  let seam = 0, step = 0, steps = 0;
  const colL = new Float32Array(h);
  for (let y = 0; y < h; y++) {
    const row = y * w;
    seam += Math.abs(E[row] - E[row + w - 1]);
    colL[y] = E[row];
    for (let x = 1; x < w; x += 4) { step += Math.abs(E[row + x] - E[row + x - 1]); steps++; }
  }
  if (stats(colL).std < 0.03) return null;                    // plain edge (black border, sky): can't tell
  return (seam / h) / Math.max(1e-4, step / steps);
}

/**
 * Pole stretch: in the top and bottom bands of an equirectangular picture, horizontal detail is smeared
 * (one point of the sphere spread over the whole width) while vertical detail is not. Returns the ratio of
 * (horizontal / vertical detail) in the middle band to the same in the polar bands; >~1.8 suggests poles.
 */
export function poleStretch(E, w, h) {
  const band = (y0, y1) => {
    let gh = 0, gv = 0;
    for (let y = Math.max(1, y0); y < Math.min(h - 1, y1); y++) for (let x = 1; x < w - 1; x++) {
      const i = y * w + x;
      gh += Math.abs(E[i + 1] - E[i - 1]);
      gv += Math.abs(E[i + w] - E[i - w]);
    }
    return { gh, gv };
  };
  const bh = Math.max(2, Math.round(h * 0.1));
  const top = band(0, bh), bot = band(h - bh, h), mid = band(Math.round(h * 0.4), Math.round(h * 0.6));
  const px = (w - 2) * bh;
  const polar = { gh: top.gh + bot.gh, gv: top.gv + bot.gv };
  if (polar.gv / (2 * px) < 0.004 || mid.gv < 1e-3) return null; // bands too plain (letterbox, sky)
  return (mid.gh / mid.gv) / Math.max(1e-3, polar.gh / polar.gv);
}

/**
 * Analyse one frame. L = luma (toLuma), w×h its size.
 * Returns { stereo, projection, confidence 0..1, scores } — or null when the frame is too dark or plain to judge.
 */
export function analyzeFrame(L, w, h) {
  const all = stats(L);
  if (all.std < 0.012 || all.mean < 0.03) return null;       // black, blank or fading

  // --- stereo layout ---
  // Black bars of a letterboxed film are identical in both halves; compare only the picture between them.
  const plainRow = (y) => { const r = stats(L.subarray(y * w, y * w + w)); return r.mean < 0.05 && r.std < 0.02; };
  let y0 = 0, y1 = h;
  while (y0 < h * 0.3 && plainRow(y0)) y0++;
  while (y1 > h * 0.7 && plainRow(y1 - 1)) y1--;
  const hw = Math.floor(w / 2), hh = Math.floor(h / 2);
  const sh = y1 - y0;
  const left = sub(L, w, 0, y0, hw, sh), right = sub(L, w, hw, y0, hw, sh);
  const upper = sub(L, w, 0, 0, w, hh), lower = sub(L, w, 0, hh, w, hh);
  const sbs = pairSimilarity(left, right, hw, sh);
  const tb = pairSimilarity(upper, lower, w, hh);
  let stereo = 'mono', stereoConf = 0;
  const STEREO_MIN = 0.72;  // measured: real stereo pairs ≥ 0.77, ordinary pictures ≤ 0.70
  // Guards against look-alikes: a centred symmetric object (its halves are mirror images) and repeating
  // textures (every part looks like every other, so both layouts score high). Both scores must be measurable.
  // When one comparison can't be measured (a mostly blank title card), the other must be near-perfect.
  const sbsOk = sbs != null && (tb != null ? sbs >= STEREO_MIN && sbs > tb + 0.15 : sbs >= 0.9);
  const tbOk = tb != null && (sbs != null ? tb >= STEREO_MIN && tb > sbs + 0.15 : tb >= 0.9);
  {
    if (sbsOk) {
      const mirror = pairSimilarity(left, flip(right, hw, sh, true), hw, sh);
      if (mirror == null || sbs > mirror + 0.15) { stereo = 'sbs'; stereoConf = sbs; }
    } else if (tbOk) {
      const mirror = pairSimilarity(upper, flip(lower, w, hh, false), w, hh);
      if (mirror == null || tb > mirror + 0.15) { stereo = 'tb'; stereoConf = tb; }
    }
  }

  // --- projection, judged on one eye ---
  const ew = stereo === 'sbs' ? hw : w, eh = stereo === 'tb' ? hh : h;
  const eye = stereo === 'mono' ? L : sub(L, w, 0, 0, ew, eh);
  const eyeAR = ew / eh, totalAR = w / h;
  const fish = fisheyeScore(eye, ew, eh);
  const seam = seamRatio(eye, ew, eh);
  const pole = poleStretch(eye, ew, eh);

  let projection = 'flat', projConf = 0;
  // Fisheye VR is shot with twin lenses, so a single round picture (a microscope or eye scan, a porthole shot) isn't trusted.
  if (fish > 0.5 && eyeAR > 0.8 && eyeAR < 1.25 && stereo === 'sbs') { projection = 'fisheye180'; projConf = fish; }
  else if (eyeAR > 1.8 && eyeAR < 2.25) {
    // 360° candidate: needs evidence, a 2:1 film isn't a panorama.
    const seamOk = seam != null && seam < 1.6, poleOk = pole != null && pole > 1.8;
    if (seamOk && poleOk) { projection = 'equi360'; projConf = 0.95; }
    else if (seamOk && seam < 1.1) { projection = 'equi360'; projConf = 0.75; }
    else if (poleOk && pole > 2.6) { projection = 'equi360'; projConf = 0.7; }
    else if (stereo === 'tb') { projection = 'equi360'; projConf = 0.6; } // 2:1 eyes stacked: the usual 3D 360 layout
  } else if (eyeAR > 0.85 && eyeAR < 1.18) {
    // Mono 180° is rare; on its own the pole signal must be strong (silhouettes and night skies reach ~2).
    const poleOk = pole != null && pole > (stereo === 'mono' ? 2.4 : 1.8) && !(stereo === 'mono' && fish > 0.5);
    if (poleOk) { projection = 'equi180'; projConf = Math.min(0.95, 0.5 + (pole - 1.8) / 2); }
    // Square side-by-side eyes on a 2:1 frame is how VR180 is shipped; flat 3D films use 16:9-shaped frames.
    else if (stereo === 'sbs' && totalAR > 1.9 && totalAR < 2.15) { projection = 'equi180'; projConf = 0.6; }
  }

  // A frame that gave no measurable evidence at all says nothing (rather than "2D").
  if (sbs == null && tb == null && seam == null && pole == null && fish === 0) return null;
  const confidence = projection === 'flat' ? stereoConf : stereo === 'mono' ? projConf : Math.max(projConf, stereoConf);
  return { stereo, projection, confidence, scores: { sbs, tb, fish, seam, pole, eyeAR, totalAR } };
}

/**
 * Combine several frames' verdicts (early frames are often black or titles). Returns the layout seen
 * most often among frames that could be judged, once at least `need` frames agree; else null.
 */
export function vote(results, need = 2) {
  const tally = new Map();
  for (const r of results) {
    if (!r) continue;
    const k = r.projection + '|' + r.stereo;
    const t = tally.get(k) || { n: 0, conf: 0, projection: r.projection, stereo: r.stereo };
    t.n++; t.conf += r.confidence;
    tally.set(k, t);
  }
  let best = null;
  for (const t of tally.values()) if (!best || t.n > best.n || (t.n === best.n && t.conf > best.conf)) best = t;
  if (!best || best.n < need) return null;
  return { projection: best.projection, stereo: best.stereo, confidence: best.conf / best.n, frames: best.n };
}
