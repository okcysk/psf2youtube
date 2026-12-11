// Rank PSF songs by YouTube view counts: for each track title, search
// YouTube and take the view count of the most relevant Final Fantasy
// Tactics result. Writes data/popularity.json and data/priority.txt.
//   node scripts/popularity.js [--limit N]
'use strict';
const fs = require('fs');
const path = require('path');

const ROOT = path.resolve(__dirname, '..');
const PSF_DIR = path.join(ROOT, 'psf', 'Final Fantasy Tactics (EMU).zophar');
const OUT_JSON = path.join(ROOT, 'data', 'popularity.json');
const OUT_TXT = path.join(ROOT, 'data', 'priority.txt');
const limit = (() => { const i = process.argv.indexOf('--limit'); return i > 0 ? parseInt(process.argv[i + 1]) : Infinity; })();

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function* walk(o) {
  if (Array.isArray(o)) { for (const v of o) yield* walk(v); return; }
  if (o && typeof o === 'object') {
    yield o;
    for (const v of Object.values(o)) yield* walk(v);
  }
}

function extractInitialData(html) {
  const i = html.indexOf('ytInitialData = {');
  if (i < 0) return null;
  let depth = 0, inStr = false, esc = false;
  for (let j = i + 'ytInitialData = '.length; j < html.length; j++) {
    const c = html[j];
    if (inStr) { if (esc) esc = false; else if (c === '\\') esc = true; else if (c === '"') inStr = false; continue; }
    if (c === '"') inStr = true;
    else if (c === '{') depth++;
    else if (c === '}') { depth--; if (depth === 0) return JSON.parse(html.slice(i + 'ytInitialData = '.length, j + 1)); }
  }
  return null;
}

function parseViews(s) {
  if (!s) return 0;
  const m = s.replace(/,/g, '').match(/([\d.]+)\s*([KMB]?)/i);
  if (!m) return 0;
  const mult = { '': 1, K: 1e3, M: 1e6, B: 1e9 }[m[2].toUpperCase()];
  return Math.round(parseFloat(m[1]) * mult);
}

async function searchViews(query, attempt = 0) {
  try {
    const url = 'https://www.youtube.com/results?search_query=' + encodeURIComponent(query) + '&hl=en&gl=US';
    const res = await fetch(url, { headers: { 'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0 Safari/537.36', 'Accept-Language': 'en-US,en;q=0.9' } });
    const html = await res.text();
    const data = extractInitialData(html);
    if (!data) throw new Error('no ytInitialData');
    const vids = [];
    for (const node of walk(data)) {
      const vr = node.videoRenderer;
      if (vr && vr.videoId) {
        const title = (vr.title?.runs || []).map((r) => r.text).join('') || '';
        const views = vr.viewCountText?.simpleText || vr.shortViewCountText?.simpleText || '';
        vids.push({ videoId: vr.videoId, title, views, viewCount: parseViews(views) });
      }
    }
    return vids;
  } catch (e) {
    if (attempt >= 4) throw e;
    await sleep(3000 * (attempt + 1));
    return searchViews(query, attempt + 1);
  }
}

// must reference Final Fantasy Tactics specifically (not other FF titles)
const RELEVANT = /tactics|sakimoto|ivalice|\bfft\b/i;
const norm = (s) => s.toLowerCase().replace(/[^a-z0-9一-鿿]+/g, '');

// A result only counts if its title actually names the song (not just the game),
// so e.g. "Enemy Attack" can't inherit Trisection's view count.
function titleMatches(songTitle, resultTitle) {
  const s = norm(songTitle), r = norm(resultTitle);
  if (!s || s.length < 3) return false;
  return r.includes(s) || s.includes(r) && r.length >= 8;
}

(async () => {
  const files = fs.readdirSync(PSF_DIR).filter((f) => /\.psf$/i.test(f))
    .sort((a, b) => parseInt(a) - parseInt(b) || a.localeCompare(b, undefined, { numeric: true }));
  // resume: keep previous successful lookups
  const prev = new Map();
  try {
    for (const r of JSON.parse(fs.readFileSync(OUT_JSON, 'utf8'))) if (r.pick && RELEVANT.test(r.pick.title)) prev.set(r.file, r);
  } catch {}
  const results = [];
  for (const [idx, file] of files.entries()) {
    if (prev.has(file)) { results.push(prev.get(file)); console.log(`skip ${file} (cached)`); continue; }
    if (idx >= limit) break;
    const matchTitle = file.replace(/\.psf$/i, '').replace(/^\d+\s+/, '');
    const title = matchTitle.replace(/\s*\(.*?\)\s*/g, ' ').trim();
    const query = `"${title}" Final Fantasy Tactics`;
    try {
      const vids = await searchViews(query);
      const pool = vids.filter((v) => RELEVANT.test(v.title) && titleMatches(title, v.title));
      const pick = pool.sort((a, b) => b.viewCount - a.viewCount)[0] || null;
      results.push({ file, title: matchTitle, query, pick: pick || null });
      console.log(`${String(idx + 1).padStart(3)}/${files.length} ${matchTitle}: ${pick ? `${pick.viewCount.toLocaleString()} views - ${pick.title.slice(0, 60)}` : 'NO RESULT'}`);
    } catch (e) {
      results.push({ file, title: matchTitle, query, pick: null, error: e.message });
      console.log(`${String(idx + 1).padStart(3)}/${files.length} ${matchTitle}: ERROR ${e.message}`);
    }
    await sleep(1500);
  }
  fs.mkdirSync(path.dirname(OUT_JSON), { recursive: true });
  fs.writeFileSync(OUT_JSON, JSON.stringify(results, null, 2));
  // all songs are kept: matched ones by views desc, unmatched last by track number
  const rank = (r) => (r.pick ? r.pick.viewCount : -1);
  const ranked = results.slice().sort((a, b) => rank(b) - rank(a) || parseInt(a.file) - parseInt(b.file));
  fs.writeFileSync(OUT_TXT, ranked.map((r) => r.title).join('\n') + '\n');
  console.log(`\nwrote ${OUT_JSON} and ${OUT_TXT} (${ranked.length} ranked)`);
})();
