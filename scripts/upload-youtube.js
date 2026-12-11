// Upload an MP4 to YouTube via the Data API v3 (OAuth2 refresh token, resumable upload).
//   node scripts/upload-youtube.js <video.mp4> <title> [descriptionFile]
// Env: YT_CLIENT_ID, YT_CLIENT_SECRET, YT_REFRESH_TOKEN
'use strict';
const fs = require('fs');

const [, , file, title, descFile] = process.argv;
if (!file || !title) { console.error('usage: upload-youtube.js <mp4> <title> [descFile]'); process.exit(1); }
const { YT_CLIENT_ID: cid, YT_CLIENT_SECRET: csec, YT_REFRESH_TOKEN: rt } = process.env;
if (!cid || !csec || !rt) { console.error('missing YT_* env'); process.exit(1); }

const description = descFile ? fs.readFileSync(descFile, 'utf8') : '';

async function accessToken() {
  const res = await fetch('https://oauth2.googleapis.com/token', {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ client_id: cid, client_secret: csec, refresh_token: rt, grant_type: 'refresh_token' }),
  });
  const j = await res.json();
  if (!res.ok) throw new Error('token refresh failed: ' + JSON.stringify(j));
  return j.access_token;
}

(async () => {
  const token = await accessToken();
  const size = fs.statSync(file).size;
  const meta = {
    snippet: { title, description },
    status: { privacyStatus: 'public', selfDeclaredMadeForKids: false },
  };

  // 1. initiate resumable session
  const init = await fetch('https://www.googleapis.com/upload/youtube/v3/videos?uploadType=resumable&part=snippet,status', {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${token}`,
      'Content-Type': 'application/json; charset=UTF-8',
      'X-Upload-Content-Type': 'video/mp4',
      'X-Upload-Content-Length': String(size),
    },
    body: JSON.stringify(meta),
  });
  if (!init.ok) throw new Error('resumable init failed: ' + (await init.text()).slice(0, 500));
  const location = init.headers.get('location');
  if (!location) throw new Error('no upload URL returned');
  console.log('uploading', (size / 1024 / 1024).toFixed(1) + 'MB...');

  // 2. PUT the file in chunks
  const CHUNK = 8 * 1024 * 1024;
  let off = 0;
  const fd = fs.openSync(file, 'r');
  while (off < size) {
    const n = Math.min(CHUNK, size - off);
    const buf = Buffer.allocUnsafe(n);
    fs.readSync(fd, buf, 0, n, off);
    const res = await fetch(location, {
      method: 'PUT',
      headers: {
        'Content-Type': 'video/mp4',
        'Content-Length': String(n),
        'Content-Range': `bytes ${off}-${off + n - 1}/${size}`,
      },
      body: buf,
    });
    if (res.status === 308) { off += n; process.stderr.write(`\r${((off / size) * 100).toFixed(0)}%`); continue; }
    if (!res.ok) throw new Error('upload failed: ' + res.status + ' ' + (await res.text()).slice(0, 500));
    const j = await res.json();
    console.log('\nuploaded:', JSON.stringify({ id: j.id, url: `https://youtu.be/${j.id}` }));
    return;
  }
  fs.closeSync(fd);
})().catch((e) => { console.error(e.message || e); process.exit(1); });
