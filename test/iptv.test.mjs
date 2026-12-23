import assert from 'node:assert/strict';
import fs from 'node:fs';
import { putList, putChannel, dropChannel, isFav, mergeChannels, filterChannels, initials, FAVS, MINE, STARTERS } from '../src/iptv.js';
import { parseM3U, isStreamUrl } from '../src/m3u.js';
const a = { name: 'ABC News', url: 'https://a/1.m3u8', group: 'News', logo: 'x' }, b = { name: 'Movies!', url: 'https://b/2.m3u8' };
// a list from a file keeps its channels; opening it again updates it instead of making a second one
let r = putList([], { name: 'USA', items: [a] });
assert.deepEqual(r.store[0].items, [{ name: 'ABC News', url: 'https://a/1.m3u8', group: 'News' }]);
let r2 = putList(r.store, { name: 'usa', items: [a, b] });
assert.equal(r2.store.length, 1); assert.equal(r2.added, false); assert.equal(r2.id, r.id); assert.equal(r2.store[0].items.length, 2);
// a list from a link keeps only the link; a new name the user gave it survives re-adding
r = putList(r2.store, { name: 'Big', url: 'https://l/x.m3u', items: [a] });
assert.equal(r.store.length, 2); assert.equal(r.store[1].items, undefined);
r2 = putList(r.store.map((s) => (s.url ? { ...s, name: 'Mine' } : s)), { name: 'Big', url: 'https://l/x.m3u', items: [a] });
assert.equal(r2.store.length, 2); assert.equal(r2.store[1].name, 'Mine');
// favourites and single channels
let s = putChannel(r.store, FAVS, a); s = putChannel(s, FAVS, a);
assert.equal(s.find((x) => x.id === FAVS).items.length, 1); assert.ok(isFav(s, a.url)); assert.ok(!isFav(s, b.url));
s = dropChannel(s, FAVS, a.url); assert.ok(!isFav(s, a.url)); assert.equal(r.store.length, 2);
s = dropChannel(putChannel([], MINE, b), MINE, b.url); assert.deepEqual(s, []);
assert.equal(putList(putChannel([], MINE, b), { name: 'My channels', items: [a] }).store.length, 2);
assert.deepEqual(mergeChannels([[a], [a, b], undefined]).map((c) => c.name), ['ABC News', 'Movies!']);
assert.equal(filterChannels([a, b], { q: 'news abc' }).length, 1); assert.equal(filterChannels([a, b], { group: '' })[0], b); assert.equal(filterChannels([a, b]).length, 2);
assert.equal(initials('ABC News Live'), 'ABC'); assert.equal(initials('Court TV'), 'CT'); assert.equal(initials('Gravitas'), 'GR'); assert.equal(initials('***'), 'TV');
// the ready-made lists in the repo are readable
for (const st of STARTERS) {
  const items = parseM3U(fs.readFileSync(new URL('../iptv/' + st.url.split('/').pop(), import.meta.url), 'utf8'));
  assert.ok(items.length >= 5); assert.ok(items.every((i) => i.name && /^https:/.test(i.url) && isStreamUrl(i.url)));
}
console.log('iptv: all checks passed');
