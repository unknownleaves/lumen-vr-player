// Picture-based VR layout detection against real projections (built by test/vrsense/make_fixtures.py).
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import { analyzeFrame, vote } from '../src/vrsense.js';
import { chooseFormat } from '../src/detect.js';

const dir = path.join(path.dirname(fileURLToPath(import.meta.url)), 'vrsense');
function readPgm(f) {
  const b = fs.readFileSync(f);
  const head = b.toString('latin1', 0, 64).split(/\s+/);   // P5 w h 255
  const w = +head[1], h = +head[2];
  const off = b.length - w * h;
  const L = new Float32Array(w * h);
  for (let i = 0; i < L.length; i++) L[i] = b[off + i] / 255;
  return { L, w, h };
}
const expect = {
  flat_16x9: ['flat', 'mono'], flat_2x1_film: ['flat', 'mono'], flat_square: ['flat', 'mono'],
  flat_letterbox: ['flat', 'mono'], flat_splitscreen: ['flat', 'mono'],
  flat3d_half_sbs: ['flat', 'sbs'], flat3d_full_tb: ['flat', 'tb'],
  vr360_mono: ['equi360', 'mono'], vr360_tb: ['equi360', 'tb'], vr360_sbs: ['equi360', 'sbs'],
  vr180_sbs: ['equi180', 'sbs'], vr180_mono: ['equi180', 'mono'], fisheye_sbs: ['fisheye180', 'sbs'],
};
let bad = 0;
for (const [name, [proj, st]] of Object.entries(expect)) {
  const { L, w, h } = readPgm(path.join(dir, name + '.pgm'));
  const r = analyzeFrame(L, w, h);
  const got = r ? [r.projection, r.stereo] : ['(none)', ''];
  const ok = got[0] === proj && got[1] === st;
  if (!ok) bad++;
  const s = r ? r.scores : {};
  const f = (v) => (v == null ? '  -  ' : v.toFixed(2).padStart(5));
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${name.padEnd(18)} → ${got.join(' ').padEnd(18)} sbs${f(s.sbs)} tb${f(s.tb)} fish${f(s.fish)} seam${f(s.seam)} pole${f(s.pole)}`);
}

// A black frame can't be judged.
if (analyzeFrame(new Float32Array(256 * 144), 256, 144) !== null) { bad++; console.log('FAIL black frame judged'); }
// Voting needs agreement.
const v = vote([null, { projection: 'equi180', stereo: 'sbs', confidence: 0.8 }, { projection: 'equi180', stereo: 'sbs', confidence: 0.7 }]);
if (!v || v.projection !== 'equi180') { bad++; console.log('FAIL vote'); }
if (vote([{ projection: 'equi360', stereo: 'mono', confidence: 0.9 }]) !== null) { bad++; console.log('FAIL single-frame vote'); }

// Combining with name/metadata: a tag or metadata always wins; the picture fills in what they leave open.
const cases = [
  [['clip.mp4', null, { projection: 'equi180', stereo: 'sbs', confidence: 0.8 }], ['equi180', 'sbs']],
  [['clip_360.mp4', null, { projection: 'flat', stereo: 'mono', confidence: 0 }], ['equi360', 'mono']],
  [['clip_sbs.mp4', null, { projection: 'equi180', stereo: 'sbs', confidence: 0.7 }], ['equi180', 'sbs']],
  [['movie_2d.mp4', null, { projection: 'equi360', stereo: 'mono', confidence: 0.9 }], ['flat', 'mono']],
  [['clip.mp4', { spherical: 'equi360' }, { projection: 'equi180', stereo: 'sbs', confidence: 0.9 }], ['equi360', 'sbs']],
  [['clip.mp4', null, null], ['flat', 'mono']],
];
for (const [[n, meta, pic], [p, s]] of cases) {
  const f = chooseFormat(n, 1920, 1080, meta, pic);
  if (f.projection !== p || f.stereo !== s) { bad++; console.log('FAIL combine', n, JSON.stringify(f)); }
}
if (bad) { console.error(`vrsense: ${bad} failed`); process.exit(1); }
console.log('vrsense: all checks passed');
