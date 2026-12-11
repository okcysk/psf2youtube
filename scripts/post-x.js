// Post to X (Twitter) API v2. With a video file: chunked media upload (OAuth 1.0a).
//   node scripts/post-x.js <video.mp4|-> <textFile>   ("-" = text only)
// Env: X_API_KEY, X_API_SECRET, X_ACCESS_TOKEN, X_ACCESS_SECRET
'use strict';
const fs = require('fs');
const crypto = require('crypto');

const [, , file, textFile] = process.argv;
if (!file || !textFile) { console.error('usage: post-x.js <mp4|-> <textFile>'); process.exit(1); }
const text = fs.readFileSync(textFile, 'utf8').trim();
const hasVideo = file !== '-';

const API_KEY = process.env.X_API_KEY, API_SECRET = process.env.X_API_SECRET;
const TOKEN = process.env.X_ACCESS_TOKEN, TOKEN_SECRET = process.env.X_ACCESS_SECRET;
if (!API_KEY || !TOKEN) { console.error('missing X credentials'); process.exit(1); }

function oauthHeader(method, url, params = {}) {
  const o = {
    oauth_consumer_key: API_KEY,
    oauth_nonce: crypto.randomBytes(16).toString('hex'),
    oauth_signature_method: 'HMAC-SHA1',
    oauth_timestamp: Math.floor(Date.now() / 1000).toString(),
    oauth_token: TOKEN,
    oauth_version: '1.0',
  };
  const all = { ...o, ...params };
  const enc = (s) => encodeURIComponent(s).replace(/[!'()*]/g, (c) => '%' + c.charCodeAt(0).toString(16).toUpperCase());
  const base = [method, enc(url), enc(Object.keys(all).sort().map((k) => `${enc(k)}=${enc(all[k])}`).join('&'))].join('&');
  const key = `${enc(API_SECRET)}&${enc(TOKEN_SECRET)}`;
  o.oauth_signature = crypto.createHmac('sha1', key).update(base).digest('base64');
  return 'OAuth ' + Object.keys(o).sort().map((k) => `${enc(k)}="${enc(o[k])}"`).join(', ');
}

async function api(method, url, { params, body, headers = {} } = {}) {
  const u = new URL(url);
  for (const [k, v] of Object.entries(params || {})) u.searchParams.set(k, v);
  const auth = oauthHeader(method, u.toString(), params || {});
  const res = await fetch(u, {
    method,
    headers: { Authorization: auth, ...headers },
    body,
  });
  const text = await res.text();
  let json; try { json = JSON.parse(text); } catch { json = text; }
  if (!res.ok) throw new Error(`${method} ${u.pathname} -> ${res.status}: ${text.slice(0, 500)}`);
  return json;
}

// v1.1 chunked media upload
const VIDEO = 'https://upload.twitter.com/1.1/media/upload.json';
const data = hasVideo ? fs.readFileSync(file) : null;
const CHUNK = 4 * 1024 * 1024;

(async () => {
  let mediaId = null;
  if (hasVideo) {
  console.log(`uploading ${(data.length / 1024 / 1024).toFixed(1)}MB...`);
  const init = await api('POST', VIDEO, {
    params: { command: 'INIT', total_bytes: data.length, media_type: 'video/mp4', media_category: 'tweet_video' },
  });
  mediaId = init.media_id_string;
  console.log('media_id', mediaId);

  for (let off = 0; off < data.length; off += CHUNK) {
    const part = data.subarray(off, Math.min(off + CHUNK, data.length));
    const form = new FormData();
    form.append('command', 'APPEND');
    form.append('media_id', mediaId);
    form.append('segment_index', String(off / CHUNK));
    form.append('media', new Blob([part], { type: 'video/mp4' }), 'video.mp4');
    await api('POST', VIDEO, { body: form });
    process.stderr.write(`\r${Math.min(100, ((off + part.length) / data.length) * 100).toFixed(0)}%`);
  }
  console.log('\nfinalizing...');
  let fin = await api('POST', VIDEO, { params: { command: 'FINALIZE', media_id: mediaId } });
  // wait for video processing
  for (let i = 0; i < 120; i++) {
    const info = fin.processing_info;
    if (!info || info.state === 'succeeded') break;
    if (info.state === 'failed') throw new Error('media processing failed: ' + JSON.stringify(info));
    await new Promise((r) => setTimeout(r, Math.max(1000, (info.check_after_secs || 5) * 1000)));
    fin = await api('GET', VIDEO, { params: { command: 'STATUS', media_id: mediaId } });
  }
  console.log('media ready');
  }

  const tweet = await api('POST', 'https://api.twitter.com/2/tweets', {
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(mediaId ? { text, media: { media_ids: [mediaId] } } : { text }),
  });
  console.log(JSON.stringify(tweet));
})().catch((e) => { console.error(e.message || e); process.exit(1); });
