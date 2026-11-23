// MoeHtetTech — Facebook Page Bot standalone server (Node.js, zero dependencies)
// Auto-replies to the "Moe Htet Tech" Facebook Page: Messenger inbox messages
// AND comments on the Page's posts, using the same brain as the Telegram bot
// (post search + Gemini AI + VIP redeem codes). See lib/fb-brain.js.
//
// Env vars:
//   PAGE_ACCESS_TOKEN - Page access token from the Meta Developer App
//                       (required to send; without it the server runs in
//                       DRY-RUN mode and only logs what it would send)
//   FB_VERIFY_TOKEN   - webhook verify token you chose in the Meta app
//   FB_PAGE_ID        - Page id (61597095860422) — used to ignore the
//                       Page's own comments/messages
//   GEMINI_API_KEY    - free key from Google AI Studio (enables AI replies)
//   GEMINI_MODEL      - default: gemini-3.5-flash
//   FEED_URL          - posts feed (defaults to the site's Apps Script URL)
//   PORT              - default: 3000
//
// NOTE (Vercel lesson from the Telegram bot): Vercel serves ONLY server.js
// as a legacy server, so api/ files are never served — everything lives in
// server.js + lib/. The vercel.json rewrite maps /webhook to / as well, and
// the router below accepts the webhook on BOTH /webhook and / so it works
// with or without that rewrite.

const http = require('http');
const { createFbBrain, BOT_NAME } = require('./lib/fb-brain');

const PORT = process.env.PORT || 3000;
const PAGE_TOKEN = process.env.PAGE_ACCESS_TOKEN || '';
const VERIFY_TOKEN = process.env.FB_VERIFY_TOKEN || '';
const PAGE_ID = process.env.FB_PAGE_ID || '';
const GRAPH = 'https://graph.facebook.com/v21.0';

const brain = createFbBrain({
  geminiKey: process.env.GEMINI_API_KEY,
  geminiModel: process.env.GEMINI_MODEL,
  feedUrl: process.env.FEED_URL,
});

const isDryRun = !PAGE_TOKEN;

// ---------- Graph API sends ----------
async function sendMessenger(recipientId, text) {
  const safe = text.length > 2000 ? text.slice(0, 1999) + '…' : text;
  if (isDryRun) {
    console.log('[DRY-RUN] Messenger →', recipientId, JSON.stringify(safe));
    return { dryRun: true };
  }
  try {
    const res = await fetch(`${GRAPH}/me/messages?access_token=${encodeURIComponent(PAGE_TOKEN)}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        recipient: { id: recipientId },
        messaging_type: 'RESPONSE',
        message: { text: safe },
      }),
    });
    const data = await res.json();
    console.log('[fb] Messenger send ok:', !!data.message_id, data.error ? JSON.stringify(data.error) : '');
    return data;
  } catch (e) {
    console.error('[fb] Messenger send error:', e.message);
    return { error: e.message };
  }
}

async function sendCommentReply(commentId, text) {
  const safe = text.length > 8000 ? text.slice(0, 7999) + '…' : text;
  if (isDryRun) {
    console.log('[DRY-RUN] Comment reply →', commentId, JSON.stringify(safe));
    return { dryRun: true };
  }
  try {
    const res = await fetch(`${GRAPH}/${encodeURIComponent(commentId)}/comments?access_token=${encodeURIComponent(PAGE_TOKEN)}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ message: safe }),
    });
    const data = await res.json();
    console.log('[fb] comment send ok:', !!data.id, data.error ? JSON.stringify(data.error) : '');
    return data;
  } catch (e) {
    console.error('[fb] comment send error:', e.message);
    return { error: e.message };
  }
}

// ---------- Webhook event handling ----------
async function handleMessagingEvent(ev) {
  const senderId = ev?.sender?.id;
  const msg = ev?.message;
  if (!senderId || !msg) return; // delivery/read receipts etc. have no message
  if (msg.is_echo) return; // messages the Page itself sent
  if (PAGE_ID && String(senderId) === String(PAGE_ID)) return;
  const text = (msg.text || '').trim();
  if (!text) {
    // Photo/sticker/attachment only — ask for text instead of staying silent.
    console.log('[fb] Messenger attachment-only from', senderId);
    await sendMessenger(senderId,
      'ပုံ/စတစ်ကာ ကို ဖတ်မရဘူး 🙏 စာနဲ့ မေးပေးပါ — VPN / App / File / Video ရှာပေးမယ် 😊');
    return;
  }
  console.log('[fb] Messenger from', senderId, JSON.stringify(text));
  const reply = await brain.replyForText(text, { channel: 'messenger', senderId });
  if (reply) await sendMessenger(senderId, reply);
}

async function handleFeedChange(change) {
  if (change?.field !== 'feed') return;
  const v = change.value || {};
  if (v.item !== 'comment' || v.verb !== 'add') return; // only new comments
  if (!v.comment_id || !v.message) return;
  const fromId = v.from?.id;
  if (PAGE_ID && fromId && String(fromId) === String(PAGE_ID)) {
    console.log('[fb] ignoring own comment', v.comment_id);
    return;
  }
  console.log('[fb] comment', v.comment_id, 'on', v.post_id, 'from', fromId, JSON.stringify(v.message));
  const reply = await brain.replyForText(v.message, { channel: 'comment', senderId: fromId });
  if (reply) await sendCommentReply(v.comment_id, reply);
}

async function handleWebhookBody(body) {
  if (!body || body.object !== 'page') {
    console.log('[fb] ignored webhook object:', body?.object);
    return;
  }
  for (const entry of body.entry || []) {
    for (const ev of entry.messaging || []) {
      try { await handleMessagingEvent(ev); } catch (e) { console.error('[fb] messaging error:', e.message); }
    }
    for (const change of entry.changes || []) {
      try { await handleFeedChange(change); } catch (e) { console.error('[fb] feed change error:', e.message); }
    }
  }
}

// ---------- HTTP server ----------
const server = http.createServer((req, res) => {
  const url = new URL(req.url, 'http://x');
  const path = url.pathname;

  // GET / — status page (also answers webhook verification when the
  // vercel.json rewrite maps /webhook to /, see note at the top).
  if (req.method === 'GET' && (path === '/' || path === '/webhook')) {
    const mode = url.searchParams.get('hub.mode');
    const token = url.searchParams.get('hub.verify_token');
    const challenge = url.searchParams.get('hub.challenge');
    if (mode === 'subscribe' && challenge) {
      if (VERIFY_TOKEN && token === VERIFY_TOKEN) {
        console.log('[fb] webhook verified');
        res.writeHead(200, { 'Content-Type': 'text/plain' });
        return res.end(challenge);
      }
      console.warn('[fb] webhook verify failed (bad token)');
      res.writeHead(403, { 'Content-Type': 'text/plain' });
      return res.end('Forbidden');
    }
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
    return res.end(
      `<!doctype html><html><head><meta charset="utf-8"><title>${BOT_NAME}</title></head>` +
      `<body style="font-family:sans-serif;max-width:560px;margin:40px auto;padding:0 16px">` +
      `<h1>🤖 ${BOT_NAME}</h1>` +
      `<p>MoeHtetTech Facebook Page auto-reply bot — Messenger + post comments.</p>` +
      `<p>Status: <b>running</b> (dryRun=${isDryRun}, ai=${brain.hasAi})</p>` +
      `<p>Webhook: <code>/webhook</code> &nbsp; Health: <code>/health</code></p>` +
      `<p>🌐 <a href="https://paingmoehtet.from-mm.dev/">paingmoehtet.from-mm.dev</a> · ` +
      `<a href="https://moehtet.cv/">moehtet.cv</a></p>` +
      `</body></html>`);
  }

  if (req.method === 'GET' && path === '/health') {
    res.writeHead(200, { 'Content-Type': 'application/json' });
    return res.end(JSON.stringify({ ok: true, bot: BOT_NAME, dryRun: isDryRun, ai: brain.hasAi }));
  }

  // POST /webhook (and POST / when the vercel.json rewrite maps it) — the
  // Meta webhook. Handle the events BEFORE replying 200: on serverless
  // hosts the function can freeze the moment the response ends, so
  // replying first would mean the reply never gets sent.
  if (req.method === 'POST' && (path === '/webhook' || path === '/')) {
    const chunks = [];
    req.on('data', (c) => chunks.push(c));
    req.on('end', async () => {
      let body;
      try { body = JSON.parse(Buffer.concat(chunks).toString('utf8')); } catch {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        return res.end(JSON.stringify({ ok: true }));
      }
      try { await handleWebhookBody(body); } catch (e) { console.error('[fb] handler error:', e); }
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ ok: true }));
    });
    return;
  }

  res.writeHead(404, { 'Content-Type': 'application/json' });
  res.end(JSON.stringify({ ok: false, error: 'not found' }));
});

server.listen(PORT, () => {
  console.log(`${BOT_NAME} Facebook bot listening on :${PORT} (dryRun=${isDryRun}, ai=${brain.hasAi})`);
});
