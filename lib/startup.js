'use strict';
// Makes sure the app always opens, and leaves a trace when it doesn't:
//   log()            – small log file in the app's data folder (never contains video names or paths)
//   begin()          – counts starts that never reached "ready"; after two in a row, start without the GPU
//   ready()          – the player page is up: the start worked
//   nextStartSafe()  – ask for the no-GPU start next time (the page could not create its renderer)

const fs = require('fs');
const path = require('path');

const MAX_LOG = 256 * 1024;
const FAILS_BEFORE_SAFE = 2;

function createStartup(dir, version = '') {
  const logFile = path.join(dir, 'logs', 'lumen.log');
  const stateFile = path.join(dir, 'startup.json');
  let pending = false;

  function log(...parts) {
    const line = `${new Date().toISOString()} ${parts.map((p) => (p instanceof Error ? p.stack || p.message : typeof p === 'object' ? JSON.stringify(p) : String(p))).join(' ')}\n`;
    try {
      fs.mkdirSync(path.dirname(logFile), { recursive: true });
      if (fs.existsSync(logFile) && fs.statSync(logFile).size > MAX_LOG) fs.renameSync(logFile, logFile + '.old');
      fs.appendFileSync(logFile, line);
    } catch { /* read-only profile: carry on without a log */ }
  }
  const read = () => { try { return JSON.parse(fs.readFileSync(stateFile, 'utf8')) || {}; } catch { return {}; } };
  const write = (s) => { try { fs.mkdirSync(dir, { recursive: true }); fs.writeFileSync(stateFile, JSON.stringify(s)); } catch { /* ignore */ } };

  /** Call before the app is ready. Returns true when this start should avoid the graphics driver. */
  function begin() {
    const s = read();
    // A new version gets a fresh chance with the GPU.
    const fails = s.version === version ? Number(s.fails) || 0 : 0;
    const safe = fails >= FAILS_BEFORE_SAFE;
    pending = true;
    write({ version, fails: fails + 1 });
    log(`start ${version}${safe ? ' (safe mode: no GPU)' : ''}${fails ? ` after ${fails} failed start(s)` : ''}`);
    return safe;
  }
  function ready(info) {
    if (pending) { pending = false; write({ version, fails: 0 }); }
    log('ready', info || '');
  }
  function nextStartSafe() { pending = false; write({ version, fails: FAILS_BEFORE_SAFE }); }

  return { log, begin, ready, nextStartSafe, logFile };
}

module.exports = { createStartup, FAILS_BEFORE_SAFE };
