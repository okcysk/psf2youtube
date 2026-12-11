// One-time helper: get a YouTube refresh token for the okcysk@gmail.com account.
//   YT_CLIENT_ID=... YT_CLIENT_SECRET=... node scripts/get-yt-token.js
// Opens the consent screen in your browser and prints the refresh token.
'use strict';
const http = require('http');

const CLIENT_ID = process.env.YT_CLIENT_ID;
const CLIENT_SECRET = process.env.YT_CLIENT_SECRET;
if (!CLIENT_ID || !CLIENT_SECRET) { console.error('set YT_CLIENT_ID and YT_CLIENT_SECRET'); process.exit(1); }

const REDIRECT = 'http://localhost:53682/';
const SCOPE = 'https://www.googleapis.com/auth/youtube.upload';
const url = 'https://accounts.google.com/o/oauth2/v2/auth?' + new URLSearchParams({
  access_type: 'offline',
  prompt: 'consent',
  scope: SCOPE,
  response_type: 'code',
  client_id: CLIENT_ID,
  redirect_uri: REDIRECT,
});

const server = http.createServer(async (req, res) => {
  const u = new URL(req.url, REDIRECT);
  const code = u.searchParams.get('code');
  const err = u.searchParams.get('error');
  res.end('<h1>Done - you can close this tab</h1>');
  server.close();
  if (err) { console.error('auth error:', err); process.exit(1); }
  if (!code) { console.error('no code in callback'); process.exit(1); }
  const r = await fetch('https://oauth2.googleapis.com/token', {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      code,
      client_id: CLIENT_ID,
      client_secret: CLIENT_SECRET,
      redirect_uri: REDIRECT,
      grant_type: 'authorization_code',
    }),
  });
  const tokens = await r.json();
  if (!r.ok) { console.error('token exchange failed:', JSON.stringify(tokens)); process.exit(1); }
  console.log('\nRefresh token (add as YT_REFRESH_TOKEN secret):\n');
  console.log(tokens.refresh_token || '(none returned - revoke access at myaccount.google.com/permissions and retry)');
  process.exit(tokens.refresh_token ? 0 : 1);
});
server.listen(53682, () => {
  console.log('Open this URL and authorize with okcysk@gmail.com:\n');
  console.log(url);
});
