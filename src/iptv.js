// IPTV: one place for every channel you've added. Lists (links or files), single channels, favourites.
// The first half is plain data handling (tested in test/iptv.test.mjs); createIptv() below is the screen.

/** Ready-made lists of free, official channels. They live in the repo, so dead channels can be replaced without an app update. */
import { tintFor } from './home.js';
const RAW = 'https://raw.githubusercontent.com/unknownleaves/lumen-vr-player/main/iptv/';
export const STARTERS = [
  { name: 'USA TV', note: 'News, weather and Al Jazeera English', url: RAW + 'usa-tv.m3u' },
  { name: 'Movies', note: 'Free movie channels', url: RAW + 'movies.m3u' },
  { name: 'Kids', note: 'Cartoons and shows for little kids', url: RAW + 'kids.m3u' },
];
export const FAVS = 'favs', MINE = 'mine', ALL = 'all';

const slim = ({ name, url, group }) => ({ name: String(name || url), url, ...(group ? { group } : {}) });
const newId = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 6);

/** Add a list, or update the one already there (same link, or same name for lists that came from a file). */
export function putList(store, { name, url, items }) {
  const same = (s) => s.id !== FAVS && s.id !== MINE && (url ? s.url === url : !s.url && s.name.toLowerCase() === name.toLowerCase());
  const old = store.find(same);
  const entry = { id: old ? old.id : newId(), name: old ? old.name : name, ...(url ? { url } : { items: items.map(slim) }) };
  return { store: old ? store.map((s) => (s === old ? entry : s)) : [...store, entry], id: entry.id, added: !old };
}
/** Add a channel to a built-in list ("My channels" or Favorites). */
export function putChannel(store, id, ch) {
  const list = store.find((s) => s.id === id) || { id, name: id === FAVS ? 'Favorites' : 'My channels', items: [] };
  const items = list.items.some((c) => c.url === ch.url) ? list.items.map((c) => (c.url === ch.url ? slim(ch) : c)) : [...list.items, slim(ch)];
  return [...store.filter((s) => s.id !== id), { ...list, items }];
}
export function dropChannel(store, id, url) {
  return store.map((s) => (s.id === id ? { ...s, items: s.items.filter((c) => c.url !== url) } : s)).filter((s) => !(s.id === MINE && !s.items.length));
}
export const isFav = (store, url) => (store.find((s) => s.id === FAVS)?.items || []).some((c) => c.url === url);

/** Channels of several lists as one, each address once. */
export function mergeChannels(lists) {
  const seen = new Set(), out = [];
  for (const items of lists) for (const c of items || []) if (!seen.has(c.url)) { seen.add(c.url); out.push(c); }
  return out;
}
export function filterChannels(items, { q = '', group = null } = {}) {
  const words = q.toLowerCase().split(/\s+/).filter(Boolean);
  return items.filter((c) => {
    if (words.length) { const h = `${c.name} ${c.group || ''}`.toLowerCase(); return words.every((w) => h.includes(w)); }
    return group === null || (c.group || '') === group;
  });
}
/** Two letters for a channel's tile: "ABC News Live" → "AB", "Court TV" → "CT". */
export function initials(name) {
  const w = String(name).replace(/[^\p{L}\p{N} ]+/gu, ' ').trim().split(/\s+/).filter(Boolean);
  if (!w.length) return 'TV';
  const first = [...w[0]];
  return (first.length <= 4 && w[0] === w[0].toUpperCase() && first.length > 1 ? first.slice(0, 3).join('') : first[0] + (w[1] ? [...w[1]][0] : first[1] || '')).toUpperCase();
}

const PAGE = 300;

/**
 * d: { $, esc, toast, storage: {list, saveAll}, links(), playlists(), dropLinks(urls), dropPlaylist(name), readList(item) → {items} | {channel:true},
 *      groupsOf, looksLikeList, isStreamUrl, directListUrl, streamName, play(items, index, name), nowUrl(), pickFile() }
 */
export function createIptv(d) {
  const { $, esc } = d;
  let store = [];                 // what's saved
  let extra = [];                 // shown but kept elsewhere: saved stream links, playlists of channels, lists opened in private mode
  const temp = [];                // lists opened in private mode, gone when Lumen closes
  const loaded = new Map();       // list link → { items, error, busy, at }
  let sel = ALL, group = null, q = '', limit = PAGE, seq = 0;

  const lists = () => [...store.filter((s) => s.id !== FAVS && s.id !== MINE), ...extra, ...temp];
  const byId = (id) => store.find((s) => s.id === id) || extra.find((s) => s.id === id) || temp.find((s) => s.id === id);
  const itemsOf = (s) => (!s ? [] : s.url ? loaded.get(s.url)?.items || [] : s.items || []);
  const everything = () => mergeChannels([itemsOf(byId(MINE)), ...lists().map(itemsOf)]);

  async function refreshStore() {
    store = await d.storage.list();
    const [links, pls] = await Promise.all([d.links(), d.playlists()]);
    const next = [], singles = [];
    for (const l of links) {
      if (!d.isStreamUrl(l.url) || store.some((s) => s.url === l.url)) continue;
      if (d.looksLikeList(l.url) && !loaded.get(l.url)?.channel) next.push({ id: 'link:' + l.url, name: l.name, url: l.url, from: 'link' });
      else singles.push(slim(l));
    }
    if (singles.length) next.unshift({ id: 'links', name: 'Saved links', items: singles, from: 'link' });
    for (const p of pls) {
      if (!p.items.length || !p.items.every((x) => d.isStreamUrl(x.url))) continue;
      if ([...store, ...next].some((s) => s.name.toLowerCase() === p.name.toLowerCase())) continue;
      next.push({ id: 'pl:' + (p.id || p.name), name: p.name, items: p.items.map(slim), from: 'playlist' });
    }
    extra = next;
  }
  async function fetchList(s, again = false) {
    const had = loaded.get(s.url);
    if (had && (had.busy || (!again && !had.error))) return;
    loaded.set(s.url, { items: had?.items || [], busy: true });
    let res;
    try {
      const r = await d.readList({ name: s.name, url: s.url });
      res = r.channel ? { items: [], channel: true } : { items: r.items.map(slim), error: r.items.length ? '' : 'This list has no channels in it.' };
    } catch (e) { res = { items: had?.items || [], error: e.message || 'Could not download this list.' }; }
    loaded.set(s.url, res);
    if (res.channel) {                      // a saved link that turned out to be one channel, not a list
      if (sel === s.id) sel = ALL;
      await refreshStore();
    }
    if (isOpen()) render();
  }
  const isOpen = () => !$('iptv').hidden;

  async function open(id) {
    const mine = ++seq;
    if (id) { sel = id; group = null; q = ''; $('tvSearch').value = ''; }
    limit = PAGE;
    showAdd(false);
    $('iptv').hidden = false;
    nav(true);
    render(true);
    await refreshStore();
    if (mine !== seq || !isOpen()) return;
    if (sel !== ALL && !byId(sel)) { sel = ALL; group = null; }
    render();
    for (const s of lists()) if (s.url) fetchList(s);
    const now = $('tvGrid').querySelector('.ch.now');
    if (now) now.scrollIntoView({ block: 'center' });
  }
  const nav = (tv) => { $('tvHome').classList.toggle('on', tv); $('navHome').classList.toggle('on', !tv); };
  function close() { $('iptv').hidden = true; seq++; nav(false); }

  async function commit(next, msg) {
    const before = store;
    store = next;
    try { await d.storage.saveAll(next); if (msg) d.toast(msg, 2600); return true; } catch (e) { store = before; d.toast(e.message, 5000); return false; } finally { if (isOpen()) render(); }
  }
  /** A list the user opened anywhere in Lumen: keep it here and show it. */
  async function addList({ name, url, items }, { keep = true } = {}) {
    if (url) loaded.set(url, { items: items.map(slim) });
    let id;
    if (keep) {
      await refreshStore();
      const r = putList(store, { name, url, items });
      if (await commit(r.store, r.added ? `Added “${name}” to Live TV` : `Updated “${byName(r)}” in Live TV`)) id = r.id;
    }
    if (!id) {                               // private mode, or it couldn't be saved: still show it
      const t = { id: 'temp:' + newId(), name, items: items.map(slim), from: 'temp' };
      const i = temp.findIndex((x) => x.name === name);
      if (i >= 0) temp.splice(i, 1, t); else temp.push(t);
      id = t.id;
    }
    await open(id);
  }
  const byName = (r) => r.store.find((s) => s.id === r.id)?.name;

  async function addLink(raw, name) {
    let u = raw.trim();
    if (!u) return d.toast('Paste a link first');
    if (!/^[a-z][a-z0-9+.-]*:\/\//i.test(u)) u = 'http://' + u;
    u = d.directListUrl(u);
    if (!d.isStreamUrl(u)) return d.toast('That doesn’t look like a channel or list link', 3500);
    const label = name.trim() || d.streamName(u).replace(/\.(m3u8?|pls|xspf|asx)$/i, '');
    $('tvAddGo').disabled = true; $('tvAddGo').textContent = 'Checking…';
    try {
      const r = await d.readList({ name: label, url: u });
      if (!r.channel) {
        if (!r.items.length) return d.toast('No channels found in that list', 4000);
        return await addList({ name: label, url: u, items: r.items });
      }
    } catch (e) {
      if (d.looksLikeList(u) && !/\.m3u8(\?|#|$)/i.test(u)) return d.toast('Could not open that list: ' + e.message, 5000);
    } finally { $('tvAddGo').disabled = false; $('tvAddGo').textContent = 'Add'; }
    await refreshStore();
    if (await commit(putChannel(store, MINE, { name: label, url: u }), `Added “${label}” to My channels`)) { sel = MINE; group = null; showAdd(false); render(); }
  }

  function showAdd(on) {
    $('tvAddBox').hidden = !on;
    $('tvAdd').classList.toggle('on', on);
    if (on) { $('tvUrl').value = ''; $('tvName').value = ''; $('tvUrl').focus(); }
  }

  // ---- drawing
  function railButton(id, name, count, icon, cls = '') {
    const b = document.createElement('button');
    b.className = `tv-src ${cls} ${sel === id && !q ? 'on' : ''}`;
    b.innerHTML = `<svg><use href="#i-${icon}"/></svg><span>${esc(name)}</span><small>${esc(String(count))}</small>`;
    if (sel === id && !q) b.setAttribute('aria-current', 'true');
    b.onclick = () => { sel = id; group = null; q = ''; $('tvSearch').value = ''; limit = PAGE; render(); $('tvGrid').scrollTop = 0; };
    if (id === ALL || id === FAVS) return b;
    // Every list has its own delete button; the second press confirms.
    const row = document.createElement('div');
    row.className = 'tv-row' + (sel === id && !q ? ' on' : '');
    const del = document.createElement('button');
    const sure = armed === id;
    del.className = 'tv-del' + (sure ? ' sure' : '');
    del.title = `Delete “${name}”`;
    del.setAttribute('aria-label', sure ? `Really delete ${name}?` : `Delete ${name}`);
    del.innerHTML = sure ? 'Delete?' : '<svg><use href="#i-trash"/></svg>';
    del.onclick = () => askDelete(id);
    b.onkeydown = (e) => { if (e.key === 'Delete') { askDelete(id); $('tvRail').querySelector('.tv-del.sure')?.focus(); } };
    row.append(b, del);
    return row;
  }
  let armed = null, armTimer = 0;
  function askDelete(id) {
    clearTimeout(armTimer);
    if (armed !== id) {
      armed = id; render();
      armTimer = setTimeout(() => { armed = null; if (isOpen()) render(); }, 4000);
      return;
    }
    armed = null;
    deleteList(id);
  }
  async function deleteList(id) {
    const s = byId(id);
    if (!s) return render();
    if (sel === id) { sel = ALL; group = null; }
    const msg = `Deleted “${s.name}”`;
    if (!s.from) return commit(store.filter((x) => x.id !== id), msg);
    try {
      if (s.from === 'temp') temp.splice(temp.indexOf(s), 1);
      else if (s.from === 'playlist') await d.dropPlaylist(s.name);
      else await d.dropLinks(s.url ? [s.url] : s.items.map((c) => c.url));
      d.toast(msg, 2600);
    } catch (e) { d.toast(e.message, 5000); }
    await refreshStore();
    if (isOpen()) render();
  }
  function render(first = false) {
    const all = everything();
    const favs = itemsOf(byId(FAVS));
    const rail = $('tvRail');
    rail.innerHTML = '';
    rail.append(railButton(ALL, 'All channels', all.length, 'live'), railButton(FAVS, 'Favorites', favs.length, 'star'));
    const mine = byId(MINE);
    if (mine) rail.append(railButton(MINE, 'My channels', mine.items.length, 'tv'));
    for (const s of lists()) {
      const st = s.url ? loaded.get(s.url) : null;
      rail.append(railButton(s.id, s.name, st?.busy ? '…' : st?.error ? '!' : itemsOf(s).length, 'list', st?.error ? 'bad' : ''));
    }
    const src = sel === ALL ? null : byId(sel);
    const base = q ? mergeChannels([favs, all]) : sel === ALL ? all : itemsOf(src);
    // groups inside the chosen list
    const groups = q ? [] : d.groupsOf(base);
    if (group !== null && !groups.some((g) => g.name === group)) group = null;
    const gr = $('tvGroups');
    gr.innerHTML = '';
    gr.hidden = groups.length < 2;
    if (!gr.hidden) for (const g of [{ name: null, count: base.length }, ...groups]) {
      const b = document.createElement('button');
      b.className = group === g.name ? 'on' : '';
      b.textContent = g.name === null ? 'Everything' : g.name || 'Other';
      b.onclick = () => { group = g.name; limit = PAGE; render(); $('tvGrid').scrollTop = 0; };
      gr.append(b);
    }
    const shown = filterChannels(base, { q, group });
    const st = src?.url ? loaded.get(src.url) : null;
    $('tvTitle').textContent = q ? `Results for “${q}”` : sel === ALL ? 'All channels' : sel === FAVS ? 'Favorites' : src?.name || '';
    $('tvCount').textContent = shown.length ? `${shown.length} channel${shown.length > 1 ? 's' : ''}` : '';
    const own = !q && src && !src.from && sel !== FAVS;
    $('tvRefresh').hidden = !(own && src.url) && !(src?.from === 'link' && src.url && !q);
    $('tvRename').hidden = !own || sel === MINE;
    $('tvRemove').hidden = !!q || sel === ALL || sel === FAVS;
    $('tvRemove').textContent = armed === sel ? 'Delete it?' : 'Delete list';
    drawGrid(shown, { st, src, first, name: $('tvTitle').textContent });
  }
  function drawGrid(shown, { st, src, first, name }) {
    const grid = $('tvGrid');
    const top = grid.scrollTop;
    grid.innerHTML = '';
    const now = d.nowUrl();
    shown.slice(0, limit).forEach((c, i) => {
      const el = document.createElement('div');
      const fav = isFav(store, c.url);
      el.className = 'ch' + (c.url === now ? ' now' : '');
      el.innerHTML = `<button class="ch-go"><span class="ch-id" style="background:${tintFor(c.name)}">${esc(initials(c.name))}</span><span class="ch-tx"><b>${esc(c.name)}</b><small>${c.url === now ? 'On now' : esc(c.group || 'Live')}</small></span></button>` +
        `<button class="ch-star ${fav ? 'on' : ''}" aria-pressed="${fav}" title="${fav ? 'Remove from favorites' : 'Add to favorites'}"><svg><use href="#i-star"/></svg></button>` +
        (sel === MINE && !q ? '<button class="ch-star ch-del" title="Delete this channel"><svg><use href="#i-close"/></svg></button>' : '');
      el.title = c.name;
      el.querySelector('.ch-go').onclick = () => {
        close();
        // The channels around it go in the queue, so Next and Previous change channel.
        const from = Math.max(0, i - 200);
        d.play(shown.slice(from, i + 300).map(({ name: n, url }) => ({ name: n, url })), i - from, name);
      };
      el.querySelector('.ch-star').onclick = () => commit(fav ? dropChannel(store, FAVS, c.url) : putChannel(store, FAVS, c));
      const del = el.querySelector('.ch-del');
      if (del) del.onclick = () => commit(dropChannel(store, MINE, c.url), `Deleted “${c.name}”`).then(() => { if (!byId(MINE)) { sel = ALL; render(); } });
      grid.append(el);
    });
    if (shown.length > limit) {
      const more = Object.assign(document.createElement('button'), { className: 'ghost sm tv-more', textContent: `Show more (${shown.length - limit})` });
      more.onclick = () => { limit += PAGE; render(); };
      grid.append(more);
    }
    grid.scrollTop = top;
    if (shown.length) return;
    const busy = first || st?.busy || (sel === ALL && [...loaded.values()].some((x) => x.busy));
    const box = document.createElement('div');
    box.className = 'tv-empty';
    if (busy) box.innerHTML = '<p>Loading channels…</p>';
    else if (q) box.innerHTML = '<b>No matching channels</b><p>Try part of the name or a category.</p>';
    else if (sel === FAVS) box.innerHTML = '<b>No favorites yet</b><p>Press the star on a channel to keep it here.</p>';
    else if (st?.error) box.innerHTML = `<b>This list didn’t open</b><p>${esc(st.error)}</p>`;
    else box.innerHTML = '<b>Add your first channels</b><p>Start with a ready-made list, or press Add for your own link or .m3u file. Lists you open anywhere in Lumen are kept here.</p>';
    if (!busy && !q && sel === ALL) box.append(starters());
    grid.append(box);
  }
  function starters() {
    const w = document.createElement('div');
    w.className = 'tv-start';
    for (const s of STARTERS) {
      if (store.some((x) => x.url === s.url)) continue;
      const b = document.createElement('button');
      b.className = 'ghost';
      b.innerHTML = `<svg><use href="#i-plus"/></svg><span><b>${esc(s.name)}</b><small>${esc(s.note)}</small></span>`;
      b.onclick = async () => {
        b.disabled = true;
        try { const r = await d.readList(s); await addList({ name: s.name, url: s.url, items: r.items }); } catch (e) { d.toast('Could not download the list: ' + e.message, 5000); b.disabled = false; }
      };
      w.append(b);
    }
    return w;
  }

  // ---- buttons and keys
  $('tvClose').onclick = close;
  $('tvAdd').onclick = () => { const on = $('tvAddBox').hidden; showAdd(on); if (on) $('tvStarters').replaceChildren(starters()); };
  $('tvAddGo').onclick = () => addLink($('tvUrl').value, $('tvName').value);
  $('tvAddFile').onclick = () => d.pickFile();
  for (const id of ['tvUrl', 'tvName']) $(id).addEventListener('keydown', (e) => { e.stopPropagation(); if (e.key === 'Enter') $('tvAddGo').click(); if (e.key === 'Escape') { showAdd(false); $('tvAdd').focus(); } });
  let timer = 0;
  $('tvSearch').addEventListener('input', () => { clearTimeout(timer); timer = setTimeout(() => { q = $('tvSearch').value.trim(); limit = PAGE; render(); }, 150); });
  $('tvSearch').addEventListener('keydown', (e) => {
    e.stopPropagation();
    if (e.key === 'Escape') { if (q || $('tvSearch').value) { $('tvSearch').value = ''; q = ''; render(); } else close(); }
    if (e.key === 'ArrowDown') { $('tvGrid').querySelector('.ch-go')?.focus(); e.preventDefault(); }
    if (e.key === 'Enter') { clearTimeout(timer); q = $('tvSearch').value.trim(); render(); if (q) $('tvGrid').querySelector('.ch-go')?.click(); }
  });
  $('tvRefresh').onclick = () => { const s = byId(sel); if (s) { fetchList(s, true); render(); } };
  $('tvRename').onclick = () => {
    const s = byId(sel);
    const input = Object.assign(document.createElement('input'), { type: 'text', value: s.name, className: 'q-input', maxLength: 60 });
    const h = $('tvTitle');
    h.replaceChildren(input); input.focus(); input.select();
    let over = false;
    const done = (ok) => { if (over) return; over = true; const n = input.value.trim(); if (ok && n && n !== s.name) commit(store.map((x) => (x.id === s.id ? { ...x, name: n } : x)), 'Renamed'); else render(); };
    input.onkeydown = (e) => { e.stopPropagation(); if (e.key === 'Enter') done(true); if (e.key === 'Escape') done(false); };
    input.onblur = () => done(true);
  };
  $('tvRemove').onclick = () => askDelete(sel);
  /** Keys while the section is open. Returns true when the key was used. */
  function key(e) {
    if (e.key === 'Escape') { if (!$('tvAddBox').hidden) showAdd(false); else close(); return true; }
    if (e.key === 'g' || e.key === 'G') { close(); return true; }
    if (e.key === '/') { $('tvSearch').focus(); return true; }
    if (!/^Arrow/.test(e.key)) return false;
    const go = [...$('tvGrid').querySelectorAll('.ch-go')];
    if (!go.length) return false;
    const i = go.indexOf(document.activeElement);
    if (i < 0) { go[0].focus(); return true; }
    const y = (b) => b.parentElement.offsetTop;
    const cols = go.filter((b) => y(b) === y(go[0])).length;
    const to = i + { ArrowLeft: -1, ArrowRight: 1, ArrowUp: -cols, ArrowDown: cols }[e.key];
    if (to >= 0 && to < go.length) go[to].focus(); else if (e.key === 'ArrowUp') $('tvSearch').focus();
    return true;
  }
  /** For the command bar: channels already known, by name. */
  function search(text, max = 8) {
    const shown = filterChannels(mergeChannels([itemsOf(byId(FAVS)), everything()]), { q: text });
    return shown.slice(0, max).map((c, i) => ({ name: c.name, group: c.group, run: () => d.play(shown.slice(0, 300).map(({ name, url }) => ({ name, url })), i, 'IPTV') }));
  }
  /** Channels for the start screen: favourites first, otherwise the first ones you added. */
  async function forHome(n) {
    await refreshStore();
    const favs = itemsOf(byId(FAVS)).map((c) => ({ ...c, fav: true }));
    if (favs.length < n) { const s = lists().find((x) => x.url); if (s && !everything().length) await fetchList(s); }
    return mergeChannels([favs, everything()]).slice(0, n);
  }
  return { open, close, isOpen, addList, forHome, key, search, refresh: refreshStore };
}
