// The start screen: the chosen video fills the screen, everything else sits on a wall that curves around you.
// Left to right: watched earlier → what you're on → new videos → live channels.

/** A file name as a title: "Reef.Dive_2160p.180_LR.mp4" → "Reef Dive 2160p 180 LR". */
export function prettyName(name) {
  let t = String(name || 'Video').replace(/\.(mp4|m4v|mkv|webm|mov|avi|wmv|flv|mpe?g|m2ts|mts|ts|3gp|ogv|vob|m3u8?|mpd)$/i, '');
  if (!/\s/.test(t)) t = t.replace(/[._]+/g, ' ');
  return t.replace(/_+/g, ' ').replace(/\s{2,}/g, ' ').trim() || 'Video';
}
/** Long titles get smaller letters so they still fit. */
export const titleSize = (t) => (t.length <= 18 ? 'xl' : t.length <= 34 ? 'l' : t.length <= 64 ? 'm' : 's');

/** Which entry is chosen first: the one that's open, else the last one watched, else the first. */
export function firstChoice(items) {
  const now = items.findIndex((i) => i.kind === 'now');
  if (now >= 0) return now;
  let last = -1;
  items.forEach((it, i) => { if (it.kind === 'seen') last = i; });
  return Math.max(0, last);
}

const TINTS = ['#23395B', '#4A2545', '#1F4B45', '#5A3420', '#33345F', '#5B2333', '#264A2E', '#3F3A24'];
export const tintFor = (s) => TINTS[[...String(s)].reduce((h, c) => (h * 31 + c.codePointAt(0)) >>> 0, 7) % TINTS.length];

/**
 * d: { $, esc, shot(entry, width) → url|null, paint(el, url, entry), letters(name) }
 * An entry: { key, kind: 'now'|'seen'|'new'|'live', title, when, meta, act, tag, done, run(), restart?, remove?, tint? }
 */
export function createHome(d) {
  const { $, esc } = d;
  let items = [], sel = 0, key = null, job = 0, layer = 0, wheelAt = 0;
  const wall = $('wall');

  function set(next) {
    const same = next.length === items.length && next.every((n, i) => n.key === items[i].key);
    items = next;
    const keep = key === null ? -1 : items.findIndex((i) => i.key === key);
    sel = keep >= 0 ? keep : firstChoice(items);
    document.body.classList.toggle('home-empty', !items.length);
    if (!same) build(); else items.forEach((it, i) => label(wall.children[i], it));
    show(true);
  }
  function label(b, it) {
    b.querySelector('.w-name').textContent = it.title;
    b.querySelector('.w-tag').textContent = it.tag || '';
    b.querySelector('.w-done').style.width = Math.round((it.done || 0) * 100) + '%';
  }
  function build() {
    wall.replaceChildren(...items.map((it, i) => {
      const b = document.createElement('button');
      b.className = 'w-card k-' + it.kind;
      b.title = it.title;
      b.innerHTML = '<span class="w-pic"><span class="w-ltr"></span><span class="w-done"></span></span><span class="w-cap"><span class="w-name"></span><span class="w-tag"></span></span>';
      const pic = b.querySelector('.w-pic');
      pic.style.backgroundColor = it.tint || tintFor(it.title);
      b.querySelector('.w-ltr').textContent = d.letters(it.title);
      label(b, it);
      b.onclick = () => (i === sel ? it.run() : select(i));
      if (it.kind !== 'live') d.shot(it, 480).then((u) => { if (u && b.isConnected) { d.paint(pic, u, it); b.classList.add('has-pic'); } });
      return b;
    }));
  }
  function select(i) { if (i < 0 || i >= items.length || i === sel) return; sel = i; key = items[i].key; show(); }

  function show(quiet = false) {
    const it = items[sel];
    [...wall.children].forEach((b, i) => {
      const off = i - sel;
      b.style.setProperty('--d', off);
      b.classList.toggle('on', !off);
      b.classList.toggle('far', Math.abs(off) > 3);
      b.setAttribute('aria-pressed', String(!off));
      b.tabIndex = Math.abs(off) > 3 ? -1 : 0;
    });
    const on = wall.children[sel];
    if (on && !quiet && matchMedia('(max-width: 640px)').matches) on.scrollIntoView({ inline: 'center', block: 'nearest', behavior: 'smooth' });
    if (!it) {
      backdrop(null);
      $('heroWhen').textContent = '';
      $('heroTitle').textContent = 'Drop a video anywhere';
      $('heroTitle').dataset.size = 'xl';
      $('heroMeta').textContent = 'MP4, MKV, AVI and more. Flat, 3D, 180° and 360°.';
      $('heroGo').querySelector('span').textContent = d.openLabel();
      $('heroGo').onclick = d.open;
      $('heroVR').hidden = $('heroAgain').hidden = $('heroDrop').hidden = true;
      return;
    }
    $('heroWhen').textContent = it.when || '';
    $('heroTitle').textContent = it.title;
    $('heroTitle').dataset.size = titleSize(it.title);
    $('heroMeta').textContent = it.meta || '';
    $('heroGo').querySelector('span').textContent = it.act;
    $('heroGo').onclick = () => it.run();
    $('heroAgain').hidden = !it.restart; $('heroAgain').onclick = it.restart || null;
    $('heroDrop').hidden = !it.remove; $('heroDrop').onclick = it.remove || null;
    $('heroVR').hidden = !d.headset(); $('heroVR').onclick = () => { it.run(); d.enterVR(); };
    backdrop(it);
  }
  async function backdrop(it) {
    const mine = ++job;
    const url = it && it.kind !== 'live' ? await d.shot(it, 1280) : null;
    if (mine !== job) return;
    const pair = [$('backA'), $('backB')];
    const next = pair[layer ^ 1];
    next.className = 'back';
    next.style.cssText = '';
    next.textContent = '';
    if (url) d.paint(next, url, it);
    else if (it && it.kind === 'live') { next.classList.add('letters'); next.style.backgroundColor = it.tint || tintFor(it.title); next.textContent = d.letters(it.title); }
    else next.classList.add('still');
    layer ^= 1;
    next.classList.add('in');
    pair[layer ^ 1].classList.remove('in');
  }

  wall.addEventListener('wheel', (e) => {
    if (matchMedia('(max-width: 640px)').matches) return;
    e.preventDefault();
    const by = Math.abs(e.deltaX) > Math.abs(e.deltaY) ? e.deltaX : e.deltaY;
    if (Math.abs(by) < 8 || performance.now() - wheelAt < 220) return;   // one step per notch, also on touchpads
    wheelAt = performance.now();
    select(Math.max(0, Math.min(items.length - 1, sel + Math.sign(by))));
  }, { passive: false });

  return {
    set, select,
    key(e) {
      if (e.key === 'ArrowLeft') { select(sel - 1); return true; }
      if (e.key === 'ArrowRight') { select(sel + 1); return true; }
      if (e.key === 'Enter' && !(document.activeElement && document.activeElement !== document.body)) { $('heroGo').click(); return true; }
      return false;
    },
    reset() { key = null; },               // next time, start at what was watched last
    refresh() { show(true); },
    get items() { return items; },
  };
}
