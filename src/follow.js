// Follow: pick something in a flat video and the zoomed view stays on it (track.js finds it in every picture).
// This file is the picking, the camera and the on-screen marks.
import { Tracker } from './track.js';
import { SceneWatch, alike, shrink } from './cut.js';

const LOST_WIDE = 1500, LOST_END = 20000;        // ms without it: show the whole picture again; stop looking

/**
 * app: { canvas, video, grab, size(), flatRect(), zoom(), setView(zoom, u, v), reset(), time(), toast, allowed(), changed() }
 * Positions in the video are fractions u, v of the picture, v from the bottom (as the zoom uses them).
 */
export function createFollow(app) {
  const $ = (id) => document.getElementById(id);
  const { canvas, video } = app;
  const calm = matchMedia('(prefers-reduced-motion: reduce)');
  let t = null, scenes = null, before = null, picking = false, resume = false, draw = null, pointer = null, pickedAt = 0;
  let at = 0, size = null, eye = null, hold = { x: 0, y: 0 }, glide = { u: 0, v: 0 }, want = 0, lostAt = 0, wide = false, told = false, skipped = false, shown = 0, last = 0;

  const dpr = () => canvas.width / (canvas.clientWidth || 1);
  const reach = () => Math.min(canvas.clientWidth, canvas.clientHeight) * 0.14;      // side of the box a plain click makes, CSS px

  /** A box on the screen (centre and size, CSS px) in picture pixels, y down. */
  function toVideo(b) {
    const [x, y, w, h] = app.flatRect(), k = dpr(), { w: W, h: H } = app.size();
    return { x: (b.x * k - x) / w * W, y: (y + h - (canvas.height - b.y * k)) / h * H, w: b.w * k / w * W, h: b.h * k / h * H };
  }
  function toScreen(b) {
    const [x, y, w, h] = app.flatRect(), k = dpr(), { w: W, h: H } = app.size();
    return { x: (x + b.x / W * w) / k, y: (canvas.height - (y + h - b.y / H * h)) / k, w: b.w / W * w / k, h: b.h / H * h / k };
  }
  /** The point of the video in the middle of the screen right now. */
  function middle() {
    const [x, y, w, h] = app.flatRect();
    return { u: (canvas.width / 2 - x) / w, v: ((canvas.height + app.low()) / 2 - y) / h };
  }

  function place(b, el = $('mark')) {
    el.style.transform = `translate(${b.x - b.w / 2}px, ${b.y - b.h / 2}px)`;
    el.style.width = b.w + 'px'; el.style.height = b.h + 'px';
  }

  // ---------------------------------------------------------------------------------------------- picking
  function pick() {
    if (picking) return choose(null);
    if (!video.videoWidth || video.readyState < 2) return;
    if (!app.allowed()) return app.toast('Follow works with normal videos, not 180° or 360°', 3500);
    if (t) stop();
    picking = true; draw = null;
    resume = !video.paused && !video.ended;
    if (resume) video.pause();                   // easier to hit something that holds still
    document.body.classList.add('picking');
    $('pickBar').hidden = false;
    if (pointer) hover(pointer);
    else place({ x: canvas.clientWidth / 2, y: canvas.clientHeight / 2 - app.low() / dpr() / 2, w: reach(), h: reach() });
    app.changed();
  }
  function endPick() {
    if (!picking) return false;
    picking = false; draw = null;
    document.body.classList.remove('picking');
    $('pickBar').hidden = true;
    if (resume) video.play().catch(() => {});
    app.changed();
    return true;
  }
  const hover = (p) => place({ x: p.x, y: p.y, w: reach(), h: reach() });
  /** box in CSS px, or null for what is in the middle of the screen. */
  function choose(box) {
    const b = toVideo(box || { x: canvas.clientWidth / 2, y: (canvas.clientHeight - app.low() / dpr()) / 2, w: reach(), h: reach() });
    const { w: W, h: H } = app.size();
    if (b.x < 0 || b.y < 0 || b.x > W || b.y > H) return;               // beside the picture
    pickedAt = performance.now();
    start(b);
    endPick();
  }

  canvas.addEventListener('pointermove', (e) => {
    pointer = e.pointerType === 'mouse' ? { x: e.clientX, y: e.clientY } : null;
    if (!picking) return;
    e.stopImmediatePropagation();
    if (!draw) { if (pointer) hover(pointer); return; }
    if (e.pointerId !== draw.id) return;
    draw.x2 = e.clientX; draw.y2 = e.clientY;
    const b = drawn();
    if (b) place(b);
  }, true);
  const drawn = () => {
    const w = Math.abs(draw.x2 - draw.x), h = Math.abs(draw.y2 - draw.y);
    return Math.max(w, h) < 12 ? null : { x: (draw.x + draw.x2) / 2, y: (draw.y + draw.y2) / 2, w: Math.max(12, w), h: Math.max(12, h) };
  };
  canvas.addEventListener('pointerdown', (e) => {
    if (!picking) return;
    e.stopImmediatePropagation();
    if (e.button) return;
    if (draw || !e.isPrimary) { draw = null; return; }                 // a second finger: zooming, not picking
    try { canvas.setPointerCapture(e.pointerId); } catch { /* gone already */ }
    draw = { id: e.pointerId, x: e.clientX, y: e.clientY, x2: e.clientX, y2: e.clientY };
    hover(draw);
  }, true);
  canvas.addEventListener('pointerup', (e) => {
    if (!picking) return;
    e.stopImmediatePropagation();
    if (!draw || e.pointerId !== draw.id) return;
    const b = drawn() || { x: draw.x, y: draw.y, w: reach(), h: reach() };
    draw = null;
    choose(b);
  }, true);
  canvas.addEventListener('pointercancel', () => { draw = null; }, true);
  canvas.addEventListener('dblclick', (e) => { if (picking || performance.now() - pickedAt < 600) e.stopImmediatePropagation(); }, true);
  // Right-click: follow that, without stopping the video.
  canvas.addEventListener('contextmenu', (e) => {
    e.preventDefault();
    if (e.pointerType && e.pointerType !== 'mouse') return;
    if (!video.videoWidth || !app.allowed()) return;
    choose({ x: e.clientX, y: e.clientY, w: reach(), h: reach() });
  });

  // ---------------------------------------------------------------------------------------------- following
  function start(b) {
    size = app.size();
    try { t = new Tracker(b, size, app.grab); } catch (e) { console.error(e); t = null; return app.toast('Could not follow that'); }
    const m = middle(), z = app.zoom();
    at = app.time(); scenes = new SceneWatch(); before = whole(); scenes.next(before, at); eye = { x: t.x / size.w, y: t.y / size.h, vx: 0, vy: 0 };
    hold = { x: 0, y: 0 }; lostAt = 0; wide = false; told = false; skipped = false; shown = performance.now();
    glide = { u: m.u - eye.x, v: m.v - (1 - eye.y) };
    // Not zoomed in yet: come close enough to see it well.
    want = z > 1.3 ? z : Math.max(1.8, Math.min(4, 0.34 * size.h / b.h));
    app.changed();
  }
  function stop() {
    if (!t) return false;
    t = null; wide = false;
    $('mark').hidden = true;
    app.changed();
    return true;
  }

  /** A tiny copy of the whole picture, to notice a new scene. */
  const whole = () => shrink(app.grab([{ x: size.w / 2, y: size.h / 2, s: size.w, h: size.h }]));

  /** Found again: glide over to it. */
  function found(x, y) {
    const m = middle();
    eye = { x, y, vx: 0, vy: 0 }; glide = { u: m.u - x, v: m.v - (1 - y) };
    shown = performance.now(); lostAt = 0; wide = false; told = false; skipped = false;
  }
  function again() {
    t.step(true);
    if (!t.lost) found(t.x / size.w, t.y / size.h);
  }

  /** A new picture of the video is there. */
  function frame() {
    if (!t || picking) return;
    const now = app.time(), gap = now - at, s = app.size();
    if (s.w !== size.w || s.h !== size.h) { t.resize(s); size = s; }     // a converted stream can restart smaller
    const jumped = gap < -0.02 || gap > 0.8 * Math.max(1, video.playbackRate);
    at = now;
    // Another scene: let go, show all of it, and don't go after something that only looks alike.
    const pic = whole(), away = t.lost && performance.now() - lostAt > 800;
    if (scenes.next(pic, now, jumped) || (away && alike(before, pic) < 0.35)) { app.reset(); app.toast('New scene. Stopped following.', 2500); return; }
    const was = t.lost;
    if (jumped) skipped = true;
    t.step(jumped);
    if (t.lost) { if (!was || !lostAt) lostAt = performance.now(); return; }
    before = pic;                                                       // what it looked like when last seen
    const x = t.x / s.w, y = t.y / s.h;
    if (was || jumped) return found(x, y);
    skipped = false;
    // Steady when it is slow, quick when it is fast (one-euro filter), so small errors don't shake the picture.
    const dt = Math.max(0.008, Math.min(0.2, Math.abs(gap) || 0.033)), ar = s.w / s.h;
    const mix = (hz) => 1 / (1 + 1 / (2 * Math.PI * hz * dt)), d = mix(1.5);
    eye.vx += d * ((x - eye.x) * ar / dt - eye.vx); eye.vy += d * ((y - eye.y) / dt - eye.vy);
    const a = mix(1.2 + 24 * Math.hypot(eye.vx, eye.vy));
    eye.x += a * (x - eye.x); eye.y += a * (y - eye.y);
  }

  /** Every screen refresh: move the view and the marks. */
  function tick(now) {
    const dt = Math.min(64, now - last); last = now;
    if (!t || picking) { $('mark').hidden = !picking; return; }
    if (t.lost && video.paused && skipped && t.missing < 12 && video.readyState >= 2 && !video.seeking) again();    // skipped while paused: no new pictures will come
    const gone = t.lost ? now - lostAt : 0;
    if (gone > LOST_WIDE && !told && (!video.paused || skipped)) { told = true; wide = true; app.toast('Looking for it…', 2500); }
    if (gone > LOST_END) { stop(); app.toast('Stopped following: it did not come back', 3500); return; }
    const k = calm.matches ? 1 : 1 - Math.exp(-dt / 170), decay = 1 - k;
    glide.u *= decay; glide.v *= decay;
    let z = app.zoom();
    const goal = wide ? 1 : want;
    z = Math.abs(goal / z - 1) < 0.004 ? goal : z * Math.pow(goal / z, k);
    const [, , w, h] = app.flatRect(), px = dpr(), grow = z / app.zoom();
    app.setView(z, eye.x + glide.u - hold.x * px / (w * grow), 1 - eye.y + glide.v + hold.y * px / (h * grow));
    const mark = $('mark'), on = !t.lost && (now - shown < 1800 || !document.body.classList.contains('idle'));
    mark.hidden = !on;
    if (on) place(toScreen({ x: eye.x * size.w, y: eye.y * size.h, w: t.w, h: t.h }));
  }

  $('followBtn').onclick = () => (picking ? endPick() : t ? stop() : pick());
  $('followChip').onclick = () => stop();
  $('pickCancel').onclick = () => endPick();

  return {
    pick, stop, endPick, frame, tick,
    toggle: () => (picking ? choose(null) : t ? stop() : pick()),
    middle: () => { if (picking) choose(null); },
    picking: () => picking,
    active: () => !!t,
    lost: () => !!t && t.lost,
    /** Dragging while following moves where on the screen the thing sits. */
    drag(dx, dy) {
      const lx = canvas.clientWidth * 0.38, ly = canvas.clientHeight * 0.38;
      hold.x = Math.max(-lx, Math.min(lx, hold.x + dx)); hold.y = Math.max(-ly, Math.min(ly, hold.y + dy));
    },
    /** The viewer zoomed by hand. */
    zoomed(z) { want = z; wide = false; },
    state: () => t && { x: t.x, y: t.y, w: t.w, h: t.h, lost: t.lost, eye: { ...eye }, want },
  };
}
