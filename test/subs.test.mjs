// Subtitles, track listing and startup recovery: node test/subs.test.mjs
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { parseSubs, cueAt, languageName } from '../src/subs.js';
const require = createRequire(import.meta.url);
const media = require('../lib/media.js');
const { createStartup } = require('../lib/startup.js');

// SRT with Windows line endings, tags, a missing blank line and out-of-order cues
const srt = '\uFEFF1\r\n00:00:05,000 --> 00:00:07,500\r\n<i>Second</i> line\r\n\r\n2\r\n00:00:01,000 --> 00:00:03,000\r\nHello &amp; welcome\r\nto the show\r\n';
let c = parseSubs(srt);
assert.equal(c.length, 2);
assert.deepEqual(c[0], { start: 1, end: 3, text: 'Hello & welcome\nto the show' });
assert.equal(c[1].text, 'Second line');
assert.equal(cueAt(c, 0.5), '');
assert.equal(cueAt(c, 2), 'Hello & welcome\nto the show');
assert.equal(cueAt(c, 3), '');
// WebVTT: header, settings, cue styling, no hours
c = parseSubs('WEBVTT\n\nNOTE x\n\n01:02.250 --> 01:04.000 align:start position:10%\n<c.yellow>Hi</c> <00:01:03.000>there\n');
assert.deepEqual(c, [{ start: 62.25, end: 64, text: 'Hi there' }]);
// ASS: commas in the text, line breaks, override tags, drawings skipped, overlap
c = parseSubs('[Script Info]\nTitle: x\n\n[Events]\nFormat: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text\nDialogue: 0,0:00:01.50,0:00:04.00,Default,,0,0,0,,{\\an8}Yes, well\\Nno\nDialogue: 0,0:00:02.00,0:00:03.00,Default,,0,0,0,,Sign\nDialogue: 0,0:00:01.00,0:00:09.00,Default,,0,0,0,,{\\p1}m 0 0 l 1 1\n');
assert.equal(c.length, 2);
assert.equal(cueAt(c, 2.5), 'Yes, well\nno\nSign');
assert.deepEqual(parseSubs('not subtitles'), []);
assert.equal(languageName('eng'), 'English');
assert.equal(languageName('fre'), 'French');
assert.equal(languageName('qqq'), 'QQQ');

// Track listing from ffmpeg's output
const p = media.parseProbe(`Input #0, matroska,webm, from 'x.mkv':
  Duration: 00:10:00.00, start: 0.000000, bitrate: 1 kb/s
  Stream #0:0: Video: h264 (High), yuv420p(progressive), 1920x1080, 30 fps (default)
      Metadata:
        title           : Not a track name
  Stream #0:1(eng): Audio: ac3, 48000 Hz, 5.1(side), fltp, 384 kb/s (default)
      Metadata:
        title           : Main mix
  Stream #0:2(jpn): Audio: aac (LC), 48000 Hz, stereo, fltp
  Stream #0:3(eng): Subtitle: subrip (srt) (default) (forced)
      Metadata:
        title           : Signs
  Stream #0:4[0x5](und): Subtitle: hdmv_pgs_subtitle (pgssub)`);
assert.equal(p.video.width, 1920);
assert.deepEqual(p.audios.map((a) => [a.index, a.codec, a.lang, a.title, a.channels, a.default]), [[0, 'ac3', 'eng', 'Main mix', '5.1', true], [1, 'aac', 'jpn', '', 'stereo', false]]);
assert.deepEqual(p.subs.map((s) => [s.index, s.lang, s.title, s.text, s.forced]), [[0, 'eng', 'Signs', true, true], [1, '', '', false, false]]);
assert.equal(p.audio.codec, 'ac3');
// A second audio track in a plain MP4 can't play directly
const mp4 = { container: 'mov,mp4', video: { codec: 'h264' }, audio: { codec: 'aac', index: 0 } };
assert.equal(media.plan(mp4, 'a.mp4').mode, 'direct');
assert.equal(media.plan({ ...mp4, audio: { codec: 'aac', index: 1 } }, 'a.mp4').mode, 'remux');
assert.ok(media.ffmpegArgs('/a.mp4', { mode: 'remux', copyAudio: true, audio: 1 }).join(' ').includes('-map 0:a:1?'));

// Subtitle files next to the video; old code pages; nothing outside the folder
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'lumen-subs-'));
for (const f of ['Film.mkv', 'Film.srt', 'film.en.srt', 'Film2.srt', 'Film.txt']) fs.writeFileSync(path.join(dir, f), 'x');
const sc = await media.sidecars(path.join(dir, 'Film.mkv'));
assert.deepEqual(sc.map((s) => [s.file, s.label]).sort(), [['Film.srt', ''], ['film.en.srt', 'en']]);
await assert.rejects(media.readSidecar(path.join(dir, 'Film.mkv'), '../secret.srt'));
await assert.rejects(media.readSidecar(path.join(dir, 'Film.mkv'), 'Film2.srt'));
assert.equal(media.decodeText(Buffer.from([0x63, 0x61, 0x66, 0xe9])), 'café');
assert.equal(media.decodeText(Buffer.from('café')), 'café');

// Startup: two starts that never finish → the third avoids the GPU; a finished start or a new version resets that
const sd = fs.mkdtempSync(path.join(os.tmpdir(), 'lumen-start-'));
const start = (v = '1') => createStartup(sd, v);
assert.equal(start().begin(), false);
assert.equal(start().begin(), false);
assert.equal(start().begin(), true);
assert.equal(start('2').begin(), false);
let s = start('2'); assert.equal(s.begin(), false); s.ready();
assert.equal(start('2').begin(), false);
s = start('2'); s.nextStartSafe(); assert.equal(start('2').begin(), true);
assert.ok(fs.readFileSync(s.logFile, 'utf8').includes('safe mode'));
console.log('subtitles, tracks, startup: all checks passed');
