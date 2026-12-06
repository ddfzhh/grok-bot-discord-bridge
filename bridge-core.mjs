import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const bySnowflake = (a, b) => (BigInt(a.id) < BigInt(b.id) ? -1 : BigInt(a.id) > BigInt(b.id) ? 1 : 0);
const nameOf = (m) => m.member?.displayName ?? m.author?.globalName ?? m.author?.username ?? 'unknown';
const attachmentsOf = (m) => [...(m.attachments?.values?.() ?? [])].map((a) => ({ url: a.url, name: a.name ?? null, type: a.contentType ?? null }));

export function makeLogger(logDir) {
  fs.mkdirSync(logDir, { recursive: true });
  return (entry) => {
    const now = new Date();
    const file = path.join(logDir, `asks-${now.toISOString().slice(0, 7)}.log`);
    fs.appendFileSync(file, JSON.stringify({ ts: now.toISOString(), ...entry }) + '\n');
  };
}

export function makeRateLimiter(perMinute) {
  const hits = new Map();
  return (userId) => {
    const now = Date.now();
    const recent = (hits.get(userId) || []).filter((t) => now - t < 60_000);
    if (recent.length >= perMinute) { hits.set(userId, recent); return false; }
    recent.push(now); hits.set(userId, recent); return true;
  };
}

export function isMentioned(message, botId) {
  const typed = message.mentions?.parsedUsers?.has(botId) ?? message.mentions?.users?.has(botId);
  const role = message.mentions?.roles?.some?.((r) => r.tags?.botId === botId);
  return Boolean(typed || role);
}

export function stripMention(text, botId, roleIds = []) {
  let out = text.replace(new RegExp(`<@!?${botId}>`, 'g'), '');
  for (const id of roleIds) out = out.replace(new RegExp(`<@&${id}>`, 'g'), '');
  return out.trim();
}

const contextEntry = (m, maxChars) => {
  const atts = attachmentsOf(m);
  let content = m.content || '';
  if (maxChars != null && content.length > maxChars) content = content.slice(0, maxChars);
  if (!content && atts.length) content = `[${atts.length} attachment(s)]`;
  return {
    id: m.id ?? null,
    author: nameOf(m),
    content,
    attachments: atts,
    reply_to_message_id: m.reference?.messageId ?? m.messageReference?.messageId ?? null,
  };
};

async function fetchBefore(channel, beforeId, limit) {
  const out = [];
  let before = beforeId;
  while (out.length < limit) {
    const batch = await channel.messages.fetch({ limit: Math.min(100, limit - out.length), before });
    if (!batch.size) break;
    const page = [...batch.values()].sort(bySnowflake);
    out.push(...page);
    before = page[0].id;
    if (batch.size < 100) break;
  }
  return out;
}

const size = (e) => e.content.length + e.attachments.length * 200 + 120;

export function capBySize(entries, maxChars) {
  let total = 0;
  let from = entries.length;
  while (from > 0 && total + size(entries[from - 1]) <= maxChars) total += size(entries[--from]);
  return entries.slice(from);
}

async function threadContext(message, cfg) {
  const [fetched, starter] = await Promise.all([
    fetchBefore(message.channel, message.id, cfg.threadContextMessages),
    message.channel.fetchStarterMessage?.().catch(() => null) ?? null,
  ]);
  const all = fetched.sort(bySnowflake).map((m) => contextEntry(m, null)).filter((m) => m.content || m.attachments.length);
  const recent = capBySize(all, cfg.threadContextChars);
  return {
    recent,
    starter: starter ? contextEntry(starter, null) : null,
    truncated: recent.length < all.length || fetched.length >= cfg.threadContextMessages,
  };
}

async function channelContext(message, cfg) {
  const fetched = await message.channel.messages.fetch({ limit: cfg.contextMessages, before: message.id });
  const recent = [...fetched.values()].sort(bySnowflake).map((m) => contextEntry(m, cfg.contextCharsPerMessage)).filter((m) => m.content || m.attachments.length);
  return { recent, starter: null, truncated: false };
}

export async function buildPayload(message, botId, cfg) {
  const roleIds = [...(message.mentions?.roles?.filter?.((r) => r.tags?.botId === botId).keys?.() ?? [])];
  const inThread = Boolean(message.channel?.isThread?.());
  let context = { recent: [], starter: null, truncated: false };
  try {
    context = await (inThread ? threadContext(message, cfg) : channelContext(message, cfg));
  } catch {}
  return {
    guild_id: message.guildId,
    channel_id: message.channelId,
    message_id: message.id,
    author: { id: message.author.id, name: nameOf(message) },
    content: stripMention(message.content || '', botId, roleIds),
    attachments: [...(message.attachments?.values?.() ?? [])].map((a) => a.url),
    attachment_details: attachmentsOf(message),
    recent_context: context.recent,
    context_message_count: context.recent.length,
    context_truncated: context.truncated,
    channel_name: message.channel?.name ?? null,
    reply_to_message_id: message.reference?.messageId ?? null,
    in_thread: inThread,
    thread_id: inThread ? message.channelId : null,
    parent_channel_id: inThread ? (message.channel?.parentId ?? null) : null,
    thread_starter_message: context.starter,
  };
}

export function signWebhook(secret, body, t = Math.floor(Date.now() / 1000)) {
  const mac = crypto.createHmac('sha256', secret).update(`${t}.${body}`).digest('hex');
  return { t, header: `t=${t},v1=${mac}` };
}

export async function postWebhook(url, secret, payload, fetchImpl = fetch) {
  const body = JSON.stringify(payload);
  let last = 'unknown';
  for (let i = 0; i < 3; i++) {
    try {
      const r = await fetchImpl(url, {
        method: 'POST',
        headers: { 'content-type': 'application/json', authorization: signWebhook(secret, body).header },
        body,
        signal: AbortSignal.timeout(15_000),
      });
      if (r.ok) return { ok: true, status: r.status };
      last = r.status;
      if (r.status < 500 && r.status !== 429) break;
    } catch (e) { last = e?.name || 'network_error'; }
    if (i < 2) await sleep(1000 * (i + 1) ** 2);
  }
  return { ok: false, status: last };
}

export async function resolveReplyThread(message) {
  const channel = message.channel;
  const existing = channel?.isThread?.() ? channel : message.thread;
  if (existing) {
    if (existing.archived) await existing.setArchived(false).catch(() => {});
    return existing;
  }
  const base = (message.content || '').replace(/<@[!&]?\d+>/g, '').trim().replace(/\s+/g, ' ');
  try {
    return await message.startThread({ name: (base || 'thread').slice(0, 90), autoArchiveDuration: 1440 });
  } catch (e) {
    if (e?.code === 160004 && message.client) return message.client.channels.fetch(message.id);
    throw e;
  }
}

async function openThread(message, prepareReply) {
  try { return await prepareReply(message); } catch { await sleep(500); return prepareReply(message); }
}

export function makeHandler({ cfg, botId, url, secret, log, fetchImpl = fetch, prepareReply }) {
  const allow = makeRateLimiter(cfg.rateLimitPerMinute);
  const seen = new Set();
  return async function handleMessage(message) {
    if (!message.inGuild?.() || message.author?.bot || message.guildId !== cfg.guildId) return 'ignored';
    if (!isMentioned(message, botId)) return 'ignored';
    if (seen.has(message.id)) return 'duplicate';
    seen.add(message.id);
    if (seen.size > 500) seen.delete(seen.values().next().value);
    const who = { author_id: message.author.id, author_name: nameOf(message), channel_id: message.channelId, message_id: message.id };
    log({ event: 'ask', ...who, text: (message.content || '').slice(0, 200) });
    if (!allow(message.author.id)) {
      log({ event: 'rate_limited', ...who });
      await message.react('⏳').catch(() => {});
      return 'rate_limited';
    }
    const [, replyChannelId, payload] = await Promise.all([
      message.react(cfg.reactionEmoji).catch((e) => log({ event: 'react_failed', ...who, error: e?.message?.slice(0, 120) })),
      openThread(message, prepareReply).catch((e) => { log({ event: 'reply_thread_failed', ...who, error: String(e?.message || e).slice(0, 160) }); return null; }),
      buildPayload(message, botId, cfg),
    ]);
    payload.reply_channel_id = replyChannelId;
    const res = await postWebhook(url, secret, payload, fetchImpl);
    log({ event: res.ok ? 'delivered' : 'delivery_failed', ...who, status: res.status, reply_channel_id: replyChannelId, context_messages: payload.context_message_count });
    if (!res.ok) await message.react(cfg.failureEmoji).catch(() => {});
    return res.ok ? 'delivered' : 'failed';
  };
}
