// Subtitles: SRT, WebVTT and ASS/SSA text → timed cues. Pure functions, no DOM.

const time = (s) => {
  const m = /^(?:(\d+):)?(\d{1,2}):(\d{1,2})(?:[.,](\d{1,3}))?$/.exec(s.trim());
  return m ? (+m[1] || 0) * 3600 + +m[2] * 60 + +m[3] + (m[4] ? +m[4].padEnd(3, '0') / 1000 : 0) : NaN;
};

const ENTITIES = { '&amp;': '&', '&lt;': '<', '&gt;': '>', '&nbsp;': ' ', '&lrm;': '', '&rlm;': '', '&quot;': '"', '&#39;': "'" };
/** Keep only the words: styling tags such as <i>, <c.yellow>, {\an8} go. */
function plain(t) {
  return t.replace(/\{\\[^}]*\}/g, '').replace(/<\/?[a-z][^>]*>|<\d[\d:.]*>/gi, '')
    .replace(/&(amp|lt|gt|nbsp|lrm|rlm|quot|#39);/g, (e) => ENTITIES[e])
    .split('\n').map((l) => l.trim()).filter(Boolean).join('\n');
}

function parseAss(text) {
  const cues = [];
  let fields = ['layer', 'start', 'end', 'style', 'name', 'marginl', 'marginr', 'marginv', 'effect', 'text'];
  let events = false;
  for (const line of text.split('\n')) {
    if (/^\s*\[/.test(line)) { events = /^\s*\[events\]/i.test(line); continue; }
    if (!events) continue;
    const m = /^(Format|Dialogue):\s*(.*)$/i.exec(line);
    if (!m) continue;
    if (m[1].toLowerCase() === 'format') { fields = m[2].split(',').map((f) => f.trim().toLowerCase()); continue; }
    const parts = m[2].split(',');
    const row = {};
    fields.forEach((f, i) => { row[f] = i === fields.length - 1 ? parts.slice(i).join(',') : parts[i]; });   // the text may contain commas
    if (/\{[^}]*\\p[1-9]/.test(row.text || '')) continue;                       // vector drawings, not words
    const start = time(row.start || ''), end = time(row.end || '');
    const t = plain((row.text || '').replace(/\\N/g, '\n').replace(/\\n/g, ' ').replace(/\\h/g, ' '));
    if (t && end > start) cues.push({ start, end, text: t });
  }
  return cues;
}

/** Any supported subtitle text → cues sorted by start time. */
export function parseSubs(raw) {
  const text = String(raw || '').replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n');
  let cues = [];
  if (/^\s*\[script info\]/i.test(text) || /^Dialogue:/m.test(text)) cues = parseAss(text);
  else {
    // SRT and WebVTT share the "start --> end" line; everything until the next blank line is the text.
    const lines = text.split('\n');
    for (let i = 0; i < lines.length; i++) {
      const m = /^\s*([\d:.,]+)\s*-->\s*([\d:.,]+)/.exec(lines[i]);
      if (!m) continue;
      const start = time(m[1]), end = time(m[2]);
      const body = [];
      while (i + 1 < lines.length && lines[i + 1].trim() && !/-->/.test(lines[i + 1])) body.push(lines[++i]);
      const t = plain(body.join('\n'));
      if (t && end > start) cues.push({ start, end, text: t });
    }
  }
  return cues.sort((a, b) => a.start - b.start || a.end - b.end);
}

/** Text to show at time t (several cues can overlap). */
export function cueAt(cues, t) {
  let lo = 0, hi = cues.length;
  while (lo < hi) { const m = (lo + hi) >> 1; if (cues[m].start <= t) lo = m + 1; else hi = m; }
  const out = [];
  for (let i = lo - 1; i >= 0 && i > lo - 60; i--) if (cues[i].end > t && !out.includes(cues[i].text)) out.unshift(cues[i].text);
  return out.join('\n');
}

const names = (() => { try { return new Intl.DisplayNames(['en'], { type: 'language' }); } catch { return null; } })();
// Three-letter codes used by video files that the browser's language list doesn't know under that spelling.
const ALIAS = { fre: 'fr', ger: 'de', dut: 'nl', chi: 'zh', cze: 'cs', gre: 'el', rum: 'ro', slo: 'sk', per: 'fa', ice: 'is', may: 'ms', mac: 'mk', alb: 'sq', arm: 'hy', baq: 'eu', bur: 'my', geo: 'ka', wel: 'cy', tib: 'bo' };
/** "eng" → "English". Unknown codes come back in capitals. */
export function languageName(code) {
  if (!code) return '';
  const c = ALIAS[code.toLowerCase()] || code;
  try { const n = names && names.of(c); if (n && n.toLowerCase() !== c.toLowerCase()) return n; } catch { /* not a language code */ }
  return code.toUpperCase();
}
