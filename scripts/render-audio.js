// Render the exact audio the PSF Channel Player produces with:
//   repeatMode=game, cycleMode=seq, cyclePattern=solo, group=inst (楽器ごと), OFFを小さく鳴らす
// First loop pass: everything ON. At each loop boundary the next instrument is soloed
// (others at 20%). Stops after every instrument had its solo pass.
//   node scripts/render-audio.js <analysis.json> <out.wav>
'use strict';
const fs = require('fs');
const path = require('path');
const { load, readSong } = require('../lib/env');

const QUIET_GAIN = 0.2;
const MAX_INST_UNITS = 30;

function wavHeader(dataBytes, sampleRate) {
  const b = Buffer.alloc(44);
  b.write('RIFF', 0); b.writeUInt32LE(36 + dataBytes, 4); b.write('WAVE', 8); b.write('fmt ', 12);
  b.writeUInt32LE(16, 16); b.writeUInt16LE(1, 20); b.writeUInt16LE(2, 22);
  b.writeUInt32LE(sampleRate, 24); b.writeUInt32LE(sampleRate * 4, 28);
  b.writeUInt16LE(4, 32); b.writeUInt16LE(16, 34);
  b.write('data', 36); b.writeUInt32LE(dataBytes, 40);
  return b;
}

(async () => {
  const metaFile = path.resolve(process.argv[2]);
  const outFile = path.resolve(process.argv[3] || 'out/song.wav');
  const meta = JSON.parse(fs.readFileSync(metaFile, 'utf8'));
  if (!meta.loop) throw new Error('no loop detected; cannot render game-loop version');

  const env = load();
  const { SAMPLE_RATE } = env.PSF;
  const image = await readSong(meta.path);
  const emu = new env.PSF.PSFEmu(image);
  emu.setGains(new Array(24).fill(1));
  emu.setMuteMask(0);

  const units = meta.units;
  const nCycle = Math.min(MAX_INST_UNITS, units.length);
  const allSrcs = units.flatMap((u) => u.members);
  const extraSrcs = units.slice(nCycle).flatMap((u) => u.members); // beyond 30: always ON

  // src -> gain for a given solo index (-1 = first pass, all ON)
  function gainsFor(soloIdx) {
    const m = new Map();
    units.forEach((u, i) => {
      const on = soloIdx < 0 || i === soloIdx || i >= nCycle;
      for (const s of u.members) m.set(s, on ? 1 : QUIET_GAIN);
    });
    for (const s of extraSrcs) m.set(s, 1);
    return m;
    // srcs not listed keep the channel gain (1), matching inst.gains() behaviour
  }

  const loopEnd = Math.round(meta.loop.endSec * SAMPLE_RATE);
  const loopLen = Math.round(meta.loop.lenSec * SAMPLE_RATE);
  const renderEnd = meta.renderEnd || loopEnd + nCycle * loopLen;

  fs.mkdirSync(path.dirname(outFile), { recursive: true });
  const fd = fs.openSync(outFile, 'w');
  // data size known up-front -> write header now
  fs.writeSync(fd, wavHeader(renderEnd * 4, SAMPLE_RATE), 0, 44, 0);

  const L = new Float32Array(SAMPLE_RATE), R = new Float32Array(SAMPLE_RATE);
  const t0 = Date.now();
  let pos = 0, soloIdx = -1, nextB = loopEnd;
  emu.setInstGains(gainsFor(-1));
  while (pos < renderEnd) {
    // switch pattern exactly at the loop boundary, like onAudio's checkBoundary
    if (pos >= nextB) {
      soloIdx = (soloIdx + 1) % nCycle;
      emu.setInstGains(gainsFor(soloIdx));
      nextB = loopEnd + (soloIdx + 1) * loopLen;
      process.stderr.write(`boundary @${(pos / SAMPLE_RATE).toFixed(1)}s -> solo ${soloIdx + 1}/${nCycle}\n`);
    }
    const segEnd = Math.min(renderEnd, nextB, pos + SAMPLE_RATE);
    const n = segEnd - pos;
    emu.renderFloat(L, R, n);
    // float -> int16 interleaved
    const buf = Buffer.allocUnsafe(n * 4);
    for (let i = 0; i < n; i++) {
      buf.writeInt16LE(Math.max(-32768, Math.min(32767, Math.round(L[i] * 32767))), i * 4);
      buf.writeInt16LE(Math.max(-32768, Math.min(32767, Math.round(R[i] * 32767))), i * 4 + 2);
    }
    fs.writeSync(fd, buf, 0, buf.length, 44 + pos * 4);
    pos = segEnd;
    if (pos % (SAMPLE_RATE * 60) === 0) {
      const el = (Date.now() - t0) / 1000;
      process.stderr.write(`\r${(pos / SAMPLE_RATE / 60).toFixed(1)}min audio (${(pos / SAMPLE_RATE / el).toFixed(1)}x realtime)`);
    }
  }
  fs.closeSync(fd);
  console.log(`\nwrote ${outFile} (${(renderEnd / SAMPLE_RATE).toFixed(1)}s)`);
})().catch((e) => { console.error(e); process.exit(1); });
