import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { sampleTimes, findScenes, fromChapters, sceneAt, stepScene, findLines, pictureDiff } from '../src/scenes.js';
import { prettyName, titleSize, firstChoice, tintFor } from '../src/home.js';
const pic = (v) => Array(30).fill(v);
const times = sampleTimes(600, 30);
assert.equal(times.length, 30); assert.ok(times[0] > 0 && times[29] < 600);
assert.equal(pictureDiff(pic(0), pic(255)), 1); assert.equal(pictureDiff(pic(9), pic(9)), 0);
// three clearly different parts → cuts at both changes, and the strip still has at least six parts
let s = findScenes(times.map((t) => pic(t < 200 ? 10 : t < 400 ? 120 : 240)), times, 600);
assert.ok(s.length >= 6 && s.length <= 12); assert.equal(s[0].start, 0); assert.equal(s.at(-1).end, 600);
assert.ok(s.some((x) => Math.abs(x.start - 200) < 1) && s.some((x) => Math.abs(x.start - 400) < 1));
s.forEach((x, i) => { assert.ok(x.end > x.start); if (i) assert.equal(x.start, s[i - 1].end); });
// nothing changes, or everything does: still a sensible strip
for (const f of [() => 50, (t, i) => (i % 2 ? 0 : 255)]) { s = findScenes(times.map((t, i) => pic(f(t, i))), times, 600); assert.ok(s.length >= 6 && s.length <= 12); }
assert.ok(findScenes([], [], 100).length >= 6);
// chapters
const ch = fromChapters([{ start: 60, title: 'Reef' }, { start: 0, title: 'Chapter 1' }, { start: 700, title: 'x' }], 600);
assert.deepEqual(ch, [{ start: 0, end: 60, name: '' }, { start: 60, end: 600, name: 'Reef' }]);
assert.equal(fromChapters([{ start: 0, title: 'a' }], 600), null); assert.equal(fromChapters(undefined, 600), null);
assert.equal(sceneAt(ch, 59.9), 0); assert.equal(sceneAt(ch, 60), 1);
assert.equal(stepScene(ch, 10, 1), 60); assert.equal(stepScene(ch, 100, 1), null); assert.equal(stepScene(ch, 100, -1), 60); assert.equal(stepScene(ch, 61, -1), 0); assert.equal(stepScene([], 5, 1), null);
const cues = [{ start: 1, text: 'Look left' }, { start: 9, text: 'The whole\nschool is LEFT' }];
assert.equal(findLines(cues, 'left').length, 2); assert.equal(findLines(cues, 'school left').length, 1); assert.equal(findLines(cues, ' ').length, 0);
const media = createRequire(import.meta.url)('../lib/media.js');
const p = media.parseProbe(`Input #0, matroska,webm, from 'a.mkv':
  Duration: 00:10:00.00, start: 0.000000, bitrate: 1 kb/s
  Chapters:
    Chapter #0:0: start 0.000000, end 60.500000
      Metadata:
        title           : Intro
    Chapter #0:1: start 60.500000, end 600.000000
      Metadata:
        title           : The dive
  Stream #0:0(eng): Audio: aac, 48000 Hz, stereo, fltp (default)
    Metadata:
      title           : Main`);
assert.deepEqual(p.chapters, [{ start: 0, end: 60.5, title: 'Intro' }, { start: 60.5, end: 600, title: 'The dive' }]); assert.equal(p.audios[0].title, 'Main');
assert.equal(prettyName('Reef.Dive_2160p.180_LR.mp4'), 'Reef Dive 2160p 180 LR'); assert.equal(prettyName('My film v1.2.mkv'), 'My film v1.2'); assert.equal(prettyName('ABC News'), 'ABC News'); assert.equal(prettyName('.mp4'), 'Video');
assert.equal(titleSize('Reef dive'), 'xl'); assert.equal(titleSize('x'.repeat(90)), 's');
assert.equal(firstChoice([{ kind: 'seen' }, { kind: 'seen' }, { kind: 'live' }]), 1); assert.equal(firstChoice([{ kind: 'live' }]), 0); assert.equal(firstChoice([{ kind: 'now' }, { kind: 'new' }]), 0);
assert.equal(tintFor('a'), tintFor('a'));
console.log('scenes: all checks passed');
