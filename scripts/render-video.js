// Record the PSF Channel Player playing a song with the target settings.
//
// - addInitScript gates AudioContext.resume so the auto-played song stays at
//   position 0 while the (CPU heavy) scan runs.
// - Options are set BEFORE loading the file so no pattern is applied early.
// - The master gain is teed into a MediaStreamDestination; MediaRecorder
//   captures the player's actual audio output.
// - CDP Page.startScreencast captures the UI to JPEG frames with timestamps.
// - Recording stops when the cycle status wraps back to pattern 1/N, i.e. after
//   every instrument had its solo pass.
// - ffmpeg muxes frames + audio into MP4.
//
//   node scripts/render-video.js <analysis.json> [--cap SEC] [--out file.mp4]
'use strict';
const fs = require('fs');
const path = require('path');
const http = require('http');
const { spawnSync } = require('child_process');
const { chromium } = require('playwright');
const ffmpegPath = process.env.FFMPEG_PATH || require('ffmpeg-static');
const { PLAYER } = require('../lib/env');

const arg = (name, dflt) => {
  const i = process.argv.indexOf('--' + name);
  return i >= 0 ? process.argv[i + 1] : dflt;
};

const metaFile = path.resolve(process.argv[2]);
const meta = JSON.parse(fs.readFileSync(metaFile, 'utf8'));
const cap = parseFloat(arg('cap', '0')) || Infinity;
// YouTube API uploads from unverified apps are limited to 15 min; cap at 14 min.
const maxSec = parseFloat(arg('maxsec', '840'));
const outFile = path.resolve(arg('out', path.join('out', meta.title.replace(/[\\/:*?"<>|]/g, '_') + '.mp4')));
const tag = path.basename(metaFile, '.json').replace(/[\\/:*?"<>|]/g, '_');
const workDir = path.join('out', 'work', tag);
const framesDir = path.join(workDir, 'frames');
const audioFile = path.join(workDir, 'audio.webm');

if (!meta.loop) { console.error('no loop detected in node analysis; skipping'); process.exit(1); }
console.log(`song: ${meta.title}`);

const MIME = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8' };
const server = http.createServer((req, res) => {
  let p = decodeURIComponent(new URL(req.url, 'http://x').pathname);
  if (p.endsWith('/')) p += 'index.html';
  const file = path.normalize(path.join(PLAYER, p));
  if (!file.startsWith(PLAYER)) { res.writeHead(403); return res.end(); }
  fs.readFile(file, (err, data) => {
    if (err) { res.writeHead(404); return res.end('nf'); }
    res.writeHead(200, { 'Content-Type': MIME[path.extname(file)] || 'application/octet-stream', 'Cache-Control': 'no-cache' });
    res.end(data);
  });
});

const psfDir = path.dirname(meta.path);
const psflib = fs.readdirSync(psfDir).filter((f) => /\.psflib$/i.test(f)).map((f) => path.join(psfDir, f));

const INIT = `
(() => {
  window.__pt = { ctxs: [], mss: null, allowAudio: false };
  const origResume = AudioContext.prototype.resume;
  AudioContext.prototype.resume = function () {
    if (!window.__pt.allowAudio) return Promise.resolve();
    return origResume.call(this);
  };
  const origAC = window.AudioContext;
  window.AudioContext = function (...a) {
    const c = Reflect.construct(origAC, a);
    window.__pt.ctxs.push(c);
    return c;
  };
  Object.setPrototypeOf(window.AudioContext, origAC);
  window.AudioContext.prototype = origAC.prototype;
  const origGain = AudioContext.prototype.createGain;
  AudioContext.prototype.createGain = function () {
    const g = origGain.call(this);
    try {
      const mss = this.createMediaStreamDestination();
      g.connect(mss);
      window.__pt.mss = mss;
    } catch (e) {}
    return g;
  };
})();
`;

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

(async () => {
  fs.rmSync(workDir, { recursive: true, force: true });
  fs.mkdirSync(framesDir, { recursive: true });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const port = server.address().port;

  const browser = await chromium.launch({
    channel: 'chromium',
    args: ['--autoplay-policy=no-user-gesture-required', '--disable-dev-shm-usage'],
  });
  const context = await browser.newContext({ viewport: { width: 1280, height: 720 } });
  await context.addInitScript(INIT);
  // block ads / analytics so no ad slot is rendered into the recording
  const BLOCKED = /shinobi\.jp|googletagmanager|google-analytics|doubleclick|googlesyndication|adservice|ads-twitter|analytics\.twitter/i;
  await context.route('**/*', (route) => {
    if (BLOCKED.test(route.request().url())) return route.abort();
    return route.continue();
  });
  const page = await context.newPage();
  page.on('pageerror', (e) => console.error('[pageerror]', e.message));

  await page.goto(`http://127.0.0.1:${port}/psf.html`);

  // ---- set all options BEFORE loading the song (no pattern applied early) ----
  await page.click('#groupGrp');                 // 楽器ごと
  await page.selectOption('#repeatMode', 'game'); // ゲームと同じループ
  await page.selectOption('#cycleMode', 'seq');   // 順番に
  await page.selectOption('#cyclePattern', 'solo'); // 1 楽器ごと
  await page.selectOption('#zoom', '0');          // 曲全体
  await page.click('#viewMix');                   // 重ねて表示
  const pressed = await page.getAttribute('#quietOff', 'aria-pressed');
  if (pressed !== 'true') await page.click('#quietOff'); // OFF を小さく鳴らす

  await page.setInputFiles('#file', [meta.path, ...psflib]);
  console.log('files loaded, waiting for analysis...');

  // suspend audio as soon as the context exists (it autostarts running)
  await page.waitForFunction(() => window.__pt && window.__pt.ctxs.length > 0, { timeout: 60000 });
  await page.evaluate(() => { for (const c of window.__pt.ctxs) c.suspend(); });
  console.log('audio suspended');

  await page.waitForFunction(
    () => /ループ|検出できません/.test(document.getElementById('anaStatus').textContent),
    { timeout: 20 * 60 * 1000, polling: 2000 }
  );
  const ana = await page.textContent('#anaStatus');
  console.log('analysis:', ana);
  if (/検出できません/.test(ana)) { console.error('no loop detected in browser; aborting'); process.exit(2); }

  // crop the viewport at the bottom of the piano-roll (.viz) area so the
  // playlist / about / footer sections below it are not recorded.
  // measured after analysis so the populated instrument list is accounted for.
  const pageH = await page.evaluate(() => {
    const el = document.querySelector('.viz');
    const bottom = el ? el.getBoundingClientRect().bottom + window.scrollY : 0;
    const full = Math.max(document.body.scrollHeight, document.documentElement.scrollHeight);
    return Math.min(2000, Math.max(720, Math.ceil((bottom || full) + 8)));
  });
  // libx264/yuv420p requires even dimensions
  const evenH = pageH + (pageH % 2);
  await page.setViewportSize({ width: 1280, height: evenH });
  console.log('viewport height:', evenH);

  const pre = await page.evaluate(() => ({
    elapsed: document.getElementById('elapsed').textContent,
    play: document.getElementById('play').textContent,
    hasCtx: window.__pt.ctxs.length > 0,
    hasMss: !!window.__pt.mss,
  }));
  console.log('pre-play state:', JSON.stringify(pre));
  if (!pre.hasMss) { console.error('no audio graph found'); process.exit(2); }
  // if for some reason playback is not running, start it (suspended -> stays put)
  if (pre.play === '▶') await page.click('#play');

  // ---- rewind to 0 while still suspended ----
  await page.evaluate(() => {
    const seek = document.getElementById('seek');
    seek.value = '0';
    seek.dispatchEvent(new Event('change', { bubbles: true }));
  });
  await page.waitForFunction(() => document.getElementById('seekStatus').textContent === '', { timeout: 120000 });
  await sleep(300);
  const pos0 = await page.evaluate(() => ({
    elapsed: document.getElementById('elapsed').textContent,
    ctxState: window.__pt.ctxs.map((c) => c.state).join(','),
  }));
  console.log('rewound:', JSON.stringify(pos0));

  // ---- start audio capture ----
  const recStartWall = Date.now();
  await page.evaluate(() => {
    const s = window.__pt.mss.stream;
    const mime = MediaRecorder.isTypeSupported('audio/webm;codecs=opus') ? 'audio/webm;codecs=opus' : 'audio/webm';
    const rec = new MediaRecorder(s, { mimeType: mime, audioBitsPerSecond: 256000 });
    window.__pt.chunks = [];
    rec.ondataavailable = (e) => { if (e.data && e.data.size) window.__pt.chunks.push(e.data); };
    rec.start(5000);
    window.__pt.rec = rec;
  });
  await sleep(300);

  // ---- screencast ----
  const cdp = await context.newCDPSession(page);
  const metaLog = fs.createWriteStream(path.join(workDir, 'frames.jsonl'));
  const pendingWrites = [];
  let frameCount = 0, wallFirstFrame = 0;
  cdp.on('Page.screencastFrame', (ev) => {
    if (!wallFirstFrame) wallFirstFrame = Date.now();
    const name = `f${String(frameCount).padStart(6, '0')}.jpg`;
    frameCount++;
    pendingWrites.push(new Promise((res, rej) =>
      fs.writeFile(path.join(framesDir, name), Buffer.from(ev.data, 'base64'), (e) => (e ? rej(e) : res()))));
    metaLog.write(JSON.stringify({ f: name, ts: ev.metadata.timestamp }) + '\n');
    cdp.send('Page.screencastFrameAck', { sessionId: ev.sessionId }).catch(() => {});
  });
  await cdp.send('Page.startScreencast', {
    format: 'jpeg', quality: 75, maxWidth: 1280, maxHeight: evenH, everyNthFrame: 2,
  });
  await sleep(500);

  // ---- release audio: this is t=0 for both video and audio ----
  const resumeWall = Date.now();
  await page.evaluate(() => {
    window.__pt.allowAudio = true;
    for (const c of window.__pt.ctxs) c.resume();
  });
  console.log('playback released');

  // video t0 in screencast ts units: first frame ts + (resumeWall - wallFirstFrame)/1000
  // audio offset: music starts resumeWall, recorder started ~recStartWall
  const audioOffset = (resumeWall - recStartWall) / 1000;

  // ---- wait for the solo cycle to complete ----
  const limitMs = Math.min(cap === Infinity ? Infinity : cap * 1000, maxSec * 1000);
  const deadline = Date.now() + (limitMs === Infinity ? 90 * 60 * 1000 : limitMs);
  let lastK = -1, wrapped = false, seenStatus = '';
  while (Date.now() < deadline) {
    await sleep(1000);
    const txt = await page.textContent('#cycleStatus').catch(() => '');
    seenStatus = txt;
    const m = txt.match(/（(\d+)\/(\d+)）/);
    if (m) {
      const k = +m[1], n = +m[2];
      if (k === 1 && lastK === n) { wrapped = true; break; }
      lastK = k;
    }
    process.stderr.write(`\rstatus="${txt}" frames=${frameCount}`);
  }
  console.log(`\nstop: ${wrapped ? 'cycle complete' : 'timeout/cap'} (last status: "${seenStatus}")`);

  const stopWall = Date.now();
  await cdp.send('Page.stopScreencast');
  await page.evaluate(() => { try { window.__pt.rec.stop(); } catch (e) {} });
  await sleep(1500);
  metaLog.end();
  await new Promise((r) => metaLog.on('finish', r));
  await Promise.all(pendingWrites);
  console.log(`captured ${frameCount} frames, wall ${((stopWall - resumeWall) / 1000).toFixed(0)}s`);

  // ---- pull audio (in slices: a full-song webm can exceed CDP message limits) ----
  const blobSize = await page.evaluate(() => new Blob(window.__pt.chunks || []).size);
  const SLICE = 4 * 1024 * 1024;
  const parts = [];
  for (let off = 0; off < blobSize; off += SLICE) {
    const b64 = await page.evaluate(async ([o, l]) => {
      const blob = new Blob(window.__pt.chunks || []);
      const buf = await blob.slice(o, o + l).arrayBuffer();
      const u8 = new Uint8Array(buf);
      let s = '';
      for (let i = 0; i < u8.length; i += 0x8000) s += String.fromCharCode.apply(null, u8.subarray(i, i + 0x8000));
      return btoa(s);
    }, [off, SLICE]);
    parts.push(Buffer.from(b64, 'base64'));
    process.stderr.write(`\raudio ${Math.min(100, Math.round((off / blobSize) * 100))}%`);
  }
  console.log('');
  fs.writeFileSync(audioFile, Buffer.concat(parts));
  console.log('audio bytes:', fs.statSync(audioFile).size);

  await browser.close();
  server.close();

  // ---- frame timestamps -> video start aligned to resumeWall ----
  const metas = fs.readFileSync(path.join(workDir, 'frames.jsonl'), 'utf8').trim().split('\n').filter(Boolean).map(JSON.parse);
  const videoDelay = wallFirstFrame ? (resumeWall - wallFirstFrame) / 1000 : 0;
  const t0 = metas.length ? metas[0].ts + videoDelay : 0;
  const used = metas.filter((m) => m.ts >= t0 - 0.001);
  const vdur = used.length ? used[used.length - 1].ts - t0 : 0;
  console.log(`video: ${used.length} frames, ${vdur.toFixed(1)}s, audio offset ${audioOffset.toFixed(2)}s`);

  const absFrames = path.resolve(framesDir);
  const lines = [];
  for (let i = 0; i < used.length; i++) {
    const f = path.join(absFrames, used[i].f);
    const next = i + 1 < used.length ? used[i + 1].ts : used[i].ts + 0.5;
    const dur = Math.max(0.001, Math.min(10, next - used[i].ts));
    lines.push(`file '${f.replace(/\\/g, '/')}'`, `duration ${dur.toFixed(4)}`);
  }
  if (used.length) lines.push(`file '${path.join(absFrames, used[used.length - 1].f).replace(/\\/g, '/')}'`);
  const listFile = path.join(workDir, 'frames.txt');
  fs.writeFileSync(listFile, lines.join('\n'));

  // ---- ffmpeg ----
  const wavFile = path.join(workDir, 'audio.wav');
  const ff1 = spawnSync(ffmpegPath, ['-y', '-ss', String(Math.max(0, audioOffset - 0.05)), '-i', audioFile, '-t', String(vdur + 10), '-ar', '44100', '-ac', '2', wavFile], { stdio: 'inherit' });
  if (ff1.status !== 0) throw new Error('audio decode failed');
  fs.mkdirSync(path.dirname(outFile), { recursive: true });
  const ff2 = spawnSync(ffmpegPath, [
    '-y', '-f', 'concat', '-safe', '0', '-i', listFile,
    '-i', wavFile,
    '-vf', 'fps=30,format=yuv420p', '-c:v', 'libx264', '-crf', '20', '-preset', 'medium',
    '-c:a', 'aac', '-b:a', '192k', '-t', String(vdur),
    outFile,
  ], { stdio: 'inherit' });
  if (ff2.status !== 0) throw new Error('ffmpeg mux failed');
  console.log('wrote', outFile, `(${vdur.toFixed(0)}s)`);
})().catch((e) => {
  console.error(e);
  server.close();
  process.exit(1);
});
