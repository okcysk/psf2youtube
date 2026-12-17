// Build a ~30s vertical "Short" from the main video: 5s from the start of
// each of the first N instrument solos. The video starts at song position 0;
// loop iteration 1 (all instruments) spans [loopStart, loopStart+len], and
// solo k begins at loopStart + k*len.
//   node scripts/make-short.js <analysis.json> <main.mp4> <out-short.mp4> [--clips 6] [--clipsec 5]
'use strict';
const fs = require('fs');
const path = require('path');
const { spawnSync } = require('child_process');
const ffmpegPath = process.env.FFMPEG_PATH || require('ffmpeg-static');

const arg = (name, dflt) => {
  const i = process.argv.indexOf('--' + name);
  return i >= 0 ? process.argv[i + 1] : dflt;
};

const metaFile = path.resolve(process.argv[2]);
const inFile = path.resolve(process.argv[3]);
const outFile = path.resolve(process.argv[4]);
const N_CLIPS = parseInt(arg('clips', '6'), 10);
const CLIP_SEC = parseFloat(arg('clipsec', '5'));
const OFFSET = 0.5; // skip the loop-boundary transient
const MAX_SEC = 840; // must match render-video.js default cap

const meta = JSON.parse(fs.readFileSync(metaFile, 'utf8'));
if (!meta.loop) { console.error('no loop in analysis'); process.exit(1); }
const lenSec = meta.loop.lenSec;
const startSec = meta.loop.startSec || 0;
const nSolo = Math.min(meta.nCycle || meta.nUnits || 0, meta.nUnits || 0);
const videoDur = Math.min(meta.durationSec || Infinity, MAX_SEC + 5);

const workDir = path.join('out', 'work', path.basename(metaFile, '.json').replace(/[\\/:*?"<>|]/g, '_') + '-short');
fs.mkdirSync(workDir, { recursive: true });

const clips = [];
for (let k = 1; k <= Math.min(N_CLIPS, nSolo); k++) {
  const start = startSec + k * lenSec + OFFSET;
  if (start + CLIP_SEC > videoDur - 0.5) { console.log(`skip 楽器${k}: beyond video end`); continue; }
  const c = path.join(workDir, `clip${k}.mp4`);
  const r = spawnSync(ffmpegPath, [
    '-y', '-ss', String(start), '-t', String(CLIP_SEC), '-i', inFile,
    '-c:v', 'libx264', '-crf', '20', '-preset', 'fast',
    '-c:a', 'aac', '-b:a', '192k', c,
  ], { stdio: 'inherit' });
  if (r.status !== 0 || !fs.existsSync(c) || fs.statSync(c).size < 10000) {
    console.log(`skip 楽器${k}: clip failed or empty`);
    continue;
  }
  clips.push(path.resolve(c));
}
if (!clips.length) { console.error('no clips fit in video'); process.exit(1); }
console.log(`${clips.length} clips x ${CLIP_SEC}s`);

// concat clips (same codec settings -> stream copy); absolute paths for the list
const listFile = path.join(workDir, 'clips.txt');
fs.writeFileSync(listFile, clips.map((c) => `file '${c.replace(/\\/g, '/')}'`).join('\n'));
const landFile = path.join(workDir, 'landscape.mp4');
let r = spawnSync(ffmpegPath, ['-y', '-f', 'concat', '-safe', '0', '-i', listFile, '-c', 'copy', landFile], { stdio: 'inherit' });
if (r.status !== 0) throw new Error('concat failed');

// verticalize 9:16: keep only the left half of the frame (right side has no
// useful info), scale it up over a blurred background
fs.mkdirSync(path.dirname(outFile), { recursive: true });
r = spawnSync(ffmpegPath, [
  '-y', '-i', landFile,
  '-filter_complex',
  '[0:v]split=2[bgsrc][fgsrc];' +
  '[bgsrc]scale=1080:1920:force_original_aspect_ratio=increase,crop=1080:1920,boxblur=20:2,format=yuv420p[bgb];' +
  '[fgsrc]crop=iw/2:ih:0:0,scale=1080:-2:flags=lanczos,format=yuv420p[fgs];' +
  '[bgb][fgs]overlay=(W-w)/2:(H-h)/2[v]',
  '-map', '[v]', '-map', '0:a',
  '-c:v', 'libx264', '-crf', '20', '-preset', 'medium',
  '-c:a', 'copy', '-movflags', '+faststart',
  outFile,
], { stdio: 'inherit' });
if (r.status !== 0) throw new Error('verticalize failed');
console.log('wrote', outFile);
