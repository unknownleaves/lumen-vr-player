// Scenes: turns a handful of pictures from a video into the strip on the timeline.
// Plain data handling only (tested in test/scenes.test.mjs); app.js fetches the pictures and draws the strip.

/** Times to look at, evenly spread, staying off the very first and last moments (often black). */
export function sampleTimes(duration, n) {
  return Array.from({ length: n }, (_, i) => Math.round(((i + 0.5) / n) * duration * 10) / 10);
}

/** How different two small pictures are, 0..1. Pictures are flat arrays of RGB values of the same length. */
export function pictureDiff(a, b) {
  if (!a || !b) return 0;
  let s = 0;
  for (let i = 0; i < a.length; i++) s += Math.abs(a[i] - b[i]);
  return s / (a.length * 255);
}

/**
 * Where scenes start. A new scene begins where the picture changes much more than it usually does in this video.
 * Videos that hardly change (or change all the time) are cut into even parts instead, so the strip is always useful.
 */
export function findScenes(sigs, times, duration, { min = 6, max = 12 } = {}) {
  const jumps = [];
  for (let i = 1; i < sigs.length; i++) jumps.push({ at: (times[i - 1] + times[i]) / 2, d: pictureDiff(sigs[i - 1], sigs[i]) });
  const mean = jumps.reduce((s, j) => s + j.d, 0) / (jumps.length || 1);
  const strong = jumps.filter((j) => j.d > Math.max(0.045, mean * 1.15)).sort((a, b) => b.d - a.d);
  const gap = duration / (max * 2);
  const cuts = [];
  for (const j of strong) {
    if (cuts.length >= max - 1) break;
    if (j.at > gap && duration - j.at > gap && cuts.every((c) => Math.abs(c - j.at) >= gap)) cuts.push(j.at);
  }
  return toScenes(splitLong([0, ...cuts.sort((a, b) => a - b)], duration, min), duration);
}

/** Halve the longest part until there are enough parts. */
function splitLong(starts, duration, min) {
  const s = [...starts];
  while (s.length < min) {
    let best = 0, len = 0;
    s.forEach((t, i) => { const l = (s[i + 1] ?? duration) - t; if (l > len + 1e-6) { len = l; best = i; } });
    s.splice(best + 1, 0, s[best] + len / 2);
  }
  return s;
}

export function toScenes(starts, duration, names = []) {
  return starts.map((t, i) => ({ start: t, end: starts[i + 1] ?? duration, name: names[i] || '' }));
}

/** Chapters written into the file win over anything guessed from the picture. */
export function fromChapters(chapters, duration) {
  const l = (chapters || []).filter((c) => c.start < duration - 0.5).sort((a, b) => a.start - b.start);
  if (l.length < 2) return null;
  const starts = l.map((c) => c.start);
  const names = l.map((c) => (/^chapter\s*\d+$/i.test(c.title || '') ? '' : c.title || ''));
  if (starts[0] > 0.5) { starts.unshift(0); names.unshift(''); } else starts[0] = 0;
  return toScenes(starts, duration, names);
}

export function sceneAt(scenes, t) {
  let i = scenes.length - 1;
  while (i > 0 && scenes[i].start > t) i--;
  return i;
}
/** Start of the next (dir 1) or this/previous (dir -1) scene. Early in a scene, "previous" really goes back one. */
export function stepScene(scenes, t, dir) {
  if (!scenes.length) return null;
  const i = sceneAt(scenes, t);
  if (dir > 0) return i + 1 < scenes.length ? scenes[i + 1].start : null;
  return t - scenes[i].start > 3 || i === 0 ? scenes[i].start : scenes[i - 1].start;
}

/** Lines of the subtitles that contain every word typed. */
export function findLines(cues, text, max = 200) {
  const words = text.toLowerCase().split(/\s+/).filter(Boolean);
  if (!words.length) return [];
  return cues.filter((c) => { const l = c.text.toLowerCase(); return words.every((w) => l.includes(w)); }).slice(0, max);
}
