// Loads the spcWebPlayer browser scripts (psf.js / psf-scan.js / timbre.js / viz.js / roll.js)
// in Node by shimming the few browser globals they touch.
'use strict';
const path = require('path');
const fs = require('fs');

const PLAYER = process.env.SPCWEBPLAYER || path.resolve(__dirname, '..', '..', 'spcWebPlayer');

function load() {
  if (global.__psfEnvLoaded) return global.__psfEnv;
  global.window = globalThis;
  global.I18N = {
    lang: 'ja',
    t: (k, v) => String(k).replace(/\{(\w+)\}/g, (_, p) => (v && v[p] !== undefined ? v[p] : '{' + p + '}')),
    onChange: () => {},
  };
  global.SPCScan = require(path.join(PLAYER, 'js', 'psf', 'psf-scan.js'));
  global.Timbre = require(path.join(PLAYER, 'js', 'timbre.js'));
  require(path.join(PLAYER, 'js', 'viz.js')); // defines window.SPCViz -> globalThis.SPCViz
  require(path.join(PLAYER, 'js', 'roll.js')); // defines window.SPCRoll -> globalThis.SPCRoll
  const PSF = require(path.join(PLAYER, 'js', 'psf', 'psf.js'));
  global.__psfEnvLoaded = true;
  global.__psfEnv = { PLAYER, PSF, ...global.SPCScan, Timbre: global.Timbre, SPCRoll: global.SPCRoll };
  return global.__psfEnv;
}

// Read a .psf/.minipsf and resolve referenced files (e.g. .psflib) from the same folder,
// mirroring the page's "drop the whole folder" behaviour.
function readSong(psfPath) {
  const { buildImage } = load().PSF;
  const dir = path.dirname(psfPath);
  const lower = new Map();
  for (const f of fs.readdirSync(dir)) lower.set(f.toLowerCase(), path.join(dir, f));
  const getFile = async (name) => {
    const p = lower.get(String(name).toLowerCase());
    if (!p) return null;
    const b = fs.readFileSync(p);
    return b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength);
  };
  const buf = fs.readFileSync(psfPath);
  return buildImage(buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength), getFile);
}

module.exports = { load, readSong, PLAYER };
