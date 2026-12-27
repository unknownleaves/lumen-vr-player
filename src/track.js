// Follow: keeps track of something the viewer picked in a flat video, so the zoomed view can stay on it.
// No AI model: a correlation filter learns what the picked thing looks like (edges and colours), finds it again in
// every new picture and keeps learning slowly, next to a colour count that copes with things that turn or bend.
// Plain data handling only (tested in test/track.test.mjs); app.js supplies the pictures and moves the view.
//
// Positions are pixels of one eye's picture, y down. grab(rects) gets [{ x, y, s }] (centre and side of squares)
// and returns SIDE × SIDE RGBA pictures, one after the other, rows top first.

export const SIDE = 64;
const N = 32, LOG = 5, NN = N * N, CH = 12, BINS = 9;
const GROW = 1.035;
const LAMBDA = 1e-3, LEARN = 0.018, LEARN_COLOR = 0.035, COLOR = 0.25;
const EDGE = 1.4, AROUND = 0.5;       // how far past the box counts as the thing itself; how firmly its surroundings are refused

// ------------------------------------------------------------------------------------------------ FFT, N × N
const cosT = new Float32Array(N / 2), sinT = new Float32Array(N / 2), rev = new Uint8Array(N);
for (let i = 0; i < N / 2; i++) { cosT[i] = Math.cos(2 * Math.PI * i / N); sinT[i] = Math.sin(2 * Math.PI * i / N); }
for (let i = 0; i < N; i++) { let r = 0; for (let b = 0; b < LOG; b++) if (i & (1 << b)) r |= (N / 2) >> b; rev[i] = r; }
const lr = new Float32Array(N), li = new Float32Array(N);

function line(re, im, at, step, sign) {
  for (let i = 0; i < N; i++) { const k = at + rev[i] * step; lr[i] = re[k]; li[i] = im[k]; }
  for (let len = 2; len <= N; len <<= 1) {
    const half = len >> 1, ts = N / len;
    for (let i = 0; i < N; i += len) {
      for (let j = 0, t = 0; j < half; j++, t += ts) {
        const a = i + j, b = a + half, c = cosT[t], s = sign * sinT[t];
        const xr = lr[b] * c - li[b] * s, xi = lr[b] * s + li[b] * c;
        lr[b] = lr[a] - xr; li[b] = li[a] - xi;
        lr[a] += xr; li[a] += xi;
      }
    }
  }
  for (let i = 0; i < N; i++) { const k = at + i * step; re[k] = lr[i]; im[k] = li[i]; }
}
/** In place; sign -1 = forward, +1 = inverse (not divided by N²). */
export function fft2(re, im, sign) {
  for (let y = 0; y < N; y++) line(re, im, y * N, 1, sign);
  for (let x = 0; x < N; x++) line(re, im, x, N, sign);
}

const hann = new Float32Array(NN);
for (let y = 0; y < N; y++) for (let x = 0; x < N; x++) {
  hann[y * N + x] = 0.25 * (1 - Math.cos(2 * Math.PI * (x + 0.5) / N)) * (1 - Math.cos(2 * Math.PI * (y + 0.5) / N));
}

// ------------------------------------------------------------------------------------------------ what a picture looks like
const around = Array.from({ length: CH }, () => new Float32Array(NN));
const gray = new Float32Array(SIDE * SIDE), energy = new Float32Array(NN);
const feat = Array.from({ length: CH }, () => new Float32Array(NN));

// Direction of an edge in BINS steps over half a turn, from a table (atan2 is slow).
const ATAN = Float32Array.from({ length: 257 }, (_, i) => Math.atan(i / 256) / Math.PI * BINS);
function angle(x, y) {
  if (y < 0) { x = -x; y = -y; }
  const ax = x < 0 ? -x : x;
  const a = ax >= y ? ATAN[(y / ax * 256 + 0.5) | 0] : BINS / 2 - ATAN[(ax / y * 256 + 0.5) | 0];
  return x < 0 ? BINS - a : a;
}

/** Edge directions, brightness and colour per 2 × 2 pixels, faded towards the borders. */
function describe(px, at) {
  for (const f of feat) f.fill(0);
  const [lum, rg, by] = [feat[9], feat[10], feat[11]];
  let mean = 0;
  for (let i = 0, k = at; i < SIDE * SIDE; i++, k += 4) {
    const r = px[k], g = px[k + 1], b = px[k + 2], c = ((Math.floor(i / SIDE) >> 1) * N) + ((i % SIDE) >> 1);
    const l = (0.299 * r + 0.587 * g + 0.114 * b) / 255;
    gray[i] = l; mean += l;
    lum[c] += l / 4; rg[c] += (r - g) / 510; by[c] += (b - (r + g) / 2) / 510;
  }
  mean /= SIDE * SIDE;
  for (let y = 0; y < SIDE; y++) {
    const up = y ? -SIDE : 0, down = y < SIDE - 1 ? SIDE : 0;
    for (let x = 0; x < SIDE; x++) {
      const i = y * SIDE + x;
      const gx = gray[i + (x < SIDE - 1 ? 1 : 0)] - gray[i - (x ? 1 : 0)], gy = gray[i + down] - gray[i + up];
      const m = Math.sqrt(gx * gx + gy * gy);
      if (m < 1e-4) continue;
      const p = angle(gx, gy), b0 = p | 0, f = p - b0, c = (y >> 1) * N + (x >> 1);
      feat[b0 % BINS][c] += m * (1 - f); feat[(b0 + 1) % BINS][c] += m * f;
    }
  }
  for (let c = 0; c < NN; c++) { let e = 0; for (let b = 0; b < BINS; b++) e += feat[b][c]; energy[c] = e; }
  for (let y = 0; y < N; y++) for (let x = 0; x < N; x++) {
    let e = 0, n = 0;
    for (let v = Math.max(0, y - 2); v <= Math.min(N - 1, y + 2); v++) for (let u = Math.max(0, x - 2); u <= Math.min(N - 1, x + 2); u++) { e += energy[v * N + u]; n++; }
    const c = y * N + x, k = hann[c] / (e / n * 2 + 0.08);
    for (let b = 0; b < BINS; b++) feat[b][c] *= k;
    lum[c] = (lum[c] - mean) * hann[c]; rg[c] *= 2 * hann[c]; by[c] *= 2 * hann[c];
  }
}

/** Spectra of all channels; two real channels share one transform. */
function spectra(out) {
  for (let c = 0; c < CH; c += 2) {
    const p = work.re, q = work.im;
    p.set(feat[c]); q.set(feat[c + 1]);
    fft2(p, q, -1);
    const a = out[c], b = out[c + 1];
    for (let y = 0; y < N; y++) for (let x = 0; x < N; x++) {
      const i = y * N + x, j = ((N - y) & (N - 1)) * N + ((N - x) & (N - 1));
      a.re[i] = (p[i] + p[j]) / 2; a.im[i] = (q[i] - q[j]) / 2;
      b.re[i] = (q[i] + q[j]) / 2; b.im[i] = (p[j] - p[i]) / 2;
    }
  }
}
const pair = () => ({ re: new Float32Array(NN), im: new Float32Array(NN) });
const work = pair(), Z = Array.from({ length: CH }, pair);

// ------------------------------------------------------------------------------------------------ the tracker
export class Tracker {
  /** box: { x, y, w, h } with x, y its centre. */
  constructor(box, size, grab) {
    this.grab = grab; this.W = size.w; this.H = size.h;
    this.x = box.x; this.y = box.y;
    this.w0 = Math.max(10, box.w); this.h0 = Math.max(10, box.h); this.k = 1;
    const p = (this.w0 + this.h0) * 0.75;
    this.side0 = Math.sqrt((this.w0 + p) * (this.h0 + p));
    this.vx = 0; this.vy = 0; this.bad = 0; this.lost = false; this.missing = 0; this.scan = 0;
    this.A = Array.from({ length: CH }, pair); this.B = new Float32Array(NN);
    // Target response: a small bump at the origin.
    const sg = Math.sqrt(this.w0 * this.h0) / this.side0 * N / 14;
    this.Y = pair();
    for (let y = 0; y < N; y++) for (let x = 0; x < N; x++) {
      const dx = x < N / 2 ? x : x - N, dy = y < N / 2 ? y : y - N;
      this.Y.re[y * N + x] = Math.exp(-(dx * dx + dy * dy) / (2 * sg * sg));
    }
    fft2(this.Y.re, this.Y.im, -1);
    // Only the thing itself is learned; what surrounds it is learned as "not this".
    this.mask = new Float32Array(NN);
    const mw = this.w0 / this.side0 * N / 2, mh = this.h0 / this.side0 * N / 2, soft = (d, r) => Math.max(0, Math.min(1, (r * EDGE - d) / (r * 0.5) + 0.5));
    for (let y = 0; y < N; y++) for (let x = 0; x < N; x++) this.mask[y * N + x] = soft(Math.abs(x + 0.5 - N / 2), mw) * soft(Math.abs(y + 0.5 - N / 2), mh);
    this.fg = new Float32Array(4096); this.bg = new Float32Array(4096);
    this.prob = new Float32Array(NN); this.sum = new Float32Array((N + 1) * (N + 1)); this.resp = new Float32Array(NN);
    this.learn(1, 1);
  }

  get w() { return this.w0 * this.k; }
  get h() { return this.h0 * this.k; }
  get side() { return this.side0 * this.k; }

  learn(rate, colorRate) {
    const px = this.grab([{ x: this.x, y: this.y, s: this.side }]);
    const { Y, A, B, mask } = this, q = 1 - rate;
    describe(px, 0);
    for (let c = 0; c < CH; c++) { const f = feat[c], o = around[c]; for (let i = 0; i < NN; i++) { const v = f[i]; f[i] = v * mask[i]; o[i] = v - f[i]; } }
    spectra(Z);
    for (let i = 0; i < NN; i++) B[i] *= q;
    for (let c = 0; c < CH; c++) {
      const zr = Z[c].re, zi = Z[c].im, ar = A[c].re, ai = A[c].im;
      for (let i = 0; i < NN; i++) {
        // conj(Y) · X
        ar[i] = ar[i] * q + rate * (Y.re[i] * zr[i] + Y.im[i] * zi[i]);
        ai[i] = ai[i] * q + rate * (Y.re[i] * zi[i] - Y.im[i] * zr[i]);
        B[i] += rate * (zr[i] * zr[i] + zi[i] * zi[i]);
      }
    }
    for (let c = 0; c < CH; c++) feat[c].set(around[c]);
    spectra(Z);
    for (let c = 0; c < CH; c++) { const zr = Z[c].re, zi = Z[c].im; for (let i = 0; i < NN; i++) B[i] += rate * AROUND * (zr[i] * zr[i] + zi[i] * zi[i]); }
    // Colours inside the box against colours around it.
    const f = new Float32Array(4096), b = new Float32Array(4096);
    const hw = this.w0 / this.side0 * SIDE / 2, hh = this.h0 / this.side0 * SIDE / 2, m = SIDE / 2;
    let nf = 0, nb = 0;
    for (let y = 0; y < SIDE; y++) for (let x = 0; x < SIDE; x++) {
      const i = (y * SIDE + x) * 4, k = ((px[i] >> 4) << 8) | ((px[i + 1] >> 4) << 4) | (px[i + 2] >> 4);
      const dx = Math.abs(x + 0.5 - m) / hw, dy = Math.abs(y + 0.5 - m) / hh;
      if (dx < 0.85 && dy < 0.85) { f[k]++; nf++; } else if (dx > 1.1 || dy > 1.1) { b[k]++; nb++; }
    }
    const c = 1 - colorRate;
    for (let k = 0; k < 4096; k++) { this.fg[k] = this.fg[k] * c + colorRate * f[k] / nf; this.bg[k] = this.bg[k] * c + colorRate * b[k] / (nb || 1); }
  }

  /** How well, and where, each square shows the picked thing. */
  look(rects) {
    const px = this.grab(rects);
    const { A, B } = this;
    return rects.map((r, n) => {
      const at = n * SIDE * SIDE * 4;
      describe(px, at); spectra(Z);
      const re = work.re, im = work.im;
      re.fill(0); im.fill(0);
      for (let c = 0; c < CH; c++) {
        const zr = Z[c].re, zi = Z[c].im, ar = A[c].re, ai = A[c].im;
        for (let i = 0; i < NN; i++) { re[i] += ar[i] * zr[i] + ai[i] * zi[i]; im[i] += ar[i] * zi[i] - ai[i] * zr[i]; }
      }
      for (let i = 0; i < NN; i++) { const d = 1 / (B[i] + LAMBDA * NN); re[i] *= d; im[i] *= d; }
      fft2(re, im, 1);
      this.colours(px, at);
      const out = this.resp;
      let best = -1, bi = 0, s = 0, s2 = 0;
      for (let i = 0; i < NN; i++) {
        const v = re[i] / NN;
        out[i] = v * (1 - COLOR) + this.prob[i] * COLOR;
        s += v; s2 += v * v;
        if (out[i] > best) { best = out[i]; bi = i; }
      }
      const X = bi & (N - 1), Yy = bi >> LOG, mean = s / NN;
      const g = (x, y) => out[((y + N) & (N - 1)) * N + ((x + N) & (N - 1))];
      const sub = (a, b, c) => { const d = a - 2 * b + c; return d < -1e-9 ? Math.max(-0.5, Math.min(0.5, (a - c) / (2 * d))) : 0; };
      const dx = (X < N / 2 ? X : X - N) + sub(g(X - 1, Yy), g(X, Yy), g(X + 1, Yy));
      const dy = (Yy < N / 2 ? Yy : Yy - N) + sub(g(X, Yy - 1), g(X, Yy), g(X, Yy + 1));
      return { x: r.x + dx * r.s / N, y: r.y + dy * r.s / N, s: r.s, best, peak: re[bi] / NN, sharp: (re[bi] / NN - mean) / (Math.sqrt(s2 / NN - mean * mean) + 1e-6), hue: this.prob[bi] };
    });
  }

  /** Share of the picked thing's colours in a box around every possible position (into this.prob, origin first). */
  colours(px, at) {
    const { sum, fg, bg, prob } = this, M = N + 1;
    for (let y = 0; y < N; y++) {
      let row = 0;
      for (let x = 0; x < N; x++) {
        let v = 0;
        for (let q = 0; q < 4; q++) {
          const i = at + (((y * 2 + (q >> 1)) * SIDE) + x * 2 + (q & 1)) * 4;
          const k = ((px[i] >> 4) << 8) | ((px[i + 1] >> 4) << 4) | (px[i + 2] >> 4);
          v += (fg[k] + 1e-5) / (fg[k] + bg[k] + 2e-5);
        }
        row += v / 4;
        sum[(y + 1) * M + x + 1] = sum[y * M + x + 1] + row;
      }
    }
    const hw = Math.max(2, Math.round(this.w0 / this.side0 * N * 0.42)), hh = Math.max(2, Math.round(this.h0 / this.side0 * N * 0.42));
    for (let y = 0; y < N; y++) for (let x = 0; x < N; x++) {
      const cx = N / 2 + (x < N / 2 ? x : x - N), cy = N / 2 + (y < N / 2 ? y : y - N);
      const x0 = Math.max(0, cx - hw), x1 = Math.min(N, cx + hw), y0 = Math.max(0, cy - hh), y1 = Math.min(N, cy + hh);
      prob[y * N + x] = (sum[y1 * M + x1] - sum[y0 * M + x1] - sum[y1 * M + x0] + sum[y0 * M + x0]) / (4 * hw * hh);
    }
  }

  /** The video changed size (same picture, other number of pixels). */
  resize({ w, h }) {
    const fx = w / this.W, fy = h / this.H;
    this.x *= fx; this.y *= fy; this.vx = this.vy = 0; this.w0 *= fx; this.h0 *= fy; this.side0 *= Math.sqrt(fx * fy);
    this.W = w; this.H = h;
  }

  clamp() {
    this.x = Math.max(0, Math.min(this.W, this.x)); this.y = Math.max(0, Math.min(this.H, this.y));
    const big = Math.min(this.W * 0.95 / this.w0, this.H * 0.95 / this.h0), small = 8 / Math.min(this.w0, this.h0);
    this.k = Math.max(Math.min(small, 1), Math.min(Math.max(big, 1), this.k));
  }

  /** The next picture. jumped = not the picture right after the last one (a skip or a new scene). */
  step(jumped = false) {
    if (jumped) { this.vx = this.vy = 0; }
    if (this.lost || jumped) return this.search(jumped);
    const px = this.x + this.vx, py = this.y + this.vy;
    // The same size, and in turns a little bigger or a little smaller.
    this.turn = !this.turn;
    const seen = this.look([1, this.turn ? GROW : 1 / GROW].map((k) => ({ x: px, y: py, s: this.side * k })));
    const b = seen[1].best * 0.985 > seen[0].best ? seen[1] : seen[0];
    this.seen = b;
    if (!this.sure(b)) {
      // Something is in the way, or it is gone: hold still and stop learning.
      this.vx *= 0.6; this.vy *= 0.6;
      if (++this.bad >= 6) { this.lost = true; this.missing = 0; this.scan = 0; }
      return this;
    }
    this.bad = 0;
    const nx = b.x, ny = b.y;
    this.vx = this.vx * 0.5 + (nx - this.x) * 0.5; this.vy = this.vy * 0.5 + (ny - this.y) * 0.5;
    this.x = nx; this.y = ny;
    this.k *= 1 + (b.s / this.side - 1) * 0.6;
    this.clamp();
    this.learn(LEARN, LEARN_COLOR);
    return this;
  }

  sure(b) { return b.peak > SURE.peak && b.sharp > SURE.sharp; }

  /** Lost: look in a few places per picture, nearest first, until it shows up. */
  search(all) {
    const s = this.side, near = { x: this.x, y: this.y, s };
    const step = s * 0.4, spots = [];
    for (let y = step / 2; y < this.H + step / 2; y += step) for (let x = step / 2; x < this.W + step / 2; x += step) spots.push({ x: Math.min(x, this.W), y: Math.min(y, this.H), s });
    spots.sort((a, b) => Math.hypot(a.x - this.x, a.y - this.y) - Math.hypot(b.x - this.x, b.y - this.y));
    const n = all ? Math.min(40, spots.length) : 5;
    const now = [near];
    for (let i = 0; i < n; i++) now.push(spots[(this.scan + i) % spots.length]);
    this.scan = (this.scan + n) % spots.length;
    let b = null;
    for (let i = 0; i < now.length; i += 8) for (const r of this.look(now.slice(i, i + 8))) if (!b || r.best > b.best) b = r;
    this.lost = true; this.missing++; this.seen = b;
    if (b.peak > SURE.back && b.sharp > SURE.backSharp && b.hue > SURE.hue) {
      // Look once more, centred on it, before believing it.
      const c = this.look([{ x: b.x, y: b.y, s }])[0];
      if (c.peak > SURE.back * 1.15 && c.sharp > SURE.backSharp) {
        this.x = c.x; this.y = c.y; this.vx = this.vy = 0; this.lost = false; this.bad = 0; this.missing = 0; this.scan = 0;
        this.clamp();
      }
    }
    return this;
  }
}
export const SURE = { peak: 0.13, sharp: 5, back: 0.24, backSharp: 7, hue: 0.45 };
