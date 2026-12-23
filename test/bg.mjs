// Measures playback while Lumen is active, beside another window, and fully covered by one.
import { spawn, execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs'; import path from 'node:path'; import os from 'node:os'; import { createRequire } from 'node:module';
const req = createRequire(import.meta.url), sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let ff = 'ffmpeg'; try { ff = req('ffmpeg-static'); } catch {}
const vid = path.join(os.tmpdir(), 'bg test.mp4');
spawnSync(ff, ['-v', 'error', '-y', '-f', 'lavfi', '-i', 'testsrc2=s=1280x720:r=30:d=400', '-f', 'lavfi', '-i', 'sine=300:d=400', '-c:v', 'libx264', '-preset', 'ultrafast', '-pix_fmt', 'yuv420p', '-g', '60', '-c:a', 'aac', vid], { stdio: 'inherit' });
console.log('cores', os.cpus().length, 'video', fs.statSync(vid).size);
const exe = req('electron');
const ps = (s) => execFileSync('powershell', ['-NoProfile', '-Command', s], { encoding: 'utf8' }).trim();
const WIN = `Add-Type 'using System;using System.Text;using System.Runtime.InteropServices;public class W{[DllImport("user32.dll")]public static extern IntPtr GetForegroundWindow();[DllImport("user32.dll")]public static extern int GetWindowText(IntPtr h,StringBuilder s,int n);[DllImport("user32.dll")]public static extern bool MoveWindow(IntPtr h,int x,int y,int w,int t,bool r);[DllImport("user32.dll")]public static extern bool ShowWindow(IntPtr h,int c);[DllImport("user32.dll")]public static extern bool SetForegroundWindow(IntPtr h);}';`;
const front = () => ps(`${WIN}$s=New-Object Text.StringBuilder 200;[void][W]::GetWindowText([W]::GetForegroundWindow(),$s,200);$s.ToString()`);
async function connect() {
  for (let i = 0; i < 60; i++) { try { const l = await (await fetch('http://127.0.0.1:9377/json')).json(); const p = l.find((x) => x.url.includes('index.html')); if (p) { const ws = new WebSocket(p.webSocketDebuggerUrl); await new Promise((ok, no) => { ws.onopen = ok; ws.onerror = no; }); let id = 0; const wait = new Map(); ws.onmessage = (m) => { const d = JSON.parse(m.data); if (wait.has(d.id)) wait.get(d.id)(d.result); }; return async (e) => { const n = ++id; const r = await new Promise((ok) => { wait.set(n, ok); ws.send(JSON.stringify({ id: n, method: 'Runtime.evaluate', params: { expression: e, awaitPromise: true, returnByValue: true } })); }); return r.exceptionDetails ? 'ERR ' + r.exceptionDetails.exception?.description : r.result.value; }; } } catch {} await sleep(500); }
  throw new Error('no window');
}
const MEASURE = (ms) => `new Promise(ok=>{const v=document.querySelector('#video'),q=()=>v.getVideoPlaybackQuality(),a=q(),t0=performance.now(),c0=v.currentTime;let raf=0,vf=0,last=t0,gap=0,go=1;const f=(t)=>{if(!go)return;raf++;const n=performance.now();gap=Math.max(gap,n-last);last=n;requestAnimationFrame(f)};requestAnimationFrame(f);const g=()=>{if(!go)return;vf++;v.requestVideoFrameCallback(g)};v.requestVideoFrameCallback(g);setTimeout(()=>{go=0;const b=q(),s=(performance.now()-t0)/1000;ok({raf:+(raf/s).toFixed(1),videoFrames:+(vf/s).toFixed(1),dropped:b.droppedVideoFrames-a.droppedVideoFrames,longestGapMs:Math.round(gap),speed:+((v.currentTime-c0)/s).toFixed(2),focus:document.hasFocus(),vis:document.visibilityState,upscale:document.querySelector('#upLabel').textContent})},${ms})})`;
const kill = () => spawnSync('taskkill', ['/F', '/T', '/IM', 'electron.exe'], { stdio: 'ignore' });
async function start(settings, extra = []) {
  kill(); await sleep(2000);
  const run = (a) => spawn(exe, ['.', '--remote-debugging-port=9377', '--remote-allow-origins=*', ...extra, ...a], { stdio: 'ignore' });
  run([]); let ev = await connect(); await sleep(3000);
  await ev(`localStorage.setItem('lumen.settings', JSON.stringify(Object.assign(JSON.parse(localStorage['lumen.settings']||'{}'), ${JSON.stringify(settings)}))); setTimeout(()=>location.reload(),50); 1`);
  await sleep(4000); ev = await connect(); run([vid]); await sleep(3500); return ev;
}
const prio = () => ps(`Get-Process electron,ffmpeg* -ErrorAction SilentlyContinue | Group-Object Name,PriorityClass | ForEach-Object { "$($_.Name)=$($_.Count)" }`).replace(/\r?\n/g, '; ');
async function phases(ev, tag) {
  const show = async (n) => console.log(tag.padEnd(16), n.padEnd(22), JSON.stringify(await ev(MEASURE(8000))), '| front:', front(), '|', prio());
  await show('active');
  ps('Start-Process notepad'); await sleep(2500);
  ps(`${WIN}$h=[W]::GetForegroundWindow();[void][W]::MoveWindow($h,0,0,300,200,$true)`); await sleep(1500); await show('beside notepad');
  ps(`${WIN}$h=[W]::GetForegroundWindow();[void][W]::ShowWindow($h,3)`); await sleep(2500); await show('covered');
  spawnSync('taskkill', ['/F', '/IM', 'notepad.exe'], { stdio: 'ignore' }); await sleep(2000); await show('back');
}
for (const [tag, set, extra] of [['scenes off', { scenes: false }, []], ['no occlusion', { scenes: false }, ['--disable-backgrounding-occluded-windows', '--disable-features=CalculateNativeWinOcclusion']]]) await phases(await start(set, extra), tag);
for (const scenes of [false, true]) { const ev = await start({ scenes }); for (let i = 0; i < 3; i++) console.log(('scenes ' + scenes).padEnd(16), ('after opening ' + i).padEnd(22), JSON.stringify(await ev(MEASURE(5000))), prio(), 'strip', await ev("document.querySelectorAll('.sc').length")); }
kill(); process.exit(0);
