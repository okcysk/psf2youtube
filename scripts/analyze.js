// Analyze a PSF: detect the loop point, collect piano-roll data and group
// instruments exactly like the PSF Channel Player ("楽器ごと" mode).
//   node scripts/analyze.js <song.psf> [out.json]
'use strict';
const fs = require('fs');
const path = require('path');
const { load, readSong } = require('../lib/env');

(async () => {
  const psfPath = path.resolve(process.argv[2]);
  const outFile = process.argv[3] || path.join('cache', path.basename(psfPath, path.extname(psfPath)) + '.json');
  const env = load();
  const { PSFScanner, PSFRollData } = env;
  const { SPCRoll } = env;
  const { SAMPLE_RATE } = env.PSF;

  const image = await readSong(psfPath);
  const scanner = new PSFScanner(image);
  const rollData = new PSFRollData();
  rollData.manual = [];

  const t0 = Date.now();
  let result = null;
  while (!result) {
    result = scanner.step(SAMPLE_RATE); // 1 s of emulated audio per call
    const roll = scanner.takeRoll();
    if (roll.count) rollData.append(roll);
    process.stderr.write(`\rscanned ${(scanner.position / SAMPLE_RATE).toFixed(0)}s`);
  }
  process.stderr.write('\n');
  rollData.complete = true;
  rollData.version++;

  const units = SPCRoll.unitsOf(rollData, 'inst');
  const info = image.info;
  const loop = result.type === 'loop'
    ? { loopStart: result.loopStart, loopEnd: result.loopEnd, loopLen: result.loopEnd - result.loopStart }
    : null;

  // Playback plan (mirrors psf-app.js: repeatMode=game, cycleMode=seq, cyclePattern=solo,
  // group=inst i.e. 楽器ごと, quietOff on). First pass plays everything; at each loop
  // boundary the next instrument is soloed. We stop after every instrument had its solo pass.
  const MAX_INST_UNITS = 30;
  const nUnits = units.length;
  const nCycle = Math.min(MAX_INST_UNITS, nUnits);
  let renderEnd = null, durationSec = null;
  if (loop) {
    renderEnd = loop.loopEnd + nCycle * loop.loopLen; // end of the last solo pass
    durationSec = renderEnd / SAMPLE_RATE;
  }

  const out = {
    file: path.basename(psfPath),
    path: psfPath,
    title: info.title || path.basename(psfPath),
    game: info.game || '', artist: info.artist || '', year: info.year || '', psfby: info.psfby || '',
    lengthSec: info.lengthSec || 0, fadeSec: info.fadeSec || 0,
    scan: { type: result.type, scannedSec: (result.scanned || scanner.position) / SAMPLE_RATE, ms: Date.now() - t0 },
    loop: loop && { startSec: loop.loopStart / SAMPLE_RATE, endSec: loop.loopEnd / SAMPLE_RATE, lenSec: loop.loopLen / SAMPLE_RATE },
    units: units.map((u) => ({ key: u.key, members: u.members, label: u.label })),
    nUnits, nCycle, renderEnd, durationSec,
  };
  fs.mkdirSync(path.dirname(path.resolve(outFile)), { recursive: true });
  fs.writeFileSync(outFile, JSON.stringify(out, null, 2));
  console.log(JSON.stringify({ ...out, units: undefined }, null, 2));
  console.log('units:', units.map((u) => `${u.label}=[${u.members.map((s) => s.toString(16)).join(',')}]`).join(' '));
})().catch((e) => { console.error(e); process.exit(1); });
