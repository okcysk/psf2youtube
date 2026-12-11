// One-time helper: get a YouTube refresh token for the okcysk@gmail.com account.
//   YT_CLIENT_ID=... YT_CLIENT_SECRET=... node scripts/get-yt-token.js
// Opens the consent screen in your browser and prints the refresh token.
'use strict';
const http = require('http');
const { google } = require('googleapis');

const CLIENT_ID = process.env.YT_CLIENT_ID;
const CLIENT_SECRET = process.env.YT_CLIENT_SECRET;
if (!CLIENT_ID || !CLIENT_SECRET) { console.error('set YT_CLIENT_ID and YT_CLIENT_SECRET'); process.exit(1); }

const REDIRECT = 'http://localhost:53682/';
const oauth2 = new google.auth.OAuth2(CLIENT_ID, CLIENT_SECRET, REDIRECT);
const url = oauth2.generateAuthUrl({
  access_type: 'offline',
  prompt: 'consent',
  scope: ['https://www.googleapis.com/auth/youtube.upload'],
});

const server = http.createServer(async (req, res) => {
  const u = new URL(req.url, REDIRECT);
  const code = u.searchParams.get('code');
  const err = u.searchParams.get('error');
  res.end('<h1>Done - you can close this tab</h1>');
  server.close();
  if (err) { console.error('auth error:', err); process.exit(1); }
  const { tokens } = await oauth2.getToken(code);
  console.log('\nRefresh token (add as YT_REFRESH_TOKEN secret):\n');
  console.log(tokens.refresh_token);
  process.exit(0);
});
server.listen(53682, () => {
  console.log('Open this URL and authorize with okcysk@gmail.com:\n');
  console.log(url);
});
