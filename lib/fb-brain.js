// Shared brain for the MoeHtetTech Facebook Page bot ("Moe Htet Tech").
// Adapted from the Telegram bot (~/workspace/telegram-bot/lib/bot.js):
// same post search, topicSearch, smallTalk, helpAnswer, Gemini AI reply,
// polite fallback and VIP redeem-code rules — but no Telegram parts
// (no reply keyboards, no /commands, no KV subscriber store, no broadcasts).
//
// Facebook differences:
//  - Two channels: Messenger inbox messages and comments on Page posts.
//    replyForText(text, ctx) handles both; ctx.channel is 'messenger' or
//    'comment'.
//  - NO per-user unlock store yet, so a redeem code unlocks only THAT one
//    reply. The reply says so honestly; do not claim persistence.
//  - SAFETY: a redeem code sent as a public comment must NEVER unlock in
//    public — the code and the VIP download link would be visible to
//    everyone. Comment-channel codes get a "send it in Messenger" reply.
//  - Codes are NEVER shown in any reply, on either channel.
//  - Messenger caps messages at 2000 chars, so replies are truncated.

const BOT_NAME = 'MoeHtetTechFB';
const DEFAULT_FEED_URL =
  'https://script.google.com/macros/s/AKfycbyeXvBLYcbe038_QFTxiwulGH-oVbgsXI5_9VZ025MjfMaVGlRa_2QUX-0T6LTQeaxG8w/exec';
const DEFAULT_SITE_URL = 'https://paingmoehtet.from-mm.dev/';
const MIRROR_SITE_URL = 'https://moehtet.cv/';
const MAX_MESSENGER = 1950; // Messenger limit is 2000 chars
const MAX_COMMENT = 7900; // comments allow 8000 chars

function createFbBrain(opts = {}) {
  const geminiKey = opts.geminiKey || '';
  const geminiModel = opts.geminiModel || 'gemini-3.5-flash';
  const feedUrl = opts.feedUrl || DEFAULT_FEED_URL;
  const siteUrl = opts.siteUrl || DEFAULT_SITE_URL;
  function siteText() { return `${siteUrl}\n${MIRROR_SITE_URL}`; }

  // ---------- Posts feed (cached 5 min, per process) ----------
  let feedCache = { at: 0, posts: [] };
  async function getPosts() {
    if (Date.now() - feedCache.at < 5 * 60 * 1000 && feedCache.posts.length) {
      return feedCache.posts;
    }
    try {
      const res = await fetch(feedUrl, { redirect: 'follow' });
      const data = await res.json();
      const posts = Array.isArray(data.posts) ? data.posts : [];
      feedCache = { at: Date.now(), posts };
      return posts;
    } catch (e) {
      console.error('[feed] error:', e.message);
      return [];
    }
  }

  // ---------- Post helpers (same rules as the website / Telegram bot) ----------
  function isVip(p) { return /\[VIP(?::[^\]]+)?\]/i.test(p.title || ''); }
  // Strip "[VIP]" and "[VIP:CODE]" — the code must NEVER be shown in a reply.
  function cleanTitle(p) {
    return (p.title || '').replace(/\[VIP(?::[^\]]+)?\]\s*/i, '').trim();
  }
  function codeOf(p) {
    const m = /\[VIP:([^\]]+)\]/i.exec(p.title || '');
    return m ? m[1].trim() : null;
  }
  function postKey(p) { return String(p.row ?? p.id ?? p.title); }
  function firstAppLink(p) {
    const body = p.body || '';
    const urls = body.match(/https?:\/\/[^\s"'<>]+/g) || [];
    for (const u of urls) {
      if (!/\.(png|jpe?g|gif|webp|svg)(\?|$)/i.test(u) &&
          !/drive\.google\.com|docs\.google\.com|lh3\.googleusercontent/i.test(u)) return u;
    }
    return null;
  }
  function postLink(p) {
    const l = p.link || '';
    const isImage = /\.(png|jpe?g|gif|webp|svg)(\?|$)/i.test(l) ||
      /drive\.google\.com|docs\.google\.com|lh3\.googleusercontent/i.test(l);
    return isImage ? (firstAppLink(p) || siteUrl) : (l || siteUrl);
  }
  const TYPE_LABEL = { 'App Link': '📱 App', 'File': '📁 File', 'Video': '🎬 Video', 'ပုံ': '🖼️ ပုံ' };
  function typeLabel(p) { return TYPE_LABEL[p.type] || '📌 Post'; }

  function formatPost(p, i) {
    if (isVip(p)) {
      // Locked VIP: NEVER show the download link — otherwise VIP is pointless.
      return `${i + 1}. ${typeLabel(p)} ${cleanTitle(p)} 🔒 VIP\n   🔑 Redeem Code ပို့ပြီး ဖွင့်ပါ`;
    }
    return `${i + 1}. ${typeLabel(p)} ${cleanTitle(p)}\n   🔗 ${postLink(p)}`;
  }
  function formatList(posts, header) {
    const shown = posts.slice(0, 5);
    let out = `${header}\n\n${shown.map((p, i) => formatPost(p, i)).join('\n\n')}`;
    if (posts.length > 5) out += `\n\n...နောက်ထပ် ${posts.length - 5} ခု Site မှာ ကြည့်ပါ 👇\n${siteText()}`;
    else out += `\n\n🌐 Site:\n${siteText()}`;
    return out;
  }
  function searchPosts(posts, q) {
    const needle = q.toLowerCase();
    return posts.filter(p =>
      (p.title || '').toLowerCase().includes(needle) ||
      (p.body || '').toLowerCase().includes(needle));
  }
  // Topic fallback: if the whole message matches nothing, but it mentions a
  // topic, show that topic's posts instead of a "no post found" reply.
  const TOPICS = ['vpn', 'app', 'file', 'video', 'ပုံ', 'data', 'ဒေတာ', 'mytel', 'atom', 'capcut', 'facebook', 'youtube', 'luma', 'tiktok', 'instagram', 'good', 'usque', '8vpn'];
  function topicSearch(posts, q) {
    const low = q.toLowerCase();
    const seen = new Set(); const out = [];
    for (const w of TOPICS) {
      if (!low.includes(w)) continue;
      for (const p of searchPosts(posts, w)) {
        const k = postKey(p);
        if (!seen.has(k)) { seen.add(k); out.push(p); }
      }
    }
    return out;
  }

  // ---------- Help answers: Redeem Code / VIP / Points ----------
  // Questions about these get a direct answer, no AI needed.
  function helpAnswer(t) {
    const low = t.toLowerCase();
    const isQ = t.includes(' ') || t.includes('?') || /ဘယ်|ဘာလဲ|ဘယ်လို|မေးချင်/.test(t);
    if (!isQ) return null;
    if (low.includes('redeem')) {
      // "redeem CODE" with a code-like token is a redeem attempt, not a
      // question — let it fall through to the redeem handler below.
      const rm = /^\/?redeem\s+(\S+)/i.exec(t);
      if (rm && looksLikeCode(rm[1])) return null;
      return '🔑 Redeem Code ဆိုတာ VIP Post ဖွင့်တဲ့ ကုဒ် ပါ။\n\nသုံးနည်း:\n1️⃣ Code ကို Page ရဲ့ Messenger (inbox) မှာ ပို့လိုက်\n2️⃣ မှန်ရင် အဲဒီ VIP Post တန်းပွင့်သွားပြီး Download Link ရမယ် 🎉\n\nCode မှားရင် "Code မှားနေတယ်" လို့ ပြန်ပြောမယ်။ Code ကို VIP Post ပိုင်ရှင်ဆီက ရယူပါ။\n\n⚠️ Code ကို comment မှာ မချပါနဲ့ — လူတိုင်း မြင်သွားမယ်။';
    }
    // "VIP post တွေ ပြပါ" is a list request, not a how-to question —
    // let it fall through to search/AI instead.
    if (low.includes('vip') && !/ပြ|စာရင်း|list/.test(low)) {
      return '👑 VIP Post ဖွင့်နည်း ၃ ခု:\n\n1️⃣ Site မှာ Point 100 ပြည့်ရင် 🔓 Unlock နှိပ်ပါ\n2️⃣ Redeem Code ရှိရင် Messenger မှာ Code ပို့ပြီး ဖွင့်ပါ\n3️⃣ နဂါးဥ (Egg) ကနေ VIP Pass ရရင် သုံးပြီး ဖွင့်ပါ\n\nPoint ရနည်း: နေ့စဉ် Check-in 1P, Spin Wheel, နဂါးဥ ကံစမ်းမဲ 🎡🥚';
    }
    if (low.includes('point') || low.includes('ပွိုင့်') || low.includes('ပိုင့်')) {
      return '💎 Point ရနည်း:\n\n✅ နေ့စဉ် Check-in — 1P (Site မှာ နေ့တိုင်း ဝင်ပါ)\n🎡 Spin Wheel — တစ်နေ့ 3 ကြိမ် လှည့်လို့ရတယ်\n🥚 နဂါးဥ — တစ်နေ့ 3 လုံး ရွေးလို့ရတယ်\n\nPoint 100 ပြည့်ရင် VIP Post တစ်ခု ဖွင့်လို့ရတယ် 👑';
    }
    return null;
  }

  const HELP_TEXT =
    `MoeHtetTech — Facebook Page Bot 🤖\n\n` +
    `• စာရိုက်ပြီး ရှာပါ — ဥပမာ: VPN, MYTEL\n` +
    `• “နောက်ဆုံး” / "Latest Post" လို့ ရိုက်ရင် နောက်ဆုံး Post တွေ ပြမယ်\n` +
    `• 🔑 VIP Redeem Code ကို Messenger မှာ ပို့ရင် အဲဒီ VIP Post ပွင့်သွားတယ်\n` +
    `• ဘာမေးမေး AI က ဖြေပေးတယ် — VPN/App အပြင် တခြားအကြောင်းလဲ မေးလို့ရတယ်\n\n` +
    `🌐 Website:\n${siteText()}`;

  // ---------- Small talk (instant, no AI needed) ----------
  function smallTalk(t) {
    const s = (t || '').trim();
    if (!s || s.length > 40) return null;
    if (s.includes('?') || /ဘယ်|ဘာလဲ|ဘယ်လို|မေးချင်|ဘယ်မှာ|ဘယ်နှစ်/.test(s)) return null;
    if (/[0-9]/.test(s) && !/\s/.test(s)) return null;
    const low = s.toLowerCase();
    if (/မင်္ဂလာပါ|^hi$|^hello$|ဟိုင်း/.test(low)) {
      return 'မင်္ဂလာပါ! 👋 MoeHtetTech ပါ။\n\nVPN / App / File / Video တစ်ခုခု ရှာချင်ရင် စာရိုက်ပြီး မေးလို့ရတယ် 😊';
    }
    if (/ကျေးဇူး|thank/.test(low)) {
      return 'ရပါတယ် 😊 နောက်ထပ် တစ်ခုခု လိုရင် မေးလို့ရတယ်!';
    }
    if (/ချစ်တယ်|ချစ်စရာ|ကြိုက်တယ်|love you|i love/.test(low)) {
      return 'ကျွန်တော်လည်း ချစ်တယ် 😊❤️ MoeHtetTech ကို အားပေးတာ ဝမ်းသာပါတယ်။\n\nVPN / App / File တစ်ခုခု လိုရင် မေးလို့ရတယ် 👇';
    }
    if (/ကောင်းလိုက်တ|ကောင်းတယ်|မိုက်တယ်|လန်းတယ်|တော်တယ်|လှတယ်|great|awesome|nice/.test(low)) {
      return 'ကျေးဇူးတင်ပါတယ်! 😊 ကြိုက်တာ ဝမ်းသာပါတယ်။\n\nVPN / App / File တစ်ခုခု လိုရင် မေးလို့ရတယ် 👇';
    }
    if (s.length <= 12 && /^(ရပါ|ဟုတ်|အိုကေ|ok)/.test(low)) {
      return 'ဟုတ်ကဲ့ 😊 နောက်ထပ် တစ်ခုခု လိုရင် မေးလို့ရတယ်!';
    }
    if (/သွားတော့မယ်|^bye$|တာ့တာ/.test(low)) {
      return 'တာ့တာ! 👋 နောက်မှ ပြန်လာခဲ့ပါ 😊';
    }
    return null;
  }

  // ---------- AI auto-reply (Google Gemini) ----------
  async function aiReply(userText, posts) {
    if (!geminiKey) return null; // no key → caller uses the fallback
    const titles = posts.map(p => `- ${cleanTitle(p)} (${typeLabel(p)}${isVip(p) ? ', VIP' : ''})`).join('\n');
    const prompt =
      `You are MoeHtetTech's assistant on the Moe Htet Tech Facebook Page — a helpful AI that answers ANY question the user asks, ` +
      `just like asking an AI directly. Answer in the SAME language the user used ` +
      `(Burmese if they write Burmese, English if English). Keep it short, 2-5 sentences, friendly.\n` +
      `You also help with VPN apps, files, videos and tech tips from the MoeHtet Tech Sharing site.\n` +
      `Available posts right now:\n${titles}\n` +
      `Site: ${siteUrl} and ${MIRROR_SITE_URL}\n` +
      `Rules: if the user asks for a download or an app, point them to the matching post above and the site link. ` +
      `NEVER reveal, guess or invent VIP redeem codes. VIP posts need 100 points on the site or a redeem code. ` +
      `Answer general questions directly and sensibly from your own knowledge — do not deflect to the site ` +
      `unless the question is about the site's posts. If you genuinely do not know, say so briefly.\n\n` +
      `User: ${userText}`;
    // One attempt, long timeout: the AI usually needs 30-45s to answer, so a
    // short timeout aborts calls that would have succeeded. (Vercel Hobby
    // functions stop at ~60s, so 45s + the ~2s feed fetch still fits.)
    try {
      const ctrl = new AbortController();
      const timer = setTimeout(() => ctrl.abort(), 45000);
      const res = await fetch(
        `https://generativelanguage.googleapis.com/v1beta/models/${geminiModel}:generateContent?key=${geminiKey}`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            contents: [{ parts: [{ text: prompt }] }],
            generationConfig: { temperature: 0.7, maxOutputTokens: 1000 },
          }),
          signal: ctrl.signal,
        });
      clearTimeout(timer);
      const data = await res.json();
      const text = data?.candidates?.[0]?.content?.parts?.[0]?.text;
      if ((text || '').trim()) return text.trim();
      console.error('[ai] empty reply, status:', res.status, JSON.stringify(data).slice(0, 200));
    } catch (e) {
      console.error('[ai] error:', e.message);
    }
    return null;
  }

  // ---------- Redeem ----------
  // Messenger only: a correct code unlocks that ONE reply (no persistence
  // on Facebook yet — there is no per-user unlock store). The code itself
  // is never echoed back.
  function unlockReply(post) {
    const body = (post.body || '').trim();
    const short = body.length > 800 ? body.slice(0, 800) + '…' : body;
    return `✅ “${cleanTitle(post)}” ပွင့်သွားပြီ! 🎉\n\n${short}\n\n🔗 Download Link: ${postLink(post)}\n\n⚠️ Facebook မှာ unlock မှတ်မထားဘူး — နောက်တစ်ခါ ထပ်ဖွင့်ချင်ရင် Code ထပ်ပို့ပေးပါ.`;
  }
  function findCode(posts, code) {
    return posts.find(p => (codeOf(p) || '').toUpperCase() === code.toUpperCase());
  }
  // Does this text look like a redeem code? "redeem CODE" / "/redeem CODE"
  // is always explicit; a bare single token (len >= 4) is only a code
  // attempt if it matches a real code or looks like one (ASCII letters /
  // digits, with at least one digit — real codes are like USQUE2000).
  // A Burmese single word such as "VPNရှိလား" must NOT be treated as a
  // code — it falls through to post search / AI instead.
  function extractCode(t) {
    const m = /^\/?redeem\s+(\S+)/i.exec(t);
    if (m) return { code: m[1], explicit: true };
    if (!/\s/.test(t) && t.length >= 4) return { code: t, explicit: false };
    return null;
  }
  function looksLikeCode(code) {
    return /^[A-Z0-9_-]*\d[A-Z0-9_-]*$/i.test(code);
  }

  // ---------- Main entry point ----------
  // text: incoming message/comment text. ctx: { channel: 'messenger'|'comment' }.
  // Returns the reply string (already truncated to the channel limit).
  async function replyForText(rawText, ctx = {}) {
    const channel = ctx.channel === 'comment' ? 'comment' : 'messenger';
    const t = (rawText || '').trim();
    if (!t) return null;
    const maxLen = channel === 'comment' ? MAX_COMMENT : MAX_MESSENGER;

    const finish = (reply) => {
      if (!reply) return null;
      return reply.length > maxLen ? reply.slice(0, maxLen - 1) + '…' : reply;
    };

    // Short friendly chat gets an instant reply, no AI needed.
    const st = smallTalk(t);
    if (st) return finish(st);

    // "help" / "menu" (single word — helpAnswer skips single words).
    if (/^(help|menu|အကူအညီ)$/i.test(t)) return finish(HELP_TEXT);

    // Redeem Code / VIP / Points questions get a direct answer.
    const ha = helpAnswer(t);
    if (ha) return finish(ha);

    const posts = await getPosts();
    if (!posts.length) {
      return finish('ခဏလေး Post တွေ ဆွဲမရသေးဘူး, နောက်တစ်ခါ ထပ်ကြိုးစားကြည့်ပါ 🙏');
    }

    // Redeem code: bare code, or "redeem CODE". A bare token only counts
    // as a code attempt if it matches a real code or looks like one —
    // otherwise (e.g. "VPNရှိလား") it falls through to search / AI.
    const codeInfo = extractCode(t);
    if (codeInfo) {
      const match = findCode(posts, codeInfo.code);
      if (match) {
        if (channel === 'comment') {
          // NEVER unlock in a public comment — the code and the VIP link
          // would be visible to everyone.
          return finish(
            '🔑 Redeem Code ကို comment မှာ မချပါနဲ့ 🙏\n\n' +
            'Code ကို Page ရဲ့ Messenger (inbox) မှာ ပို့ပါ — အဲဒီမှာ VIP Post ပွင့်သွားမယ်. Comment မှာ Code ချရင် လူတိုင်း မြင်သွားမယ်.');
        }
        return finish(unlockReply(match));
      }
      if (codeInfo.explicit || looksLikeCode(codeInfo.code)) {
        if (channel === 'comment') {
          return finish(
            '🔑 Redeem Code ကို comment မှာ မချပါနဲ့ 🙏\n\n' +
            'Code ကို Page ရဲ့ Messenger (inbox) မှာ ပို့ပါ — အဲဒီမှာ VIP Post ပွင့်သွားမယ်. Comment မှာ Code ချရင် လူတိုင်း မြင်သွားမယ်.');
        }
        return finish('Code မှားနေတယ် 😅\n\nCode ကို သေချာ စစ်ပြီး ထပ်ပို့ကြည့်ပါ.');
      }
      // Not a code attempt — fall through to search / AI below.
    }

    // Whole-message keyword lists (no keyboard on Facebook).
    // "Latest Post" in English — including the common misspelling "Lastest"
    // (typed 4× in the Dec 1 live test, where it fell through to the slow
    // Gemini AI and aborted twice at 45s). Match with/without "post(s)".
    const low = t.toLowerCase();
    if (low === 'နောက်ဆုံး' || low === 'နောက်ဆုံး post' || low === 'နောက်ဆုံး posts' ||
        /^(lastest|latest|newest|new)(\s+posts?)?$/.test(low)) {
      return finish(formatList(posts, '🆕 နောက်ဆုံး Post များ'));
    }
    const CAT_KEYS = { app: 'App Link', apps: 'App Link', file: 'File', files: 'File', video: 'Video', videos: 'Video', 'ပုံ': 'ပုံ', 'ပုံများ': 'ပုံ' };
    if (CAT_KEYS[low]) {
      const cat = CAT_KEYS[low];
      const list = posts.filter(p => p.type === cat);
      if (!list.length) {
        return finish(`“${cat}” အမျိုးအစား Post မရှိသေးဘူး 😅\n\nနောက်ဆုံး Post တွေကြည့်မလား? “နောက်ဆုံး” လို့ ရိုက်ပါ.`);
      }
      return finish(formatList(list, `${typeLabel({ type: cat })} Post များ`));
    }

    // Free text: search posts first, topic posts second, AI third.
    const found = searchPosts(posts, t);
    if (found.length) {
      return finish(formatList(found, `“${t}” အတွက် ${found.length} ခု တွေ့တယ် 🔍`));
    }
    const topics = topicSearch(posts, t);
    if (topics.length) {
      return finish(formatList(topics, 'ဒါနဲ့ ပတ်သတ်တဲ့ Post တွေ 🔍'));
    }

    const ai = await aiReply(t, posts).catch((e) => {
      console.error('[ai] error:', e.message);
      return null;
    });
    if (ai) return finish(ai);

    // Polite fallback: never say "no matching post" — that reads as rude.
    return finish(
      `ဟုတ်ကဲ့ 😊\n\n` +
      `မေးခွန်းကို သေချာ နားမလည်လိုက်လို့, နည်းနည်း ရှင်းရှင်းလေး ထပ်မေးပေးပါလား? VPN / App / File / Video အကြောင်း မြန်မာလို မေးလို့ရတယ် 👇\n${siteText()}`);
  }

  return {
    BOT_NAME,
    HELP_TEXT,
    replyForText,
    hasAi: !!geminiKey,
  };
}

// Default instance from env vars, so server.js can just call replyForText.
let defaultBrain = null;
function replyForText(text, ctx) {
  if (!defaultBrain) defaultBrain = createFbBrain({
    geminiKey: process.env.GEMINI_API_KEY,
    geminiModel: process.env.GEMINI_MODEL,
    feedUrl: process.env.FEED_URL,
  });
  return defaultBrain.replyForText(text, ctx);
}

module.exports = { createFbBrain, replyForText, BOT_NAME };
