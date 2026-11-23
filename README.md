# MoeHtetTech Facebook Page Bot

AI auto-reply for the **"Moe Htet Tech"** Facebook Page (Page ID `61597095860422`):
it answers **Messenger inbox messages** and **comments on the Page's posts**,
with the same brain as the Telegram bot (`@MoeHtetTechBot`) — post search over
the site feed, topic answers, small talk, Redeem Code / VIP / Points help, and
Gemini AI auto-reply for anything else. Same Burmese tone, same polite
fallback (never "no matching post").

Zero-dependency Node.js (like the Telegram bot, so the same person can
maintain both). Nothing here is deployed yet — this is the scaffold.

## How it works

```
Facebook Page ──webhook──▶  Vercel (server.js)
   Messenger message            │
   Post comment                 ▼
                          lib/fb-brain.js  (replyForText)
                            ├─ post search / topicSearch (site feed)
                            ├─ smallTalk / helpAnswer
                            ├─ redeem code (Messenger only — see below)
                            └─ Gemini AI (gemini-3.5-flash)
                                │
                          Graph API send (v21.0)
                            ├─ POST /me/messages        (Messenger)
                            └─ POST /{comment-id}/comments
```

- `server.js` — HTTP server + Meta webhook (verify + receive) + Graph API sends.
- `lib/fb-brain.js` — the reply logic. Exported as `replyForText(text, ctx)`
  where `ctx.channel` is `'messenger'` or `'comment'`.
- `package.json` — no dependencies, Node >= 18.
- `vercel.json` — rewrite `/webhook` → `/`. The server accepts the webhook on
  **both** `/webhook` and `/`, so it works with or without the rewrite.

**Vercel lesson (from the Telegram bot):** Vercel serves ONLY `server.js` as a
legacy server — files under `api/` are never served as functions. That is why
everything lives in `server.js` + `lib/`. If Vercel ever complains about
`vercel.json`, delete it and redeploy: the Telegram bot deploys fine with no
`vercel.json` at all.

## Env vars

| Var | Required | What it is |
|---|---|---|
| `PAGE_ACCESS_TOKEN` | to send | Page access token from the Meta Developer App (see below). Without it the server runs in **DRY-RUN** mode and only logs what it would send. |
| `FB_VERIFY_TOKEN` | yes | Any secret string you choose; must match the Verify Token you type in the Meta app webhook settings. |
| `FB_PAGE_ID` | yes | `61597095860422` — used to ignore the Page's own comments/messages. |
| `GEMINI_API_KEY` | for AI | Free key from Google AI Studio. Without it the bot still answers post searches, small talk and help — but general questions get the polite fallback instead of an AI answer. **Create the key in a NEW AI Studio project** ("+ Create project") to get fresh quota; a key in the Default Gemini Project shares the old quota (learned the hard way on the Telegram bot). |
| `GEMINI_MODEL` | no | Default `gemini-3.5-flash`. |
| `FEED_URL` | no | Posts feed; defaults to the site's Google Apps Script URL. |
| `PORT` | no | Default `3000`. |

Never put real tokens/keys in the repo. `.env.example` lists the names only.

## Deploy to Vercel (Hobby, free)

1. Push this folder to a new GitHub repo (e.g. `moehtetdata/moehtet-facebook-bot`).
2. Vercel → Add New → Project → import the repo. Framework: **Other**.
3. Settings → Environment Variables → add the vars above (Production).
4. Deploy. Check `https://<project>.vercel.app/health` → `{"ok":true,...}`.
5. Note the deployed URL — it is the webhook URL (`https://<project>.vercel.app/webhook`).

## Meta Developer App setup (one-time, free)

1. Go to <https://developers.facebook.com/> → My Apps → Create App → type **Business** (or "Other" → Business) → name it e.g. `MoeHtetTech FB Bot`.
2. In the app dashboard add the **Messenger** product (and **Webhooks** — it comes with the Messenger product in newer dashboards).
3. **Get a Page access token:** Messenger → Messenger API Settings → "Access Tokens" → Add/Connect the **Moe Htet Tech** Page, grant `pages_messaging` (and `pages_read_engagement` for comments). Copy the token into Vercel as `PAGE_ACCESS_TOKEN`.
   - The token from this screen is short-lived (~1h) unless you extend it. For a long-lived token: in Graph API Explorer, exchange it for a long-lived user token, then request the Page token from it — or generate it via the app dashboard's "Generate Token" flow and save the long-lived one. If replies suddenly stop with an auth error, the token expired: regenerate it.
4. **Subscribe the webhook:** Messenger → Webhooks → "Add Callback URL": Callback URL `https://<project>.vercel.app/webhook`, Verify Token = your `FB_VERIFY_TOKEN` → Verify and Save. Then "Add Subscriptions": tick **`messages`** (Messenger inbox) and **`feed`** (post comments). (The `feed` subscription lives under the Webhooks product: subscribe the Page to the `feed` topic.)
5. **Test as Page admin:** message the Page from a personal account, and comment on one of its posts. The bot should reply. (In development mode, only people with a role on the app/Page can trigger it — the Page admin can test without review.)

## App review — read this before going public

- **Development mode (default):** the bot replies only to the Page admin / app testers. Good enough for testing.
- **Public use (anyone messaging/commenting):** Meta requires **App Review** for the `pages_messaging` permission (and `pages_read_engagement` for comment replies). Submit the app for review with a screencast showing the bot replying; approval usually takes a few days. Until approval, strangers' messages do NOT reach the webhook.
- Also add a **Privacy Policy URL** and **App Icon** in the app settings (App Review asks for them). The site's policy page works: `https://paingmoehtet.from-mm.dev/privacy.html`.

## Known limitations (Facebook vs Telegram)

- **Redeem codes do NOT persist on Facebook (yet).** The Telegram bot stores each user's unlocks in Vercel KV; this bot has no store, so a correct code unlocks **only that one reply** (the reply says so honestly). Later messages about the same VIP post will show 🔒 again unless the code is sent again.
- **Never send a redeem code as a public comment.** If a comment looks like a code, the bot does NOT unlock it — it replies asking the person to send the code in Messenger instead. A public unlock would show the VIP download link to everyone.
- **Codes are never shown** in any bot reply, on either channel. Locked VIP posts in lists show 🔒 only, never the link.
- Messenger messages cap at 2000 chars (replies are truncated to ~1950); comment replies cap at 8000.
- The bot ignores the Page's own comments/messages and echo events, and replies to attachment-only Messenger messages by asking for text.

## Local test (no tokens needed)

```sh
cd ~/workspace/facebook-bot
FB_VERIFY_TOKEN=test PORT=3102 node server.js
# in another shell:
curl 'http://localhost:3102/webhook?hub.mode=subscribe&hub.verify_token=test&hub.challenge=CHALLENGE123'
curl http://localhost:3102/health
# fake Messenger message:
curl -X POST http://localhost:3102/webhook -H 'Content-Type: application/json' \
  -d '{"object":"page","entry":[{"messaging":[{"sender":{"id":"123"},"message":{"mid":"m1","text":"မင်္ဂလာပါ"}}]}]}'
# fake comment:
curl -X POST http://localhost:3102/webhook -H 'Content-Type: application/json' \
  -d '{"object":"page","entry":[{"changes":[{"field":"feed","value":{"item":"comment","verb":"add","comment_id":"c1","post_id":"p1","message":"VPN ရှိလား","from":{"id":"999","name":"Tester"}}}]}]}'
```

With no `PAGE_ACCESS_TOKEN` the server logs `[DRY-RUN] ... would send ...` instead of calling the Graph API, and with no `GEMINI_API_KEY` general questions get the polite fallback (post search / small talk / help still work).
