// Post a text update to X via the Buffer API (GraphQL).
//   BUFFER_API_KEY=... [BUFFER_CHANNEL_ID=...] node scripts/post-buffer.js <textfile>
// Prints the created post as JSON on the last stdout line.
'use strict';
const fs = require('fs');

const API_KEY = process.env.BUFFER_API_KEY;
const CHANNEL_ID = process.env.BUFFER_CHANNEL_ID || '';
if (!API_KEY) { console.error('set BUFFER_API_KEY'); process.exit(1); }

const LIST_ONLY = process.argv.includes('--channels');
const DRAFT = process.argv.includes('--draft');   // save as draft instead of posting
const textFile = process.argv.find((a) => !a.startsWith('-') && a !== process.argv[1] && a !== process.argv[0]);
if (!LIST_ONLY && !textFile) { console.error('usage: node scripts/post-buffer.js <textfile> [--channels] [--draft]'); process.exit(1); }
let text = '';
if (textFile) {
  text = fs.readFileSync(textFile, 'utf8').trim();
  // X free accounts: 280 UTF-16 code units (Buffer counts the same way)
  if (text.length > 280) text = text.slice(0, 277) + '...';
}

const gql = async (query) => {
  const res = await fetch('https://api.buffer.com', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${API_KEY}` },
    body: JSON.stringify({ query }),
  });
  const json = await res.json();
  if (json.errors) throw new Error(json.errors.map((e) => e.message).join('; '));
  return json.data;
};
// GraphQL string literal: JSON.stringify output is a valid GraphQL string
// ("...", \n, \", \\ escapes are all legal in GraphQL).
const q = (s) => JSON.stringify(s);

(async () => {
  // resolve organization -> channel
  let orgId = process.env.BUFFER_ORG_ID || '';
  if (!orgId) {
    const d = await gql(`query { account { organizations { id name } } }`);
    const orgs = d.account.organizations;
    if (!orgs.length) throw new Error('no Buffer organizations found');
    orgId = orgs[0].id;
    console.error('org:', orgs.map((o) => `${o.name}(${o.id})`).join(', '));
  }

  const d2 = await gql(
    `query GetChannels { channels(input: { organizationId: ${q(orgId)} }) { id name service type } }`
  );
  const channels = d2.channels || [];
  let channel;
  if (CHANNEL_ID) {
    channel = channels.find((c) => c.id === CHANNEL_ID);
    if (!channel) throw new Error(`channel ${CHANNEL_ID} not found`);
  } else {
    channel = channels.find((c) => /twitter|x/i.test(c.service)) || channels[0];
  }
  if (!channel) throw new Error('no Buffer channel found');
  console.error('channel:', channel.name, channel.service, channel.id);
  if (LIST_ONLY) { console.log(JSON.stringify({ channels }, null, 2)); return; }

  const d3 = await gql(
    `mutation CreatePost { createPost(input: {
      text: ${q(text)},
      channelId: ${q(channel.id)},
      schedulingType: automatic,
      mode: shareNow,
      saveToDraft: ${DRAFT}
    }) {
      ... on PostActionSuccess { post { id text dueAt status } }
      ... on MutationError { message }
    } }`
  );
  const r = d3.createPost;
  if (r.message) throw new Error(r.message);
  console.log(JSON.stringify({ ok: true, id: r.post.id, dueAt: r.post.dueAt, status: r.post.status }));
})().catch((e) => { console.error('buffer post failed:', e.message); process.exit(1); });
