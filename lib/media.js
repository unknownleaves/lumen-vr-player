'use strict';
// FFmpeg integration shared by the desktop app and the server edition:
//   probe()  – read container, codecs, duration and VR metadata of any video file
//   plan()   – decide whether the viewer's browser can play it directly, or it needs remuxing / transcoding
//   stream() – start an FFmpeg process that outputs browser-playable fragmented MP4 from a given time

const os = require('os');
const { spawn } = require('child_process');
const fs = require('fs');
const path = require('path');

let ffmpegPath;   // undefined = not looked up yet, null = unavailable

const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0 Safari/537.36 LumenVRPlayer';
/** Network inputs FFmpeg can read: HLS/HTTP(S) streams, RTSP cameras, RTMP, UDP/SRT multicast… */
const isUrl = (s) => /^(https?|rtsps?|rtmps?|rtmpts?|mms[ht]?|udp|udplite|rtp|srtp|srt|rist|tcp):\/\//i.test(String(s || ''));
/** FFmpeg has no plain mms://; MMS over HTTP (mmsh) is what servers still speak. */
const normalizeInput = (s) => String(s).replace(/^mms:\/\//i, 'mmsh://');

/** Input options that make network streams robust (timeouts, reconnects) and identify the player. */
function inputOptions(src) {
  if (/^https?:/i.test(src)) return ['-user_agent', UA, '-rw_timeout', '15000000', '-reconnect', '1', '-reconnect_streamed', '1', '-reconnect_delay_max', '5'];
  if (/^rtsps?:/i.test(src)) return ['-rtsp_transport', 'tcp', '-timeout', '15000000'];
  // Multicast / broadcast style inputs: bigger receive buffers, survive packet loss.
  // (shorter analysis so channels start in ~1–2 s instead of ~5 s)
  if (/^(udp|udplite|rtp|srtp):/i.test(src)) return ['-fflags', '+discardcorrupt', '-overrun_nonfatal', '1', '-fifo_size', '1000000', '-analyzeduration', '1500000', '-probesize', '3000000'];
  if (/^(srt|rist|tcp):/i.test(src)) return ['-fflags', '+discardcorrupt', '-analyzeduration', '1500000', '-probesize', '3000000'];
  return [];
}

// Every FFmpeg process we start, so none outlives the app.
const running = new Set();
function launch(ff, args, opts) {
  const child = spawn(ff, args, { windowsHide: true, ...opts });
  running.add(child);
  const gone = () => running.delete(child);
  child.on('close', gone); child.on('error', gone);
  return child;
}
function stopAll() { for (const c of running) { try { c.kill('SIGKILL'); } catch { /* already gone */ } } }

/** Run ffmpeg to the end without blocking the app. Resolves { code, out (Buffer), err }. */
function run(ff, args, { timeout = 15000, maxOut = 32 * 1024 * 1024, quiet = false } = {}) {
  return new Promise((resolve) => {
    let child;
    try { child = launch(ff, args, { stdio: ['ignore', 'pipe', 'pipe'] }); } catch { resolve({ code: -1, out: Buffer.alloc(0), err: '' }); return; }
    if (quiet && child.pid) { try { os.setPriority(child.pid, os.constants.priority.PRIORITY_LOW); } catch { /* keeps its normal priority */ } }   // gives way to playback and to other programs
    const out = []; let size = 0, err = '';
    const t = setTimeout(() => child.kill('SIGKILL'), timeout);
    child.stdout.on('data', (b) => { size += b.length; if (size > maxOut) child.kill('SIGKILL'); else out.push(b); });
    child.stderr.on('data', (b) => { if (err.length < 200000) err += b; });
    child.on('close', (code) => { clearTimeout(t); resolve({ code, out: Buffer.concat(out), err }); });
    child.on('error', () => { clearTimeout(t); resolve({ code: -1, out: Buffer.alloc(0), err }); });
  });
}

let findJob = null;
/** Look for a working ffmpeg: $LUMEN_FFMPEG, the system one, then the copy bundled with the app. */
function locateFfmpeg() {
  if (ffmpegPath !== undefined) return Promise.resolve(ffmpegPath);
  if (!findJob) findJob = (async () => {
    const candidates = [];
    if (process.env.LUMEN_FFMPEG) candidates.push(process.env.LUMEN_FFMPEG);
    candidates.push(process.platform === 'win32' ? 'ffmpeg.exe' : 'ffmpeg');
    if (process.platform === 'darwin') candidates.push('/opt/homebrew/bin/ffmpeg', '/usr/local/bin/ffmpeg');
    try {
      const bundled = require('ffmpeg-static');
      if (bundled) candidates.push(bundled.replace('app.asar' + path.sep, 'app.asar.unpacked' + path.sep));
    } catch { /* not installed (server image uses the system ffmpeg) */ }
    let found = null;
    for (const c of candidates) {
      const r = await run(c, ['-hide_banner', '-version'], { timeout: 8000 });
      if (r.code === 0) { found = c; break; }
    }
    return (ffmpegPath = found);
  })();
  return findJob;
}
/** The ffmpeg found by locateFfmpeg(), or null. */
function findFfmpeg() { return ffmpegPath || null; }

// Subtitle formats that are text (the rest are pictures: Blu-ray PGS, DVD).
const TEXT_SUBS = new Set(['subrip', 'srt', 'ass', 'ssa', 'webvtt', 'mov_text', 'text', 'subviewer', 'subviewer1', 'microdvd', 'sami', 'realtext', 'mpl2', 'jacosub', 'stl', 'eia_608']);

function parseProbe(text) {
  const out = { duration: 0, container: '', video: null, audio: null, audios: [], subs: [], chapters: [], spherical: null, stereo: null };
  const d = /Duration: (\d+):(\d+):(\d+(?:\.\d+)?)/.exec(text);
  if (d) out.duration = +d[1] * 3600 + +d[2] * 60 + +d[3];
  const c = /Input #0, (.+?), from /.exec(text);
  if (c) out.container = c[1];
  let track = null;            // the audio/subtitle stream whose metadata lines we are in
  for (const line of text.split('\n')) {
    const st = /^\s*Stream #0:\d+(?:\[0x[0-9a-f]+\])?(?:\((\w+)\))?.*?: (Video|Audio|Subtitle|Data|Attachment): (\w+)/.exec(line);
    if (st) {
      track = null;
      const lang = st[1] && st[1] !== 'und' ? st[1] : '';
      if (st[2] === 'Video') {
        if (!out.video && !/attached pic/.test(line)) {
          const s = /, (\d{2,5})x(\d{2,5})[,\s[]/.exec(line);
          out.video = { codec: st[3], width: s ? +s[1] : 0, height: s ? +s[2] : 0 };
        }
      } else if (st[2] === 'Audio') {
        const ch = /Hz, ([^,(\s]+)/.exec(line);
        track = { index: out.audios.length, codec: st[3], lang, title: '', channels: ch ? ch[1] : '', default: /\(default\)/.test(line) };
        out.audios.push(track);
      } else if (st[2] === 'Subtitle') {
        track = { index: out.subs.length, codec: st[3], lang, title: '', text: TEXT_SUBS.has(st[3]), forced: /\(forced\)/.test(line), default: /\(default\)/.test(line) };
        out.subs.push(track);
      }
      continue;
    }
    const ch = /^\s*Chapter #0:\d+: start (\d+(?:\.\d+)?), end (\d+(?:\.\d+)?)/.exec(line);
    if (ch) { track = { start: +ch[1], end: +ch[2], title: '' }; if (out.chapters.length < 200) out.chapters.push(track); continue; }
    const t = track && !track.title && /^\s+title\s*: (.+?)\s*$/.exec(line);
    if (t) track.title = t[1].slice(0, 80);
  }
  if (out.audios.length) out.audio = out.audios[0];
  const sph = /spherical: ([^\n]+)/i.exec(text);
  if (sph) {
    const t = sph[1].toLowerCase();
    out.spherical = t.includes('fisheye') ? 'fisheye180' : (t.includes('tiled') || t.includes('half') ? 'equi180' : 'equi360');
  }
  const st = /stereo3d: ([^\n]+)/i.exec(text);
  if (st) {
    const t = st[1].toLowerCase();
    out.stereo = t.includes('top') ? 'tb' : t.includes('side') ? 'sbs' : null;
  }
  return out;
}

/** Probe a file with ffmpeg. Resolves to null when ffmpeg is unavailable. */
async function probe(file) {
  const ff = await locateFfmpeg();
  if (!ff) return null;
  const r = await run(ff, ['-hide_banner', '-nostdin', ...inputOptions(file), '-i', isUrl(file) ? normalizeInput(file) : file], { timeout: 20000 });
  return parseProbe(r.err);
}

const DIRECT_AUDIO = new Set(['aac', 'mp3', 'opus', 'vorbis', 'flac']);
const COPY_AUDIO_TO_MP4 = new Set(['aac', 'mp3', 'opus']);

function videoPlayable(codec, caps) {
  if (['h264', 'vp8', 'vp9'].includes(codec)) return true;
  if (codec === 'av1') return caps.av1 !== false;
  if (codec === 'hevc') return !!caps.hevc;
  return false;
}

/**
 * Decide how to deliver a file.
 *   direct    – the browser can play the original file (fast seeking, no CPU cost)
 *   remux     – re-wrap the original video into MP4 (cheap); audio copied or converted to AAC
 *   transcode – convert the video to H.264 (CPU heavy; for old/unsupported codecs)
 * caps: { hevc, av1 } as reported by the viewer's browser.
 */
function plan(info, file, caps = {}) {
  if (isUrl(file)) {
    // Network streams always go through FFmpeg: it handles HLS/TS/RTSP, CORS, odd codecs, and live sources.
    if (!info) return { mode: 'direct', reason: 'ffmpeg unavailable' };
    if (!info.video) return { mode: 'remux', copyAudio: !info.audio || COPY_AUDIO_TO_MP4.has(info.audio.codec), reason: 'audio-only stream' };
    const vOkStream = videoPlayable(info.video.codec, caps);
    return { mode: vOkStream ? 'remux' : 'transcode', copyAudio: !info.audio || COPY_AUDIO_TO_MP4.has(info.audio.codec), reason: info.container || 'stream' };
  }
  const ext = path.extname(file).toLowerCase();
  if (!info || !info.video) {
    return { mode: 'direct', reason: info ? 'no video stream found' : 'ffmpeg unavailable' };
  }
  const v = info.video.codec, a = info.audio ? info.audio.codec : null;
  const vOk = videoPlayable(v, caps);
  const aOk = !a || DIRECT_AUDIO.has(a);
  const container = info.container || '';
  const isMp4 = /mov|mp4/.test(container) && ['.mp4', '.m4v', '.mov'].includes(ext);
  const isWebm = ext === '.webm' || (/webm/.test(container) && ['vp8', 'vp9', 'av1'].includes(v) && (!a || ['opus', 'vorbis'].includes(a)) && ext !== '.mkv');
  const isOgg = /ogg/.test(container);
  // Browsers always play a file's first audio track; another one has to be picked out by FFmpeg.
  const otherAudio = !!(info.audio && info.audio.index > 0);
  if (vOk && aOk && !otherAudio && (isMp4 || isWebm || isOgg)) return { mode: 'direct' };
  if (otherAudio && v === 'vp8') return { mode: 'transcode', copyAudio: COPY_AUDIO_TO_MP4.has(a), reason: 'audio track' };   // VP8 can't go into MP4
  if (vOk) return { mode: 'remux', copyAudio: !a || COPY_AUDIO_TO_MP4.has(a), reason: `${container} container` + (aOk ? '' : `, ${a} audio`) };
  return { mode: 'transcode', copyAudio: !a || COPY_AUDIO_TO_MP4.has(a), reason: `${v} video` };
}

let encoderCache, encoderJob = null;
/** Pick the fastest working H.264 encoder: the GPU's (NVIDIA / Intel / AMD / Apple) or x264 on the CPU. */
function chooseEncoder() {
  if (encoderCache !== undefined) return Promise.resolve(encoderCache);
  if (!encoderJob) encoderJob = (async () => {
    const ff = await locateFfmpeg();
    if (!ff) return 'libx264';                       // not cached: nothing was tested
    if (process.env.LUMEN_ENCODER) return (encoderCache = process.env.LUMEN_ENCODER);
    const candidates = process.platform === 'darwin' ? ['h264_videotoolbox']
      : process.platform === 'win32' ? ['h264_nvenc', 'h264_qsv', 'h264_amf'] : ['h264_nvenc', 'h264_qsv'];
    for (const enc of candidates) {
      const r = await run(ff, ['-hide_banner', '-loglevel', 'error', '-f', 'lavfi', '-i', 'testsrc2=s=640x360:d=0.3',
        ...encoderArgs(enc, 1920), '-f', 'null', '-']);
      if (r.code === 0) return (encoderCache = enc);
    }
    return (encoderCache = 'libx264');
  })();
  return encoderJob;
}
const pickEncoder = () => encoderCache || 'libx264';

function encoderArgs(enc, maxWidth) {
  const mbps = maxWidth > 2000 ? 20 : 8;
  switch (enc) {
    case 'h264_nvenc': return ['-c:v', 'h264_nvenc', '-preset', 'p3', '-rc', 'vbr', '-cq', '23', '-b:v', '0', '-pix_fmt', 'yuv420p'];
    case 'h264_qsv': return ['-c:v', 'h264_qsv', '-preset', 'veryfast', '-global_quality', '23', '-pix_fmt', 'nv12'];
    case 'h264_amf': return ['-c:v', 'h264_amf', '-quality', 'speed', '-rc', 'cqp', '-qp_i', '22', '-qp_p', '24', '-pix_fmt', 'yuv420p'];
    case 'h264_videotoolbox': return ['-c:v', 'h264_videotoolbox', '-b:v', `${mbps}M`, '-maxrate', `${mbps * 1.5}M`, '-bufsize', `${mbps * 2}M`, '-pix_fmt', 'yuv420p'];
    default: return ['-c:v', 'libx264', '-preset', 'superfast', '-tune', 'fastdecode', '-crf', '22', '-pix_fmt', 'yuv420p'];
  }
}

function ffmpegArgs(file, { mode, copyAudio, start = 0, codec, audioCodec = '', audio = 0, maxWidth = 0, encoder = 'libx264' }) {
  const args = ['-hide_banner', '-loglevel', 'error', '-nostdin'];
  const net = isUrl(file);
  // GPU decoding where available (HEVC/AV1/VP9 are expensive on the CPU); ffmpeg falls back to software by itself.
  if (mode === 'transcode') args.push('-hwaccel', 'auto');
  if (start > 0) args.push('-ss', String(start));
  if (net) args.push(...inputOptions(file));
  args.push('-i', net ? normalizeInput(file) : file, '-map', '0:v:0?', '-map', `0:a:${Math.max(0, audio | 0)}?`, '-sn', '-dn');
  if (mode === 'transcode') {
    // CPU encoding is capped at 1080p so it can keep up in real time; GPU encoders can do 4K.
    const width = maxWidth || (encoder === 'libx264' ? 1920 : 3840);
    args.push(...encoderArgs(encoder, width), '-vf', `scale='min(${width},iw)':-2`, '-g', '60', '-bf', '0');
  } else {
    args.push('-c:v', 'copy');
    if (codec === 'hevc') args.push('-tag:v', 'hvc1');
  }
  if (copyAudio) {
    args.push('-c:a', 'copy');
    // AAC from MPEG-TS / HLS (ADTS) must be repackaged for MP4.
    if (audioCodec === 'aac') args.push('-bsf:a', 'aac_adtstoasc');
  }
  else args.push('-c:a', 'aac', '-b:a', '192k', '-ac', '2');
  args.push('-movflags', 'frag_keyframe+empty_moov+default_base_moof', '-f', 'mp4', 'pipe:1');
  return args;
}

/** Spawn ffmpeg; returns the child process (stdout = fragmented MP4). Caller must kill it on disconnect. */
function stream(file, opts) {
  const ff = findFfmpeg();
  if (!ff) throw new Error('FFmpeg is not available');
  if (!isUrl(file) && !fs.existsSync(file)) throw new Error('File not found');
  const args = ffmpegArgs(file, { ...opts, encoder: opts.mode === 'transcode' ? pickEncoder() : 'libx264' });
  const child = launch(ff, args, { stdio: ['ignore', 'pipe', 'pipe'] });
  let logged = 0;   // a broken live stream can print thousands of warnings: keep the log readable
  child.stderr.on('data', (b) => {
    const s = String(b).trim();
    if (!s || logged >= 12) return;
    logged++;
    console.warn('[ffmpeg]', s.slice(0, 300) + (logged === 12 ? '  (further messages hidden)' : ''));
  });
  return child;
}

/** stream(), after making sure ffmpeg and the encoder have been looked up. */
async function openStream(file, opts) {
  await locateFfmpeg();
  if (opts.mode === 'transcode') await chooseEncoder();
  return stream(file, opts);
}

/** Everything the player needs to know about a file, in one call. */
async function describe(file, caps) {
  const info = await probe(file);
  if (info && info.audios.length > 1) {
    // The track asked for, else the first one in the preferred language, else the first.
    const want = caps && Number.isInteger(caps.audio) ? info.audios[caps.audio]
      : caps && caps.audioLang ? info.audios.find((t) => t.lang === caps.audioLang) : null;
    if (want) info.audio = want;
  }
  let p = plan(info, file, caps);
  if (caps && caps.force === 'transcode' && info && info.video) p = { mode: 'transcode', copyAudio: !info.audio || ['aac', 'mp3', 'opus'].includes(info.audio.codec), reason: 'forced' };
  return {
    duration: info ? info.duration : 0,
    width: info && info.video ? info.video.width : 0,
    height: info && info.video ? info.video.height : 0,
    videoCodec: info && info.video ? info.video.codec : '',
    audioCodec: info && info.audio ? info.audio.codec : '',
    spherical: info ? info.spherical : null,
    stereo: info ? info.stereo : null,
    ffmpeg: !!findFfmpeg(),
    encoder: p.mode === 'transcode' ? await chooseEncoder() : null,
    audio: info && info.audio ? info.audio.index : 0,
    audios: info ? info.audios : [],
    chapters: info ? info.chapters : [],
    subs: info ? info.subs : [],
    live: isUrl(file) && !!info && !(info.duration > 0),
    ...p,
  };
}

/** Fetch a text resource (an M3U channel list) without browser CORS limits. */
async function fetchText(url, limit = 20 * 1024 * 1024) {
  if (!/^https?:\/\//i.test(url)) throw new Error('Only http(s) links can be opened');
  const ctl = new AbortController();
  const t = setTimeout(() => ctl.abort(), 20000);
  try {
    const r = await fetch(url, { headers: { 'User-Agent': UA }, redirect: 'follow', signal: ctl.signal });
    if (!r.ok) throw new Error(`The link answered ${r.status}`);
    const type = (r.headers.get('content-type') || '').toLowerCase();
    if (/^(video|audio)\//.test(type) && !/mpegurl|m3u|scpls|x-ms-asf|xspf/.test(type)) {
      ctl.abort();
      throw new Error('That link is a stream, not a list');
    }
    const reader = r.body.getReader();
    const chunks = []; let size = 0;
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      if (!size && !/mpegurl|m3u|scpls|xspf/.test(type)) {
        // Labels are unreliable (lists sent as "binary", video sent as "text"): check the content itself.
        const raw = Buffer.from(value.subarray(0, 256));
        const head = raw.toString('utf8').replace(/^\uFEFF/, '').trimStart();
        const printable = !raw.some((b) => b < 9 || (b > 13 && b < 32));
        const low = head.toLowerCase();
        const ok = head.startsWith('#EXTM3U') || head.startsWith('#EXTINF') || low.startsWith('[playlist]')
          || (printable && (low.startsWith('<?xml') || low.startsWith('<playlist') || low.startsWith('<asx')))
          || (printable && /^text\//.test(type) && head.includes('://'));
        if (!ok) { ctl.abort(); throw new Error('That link is a stream, not a list'); }
      }
      size += value.length;
      if (size > limit) { ctl.abort(); throw new Error('That list is too large'); }
      chunks.push(value);
    }
    return { text: Buffer.concat(chunks.map((c) => Buffer.from(c))).toString('utf8'), finalUrl: r.url || url };
  } finally {
    clearTimeout(t);
  }
}

// ---- Subtitles ---------------------------------------------------------------------------------
const SUB_EXT = ['.srt', '.vtt', '.ass', '.ssa'];

/** Subtitle files that belong to a video: same folder, same name, optionally with a language ("Film.en.srt"). */
async function sidecars(file) {
  const dir = path.dirname(file), base = path.basename(file, path.extname(file)).toLowerCase();
  let names = [];
  try { names = await fs.promises.readdir(dir); } catch { return []; }
  const out = [];
  for (const n of names) {
    const ext = path.extname(n).toLowerCase();
    if (!SUB_EXT.includes(ext)) continue;
    const stem = n.slice(0, -ext.length).toLowerCase();
    if (stem !== base && !stem.startsWith(base + '.')) continue;
    out.push({ file: n, label: stem === base ? '' : n.slice(base.length + 1, -ext.length) });
  }
  return out.sort((a, b) => a.file.localeCompare(b.file)).slice(0, 40);
}

/** Subtitle file → text. Old files are often in a Windows code page rather than UTF-8. */
function decodeText(buf) {
  if (buf[0] === 0xff && buf[1] === 0xfe) return new TextDecoder('utf-16le').decode(buf);
  if (buf[0] === 0xfe && buf[1] === 0xff) return new TextDecoder('utf-16be').decode(buf);
  try { return new TextDecoder('utf-8', { fatal: true }).decode(buf); } catch { return new TextDecoder('windows-1252').decode(buf); }
}
async function readSidecar(video, name) {
  const known = await sidecars(video);
  if (!known.some((s) => s.file === name)) throw new Error('Subtitle file not found');
  const full = path.join(path.dirname(video), name);
  if ((await fs.promises.stat(full)).size > 10 * 1024 * 1024) throw new Error('That subtitle file is too large');
  return decodeText(await fs.promises.readFile(full));
}

/** One embedded text subtitle track as WebVTT. FFmpeg has to read through the file, so long films take a moment. */
async function extractSubs(file, index) {
  const ff = await locateFfmpeg();
  if (!ff) throw new Error('FFmpeg is not available');
  const r = await run(ff, ['-hide_banner', '-loglevel', 'error', '-nostdin', '-i', file, '-map', `0:s:${index | 0}`, '-f', 'webvtt', 'pipe:1'], { timeout: 300000 });
  if (r.code !== 0 && !r.out.length) throw new Error('Those subtitles could not be read');
  return r.out.toString('utf8');
}

// ---- Preview pictures --------------------------------------------------------------------------
let thumbsActive = 0;
const thumbsWaiting = [];
/** A small JPEG of the video at time t (seconds; negative = pick a good spot near the start). Resolves to null when there is none. */
async function thumbnail(file, t, width = 320) {
  const ff = await locateFfmpeg();
  if (!ff || isUrl(file) || /\.(m3u8?|pls|xspf|asx|wax|wvx)$/i.test(file)) return null;   // lists have no picture
  if (thumbsActive >= 2) await new Promise((ok) => thumbsWaiting.push(ok));
  thumbsActive++;
  try {
    const w = Math.max(64, Math.min(1280, width | 0)) & ~1;
    const grab = async (at) => (await run(ff, ['-hide_banner', '-loglevel', 'error', '-nostdin', '-threads', '2', '-ss', at.toFixed(3), '-i', file, '-map', '0:v:0',
      '-frames:v', '1', '-vf', `scale=${w}:-2`, '-q:v', '5', '-f', 'mjpeg', 'pipe:1'], { timeout: 12000, quiet: true })).out;
    if (t >= 0) { const pic = await grab(t); return pic.length ? pic : null; }
    const info = await probe(file);
    const d = (info && info.duration) || 0;
    // Blank intros and fades compress to almost nothing: try further in until there is something to see.
    let best = Buffer.alloc(0);
    for (const f of d ? [0.12, 0.35, 0.6] : [0]) {
      const pic = await grab(d * f);
      if (pic.length > best.length) best = pic;
      if (best.length > w * 14) break;
    }
    return best.length ? best : null;
  } finally {
    thumbsActive--;
    const next = thumbsWaiting.shift();
    if (next) next();
  }
}

module.exports = { locateFfmpeg, chooseEncoder, stopAll, sidecars, readSidecar, extractSubs, decodeText, thumbnail, findFfmpeg, pickEncoder, probe, parseProbe, plan, ffmpegArgs, stream, describe, fetchText, isUrl, openStream };
