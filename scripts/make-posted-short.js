// Make + upload a Short for an already-posted song. The main video is
// re-rendered locally (YouTube downloads are bot-blocked on CI runners).
//   node scripts/make-posted-short.js <file.psf>
// Env: YT_* (upload); needs Playwright chromium + ffmpeg like render-video.js.
'use strict';
const fs = require('fs');
const path = require('path');
const { spawnSync } = require('child_process');

const ROOT = path.resolve(__dirname, '..');
const PSF_DIR = path.join(ROOT, 'psf', 'Final Fantasy Tactics (EMU).zophar');
const STATE_FILE = path.join(ROOT, 'state.json');
const CACHE_DIR = path.join(ROOT, 'cache');
const OUT_DIR = path.join(ROOT, 'out');

const file = process.argv[2];
if (!file) { console.error('usage: make-posted-short.js <file.psf>'); process.exit(1); }

const state = JSON.parse(fs.readFileSync(STATE_FILE, 'utf8'));
const idx = state.history.findIndex((h) => h.file === file);
if (idx < 0) { console.error(`${file} not in state history`); process.exit(1); }
const entry = state.history[idx];
if (entry.short) { console.log('short already exists:', entry.short); return; }
if (!entry.yt) { console.error('no YouTube URL in state for', file); process.exit(1); }
const ep = String(idx + 1).padStart(3, '0');

const cacheFile = path.join(CACHE_DIR, file.replace(/\.psf$/i, '.json'));
if (!fs.existsSync(cacheFile)) {
  console.log('analyzing', file);
  const r = spawnSync(process.execPath, [path.join('scripts', 'analyze.js'), path.join(PSF_DIR, file), cacheFile], { cwd: ROOT, stdio: 'inherit', env: process.env });
  if (r.status !== 0) throw new Error('analyze failed');
}
const meta = JSON.parse(fs.readFileSync(cacheFile, 'utf8'));
if (!meta.loop) { console.error('no loop detected'); process.exit(1); }

// Re-render the main video locally (YouTube download is bot-blocked on CI).
fs.mkdirSync(OUT_DIR, { recursive: true });
const safe = file.replace(/\.psf$/i, '');
const src = path.join(OUT_DIR, safe + '-main.mp4');
console.log('rendering main video for', file);
let r = spawnSync(process.execPath, [path.join('scripts', 'render-video.js'), cacheFile, '--out', src], { cwd: ROOT, stdio: 'inherit', env: process.env });
if (r.status !== 0 || !fs.existsSync(src)) throw new Error('render failed');

// build the short
const shortMp4 = path.join(OUT_DIR, safe + '-short.mp4');
r = spawnSync(process.execPath, [path.join('scripts', 'make-short.js'), cacheFile, src, shortMp4], { cwd: ROOT, stdio: 'inherit' });
if (r.status !== 0) throw new Error('make-short failed');

// upload
const descFile = path.join(OUT_DIR, safe + '.short-desc.txt');
const PLAYER_URL_JA = 'apoplexy-yyyy.github.io/spcWebPlayer/?lang=ja';
const HASHTAGS = '#ゲーム音楽 #PSF #PlayStation #音源解析';
fs.writeFileSync(descFile, [
  `🎧 今日のゲーム音楽・パート別に聴いてみた #${ep}`,
  `🎧 Webプレイヤー: ${PLAYER_URL_JA}`,
  '',
  `今日は${meta.game}から${meta.title}！`,
  '',
  '普段はひとつの曲として聴いている音楽も、パートごとに聴くと新しい発見があります。',
  'あなたはどのパートが好きですか？',
  '',
  HASHTAGS,
  '',
  '#Shorts',
].join('\n'));
const title = `パート別に聴いてみた #${ep}｜${meta.title} - ${meta.game}（30秒ショート）`;
r = spawnSync(process.execPath, [path.join('scripts', 'upload-youtube.js'), shortMp4, title, descFile], { cwd: ROOT, encoding: 'utf8' });
if (r.status !== 0) { console.error('upload failed:', r.stderr || r.stdout); process.exit(1); }
const line = r.stdout.trim().split('\n').pop();
entry.short = JSON.parse(line.slice(line.indexOf('{'))).url;
fs.writeFileSync(STATE_FILE, JSON.stringify(state, null, 2));
console.log('short uploaded:', entry.short);
