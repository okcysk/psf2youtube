// One daily job: pick the next unposted song, analyze, render video,
// upload to YouTube, post to X, and advance state.json.
//   node scripts/daily.js [--dry-run]
'use strict';
const fs = require('fs');
const path = require('path');
const { spawnSync } = require('child_process');

const ROOT = path.resolve(__dirname, '..');
const PSF_DIR = path.join(ROOT, 'psf', 'Final Fantasy Tactics (EMU).zophar');
const STATE_FILE = path.join(ROOT, 'state.json');
const PRIORITY_FILE = path.join(ROOT, 'data', 'priority.txt');
const CACHE_DIR = path.join(ROOT, 'cache');
const OUT_DIR = path.join(ROOT, 'out');
const DRY = process.argv.includes('--dry-run');

function loadState() {
  try { return JSON.parse(fs.readFileSync(STATE_FILE, 'utf8')); }
  catch { return { history: [] }; }
}
function saveState(s) { fs.writeFileSync(STATE_FILE, JSON.stringify(s, null, 2)); }

// Ordered candidate list: priority titles first, then everything else by track number.
function candidates() {
  const files = fs.readdirSync(PSF_DIR).filter((f) => /\.psf$/i.test(f));
  // match priority titles against the filename minus its leading track number
  const strip = (f) => f.replace(/\.psf$/i, '').replace(/^\d+\s+/, '');
  const byTitle = new Map(files.map((f) => [strip(f), f]));
  const seen = new Set();
  const out = [];
  for (const line of fs.readFileSync(PRIORITY_FILE, 'utf8').split(/\r?\n/)) {
    const t = line.trim();
    if (t && byTitle.has(t)) { out.push(byTitle.get(t)); seen.add(strip(byTitle.get(t))); }
  }
  const rest = files.filter((f) => !seen.has(strip(f)))
    .sort((a, b) => parseInt(a) - parseInt(b) || a.localeCompare(b, undefined, { numeric: true }));
  return out.concat(rest);
}

function cachePath(file) {
  return path.join(CACHE_DIR, file.replace(/\.psf$/i, '.json'));
}

function run(cmd, args, opts = {}) {
  const r = spawnSync(cmd, args, { cwd: ROOT, stdio: 'inherit', env: process.env, ...opts });
  if (r.status !== 0) throw new Error(`${cmd} ${args.join(' ')} failed (${r.status})`);
}

function metaOf(file) {
  return JSON.parse(fs.readFileSync(cachePath(file), 'utf8'));
}

const PLAYER_URL = 'https://apoplexy-yyyy.github.io/spcWebPlayer/psf.html';
const PLAYER_URL_JA = 'apoplexy-yyyy.github.io/spcWebPlayer/?lang=ja';
const HASHTAGS = '#ゲーム音楽 #PSF #PlayStation #音源解析';

function postBody(meta, ep) {
  return [
    `🎧 今日のゲーム音楽・パート別に聴いてみた #${ep}`,
    `今日は${meta.game}から${meta.title}！`,
    '',
    '普段はひとつの曲として聴いている音楽も、パートごとに聴くと新しい発見があります。',
    'あなたはどのパートが好きですか？',
  ].join('\n');
}

function ytTitle(meta, ep) {
  return `パート別に聴いてみた #${ep}｜${meta.title} - ${meta.game}`;
}

function description(meta, ep) {
  return [
    `🎧 今日のゲーム音楽・パート別に聴いてみた #${ep}`,
    `🎧 Webプレイヤー: ${PLAYER_URL_JA}`,
    '',
    `今日は${meta.game}から${meta.title}！`,
    '',
    '普段はひとつの曲として聴いている音楽も、パートごとに聴くと新しい発見があります。',
    'あなたはどのパートが好きですか？',
    '',
    HASHTAGS,
  ].join('\n');
}

function xText(meta, ytUrl, ep) {
  const head = [
    `🎧 今日のゲーム音楽・パート別に聴いてみた #${ep}`,
    `今日は${meta.game}から${meta.title}！`,
  ].join('\n');
  return [
    head,
    '',
    HASHTAGS,
    '',
    '🎧動画',
    ytUrl || '(YouTube URL)',
    '',
    '🎧webプレイヤー',
    PLAYER_URL,
  ].join('\n');
}

(async () => {
  const state = loadState();
  const ep = String(state.history.length + 1).padStart(3, '0');

  // retry X posts that failed on previous runs (text is stored in state)
  for (const h of state.history.filter((h) => h.yt && h.x === false && h.xtext)) {
    const tmp = path.join(OUT_DIR, '.retry-x.txt');
    fs.mkdirSync(OUT_DIR, { recursive: true });
    fs.writeFileSync(tmp, h.xtext);
    const xp = spawnSync(process.execPath, [path.join('scripts', 'post-buffer.js'), tmp], { cwd: ROOT, encoding: 'utf8' });
    if (xp.status === 0) { h.x = true; delete h.xtext; saveState(state); console.log(`retried X post for ${h.title}: ok`); }
    else console.error(`X retry for ${h.title} failed again:`, (xp.stderr || '').slice(-300));
  }

  const posted = new Set(state.history.map((h) => h.file));
  const list = candidates().filter((f) => !posted.has(f));
  if (!list.length) { console.log('all songs posted'); return; }

  let done = false;
  for (const file of list) {
    const psf = path.join(PSF_DIR, file);
    if (!fs.existsSync(psf)) continue;
    console.log(`\n=== ${file} ===`);
    try {
      // 1. analyze (cache)
      if (!fs.existsSync(cachePath(file))) {
        run(process.execPath, [path.join('scripts', 'analyze.js'), psf, cachePath(file)]);
      }
      const meta = metaOf(file);
      if (!meta.loop) { console.log('no loop -> skip'); continue; }

      // 2. render video
      const safe = file.replace(/\.psf$/i, '');
      const mp4 = path.join(OUT_DIR, safe + '.mp4');
      run(process.execPath, [path.join('scripts', 'render-video.js'), cachePath(file), '--out', mp4]);

      if (DRY) { console.log('dry-run: would upload', mp4); done = true; break; }

      // 3. YouTube
      const descFile = path.join(OUT_DIR, safe + '.desc.txt');
      fs.writeFileSync(descFile, description(meta, ep));
      let ytUrl = '';
      try {
        const up = spawnSync(process.execPath, [path.join('scripts', 'upload-youtube.js'), mp4, ytTitle(meta, ep), descFile], { cwd: ROOT, encoding: 'utf8' });
        if (up.status === 0) {
          const line = up.stdout.trim().split('\n').pop();
          ytUrl = JSON.parse(line.slice(line.indexOf('{'))).url;
        } else console.error('youtube upload failed:', up.stderr || up.stdout);
      } catch (e) { console.error('youtube upload failed:', e.message); }
      if (!ytUrl) { console.error('YouTube upload failed - aborting without advancing state'); process.exit(1); }

      // 4. X via Buffer (text + YouTube link, posted immediately)
      const xtext = xText(meta, ytUrl, ep);
      fs.writeFileSync(path.join(OUT_DIR, safe + '.x.txt'), xtext);
      let xOk = false;
      try {
        const xp = spawnSync(process.execPath, [path.join('scripts', 'post-buffer.js'), path.join(OUT_DIR, safe + '.x.txt')], { cwd: ROOT, encoding: 'utf8' });
        xOk = xp.status === 0;
        if (!xOk) console.error('buffer post failed:', (xp.stderr || xp.stdout || '').slice(-500));
      } catch (e) { console.error('buffer post failed:', e.message); }

      const entry = { date: new Date().toISOString().slice(0, 10), file, title: meta.title, yt: ytUrl, x: xOk };
      if (!xOk) entry.xtext = xtext;   // retried at the start of the next run
      state.history.push(entry);
      saveState(state);

      // 5. Short video (best-effort: failure must not affect the main post)
      try {
        const shortMp4 = path.join(OUT_DIR, safe + '-short.mp4');
        run(process.execPath, [path.join('scripts', 'make-short.js'), cachePath(file), mp4, shortMp4]);
        const shortDescFile = path.join(OUT_DIR, safe + '.short-desc.txt');
        fs.writeFileSync(shortDescFile, description(meta, ep) + '\n\n#Shorts');
        const sup = spawnSync(process.execPath, [path.join('scripts', 'upload-youtube.js'), shortMp4, `パート別に聴いてみた #${ep}｜${meta.title} - ${meta.game}（30秒ショート）`, shortDescFile], { cwd: ROOT, encoding: 'utf8' });
        if (sup.status === 0) {
          const line = sup.stdout.trim().split('\n').pop();
          entry.short = JSON.parse(line.slice(line.indexOf('{'))).url;
          saveState(state);
          console.log('short uploaded:', entry.short);
        } else console.error('short upload failed:', (sup.stderr || sup.stdout || '').slice(-300));
      } catch (e) { console.error('short failed:', e.message); }

      done = true;
      break;
    } catch (e) {
      console.error(`failed for ${file}:`, e.message);
      // try the next song
    }
  }
  if (!done) { console.error('no song could be processed'); process.exit(1); }
})();
