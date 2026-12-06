import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const API = 'https://discord.com/api/v10';
const here = path.dirname(fileURLToPath(import.meta.url));
const MAX_TOTAL = 20_000;
const TEXT_TYPES = new Set([0, 5]);
const THREAD_TYPES = new Set([10, 11, 12]);
const SNOWFLAKE = /^\d{17,20}$/;

const finish = (obj, code) => { console.log(JSON.stringify(obj)); process.exit(code); };
const fail = (code, error, extra = {}) => finish({ ok: false, error, ...extra }, code);

const allowFile = path.join(here, 'allowlist.json');
if (!fs.existsSync(allowFile)) fail(2, 'copy allowlist.example.json to allowlist.json');
const allow = JSON.parse(fs.readFileSync(allowFile, 'utf8'));

function splitMessage(text, max = 2000) {
  const limit = max - 10;
  const chunks = [];
  let rest = String(text ?? '').replace(/\r\n/g, '\n').trim();
  let reopen = false;
  while (rest.length > 0) {
    let piece;
    if ((reopen ? 4 : 0) + rest.length <= max) {
      piece = rest;
      rest = '';
    } else {
      const window = rest.slice(0, limit - (reopen ? 4 : 0));
      let cut = Math.max(window.lastIndexOf('\n\n'), window.lastIndexOf('\n'), window.lastIndexOf(' '));
      if (cut < window.length * 0.4) cut = window.length;
      piece = rest.slice(0, cut);
      rest = rest.slice(cut).replace(/^\n+/, '');
    }
    if (reopen) piece = '```\n' + piece;
    const open = (piece.match(/```/g) || []).length % 2 === 1;
    reopen = open && rest.length > 0;
    if (reopen) piece += '\n```';
    if (piece.trim()) chunks.push(piece);
  }
  return chunks;
}

function parseArgs(argv) {
  const args = { ping: [] };
  for (let i = 0; i < argv.length; i++) {
    const key = argv[i];
    const value = argv[i + 1];
    if (key === '--dry-run') { args.dryRun = true; continue; }
    if (!['--channel', '--text', '--file', '--reply-to', '--ping'].includes(key) || value === undefined) fail(2, `bad argument: ${key}`);
    i++;
    if (key === '--ping') args.ping.push(value);
    else args[key.slice(2).replace('-', '_')] = value;
  }
  return args;
}

async function discord(method, route, token, body) {
  for (let attempt = 0; attempt < 2; attempt++) {
    let res;
    try {
      res = await fetch(API + route, {
        method,
        headers: { authorization: `Bot ${token}`, 'content-type': 'application/json', 'user-agent': 'DiscordBot (https://github.com/ddfzhh/grok-bot-discord-bridge, 1.0)' },
        body: body ? JSON.stringify(body) : undefined,
        signal: AbortSignal.timeout(15_000),
      });
    } catch (e) {
      throw { exit: 75, error: `network: ${e?.name || 'error'}` };
    }
    if (res.status === 429) {
      const j = await res.json().catch(() => ({}));
      const wait = Number(j.retry_after ?? res.headers.get('retry-after') ?? 99);
      if (attempt === 0 && wait <= 5) { await new Promise((r) => setTimeout(r, Math.ceil(wait * 1000) + 100)); continue; }
      throw { exit: 75, error: 'rate limited', extra: { retry_after: wait, global: Boolean(j.global) } };
    }
    const j = await res.json().catch(() => null);
    if (!res.ok) {
      const blocked = res.status === 403 && !j?.code;
      const exit = blocked ? 75 : [400, 403, 404].includes(res.status) ? 2 : 1;
      throw { exit, error: `discord ${method} ${route.split('?')[0]} http ${res.status}`, extra: { discord_code: j?.code ?? null, discord_message: j?.message ?? null } };
    }
    return j;
  }
}

function readToken() {
  if (process.env.DISCORD_BOT_TOKEN) return process.env.DISCORD_BOT_TOKEN.trim();
  const file = process.env.DISCORD_BOT_TOKEN_FILE;
  if (!file) return null;
  try {
    const text = fs.readFileSync(file, 'utf8');
    return text.match(/^DISCORD_BOT_TOKEN=(.+)$/m)?.[1]?.trim() ?? text.trim();
  } catch {
    return null;
  }
}

const args = parseArgs(process.argv.slice(2));
if (!args.channel || !SNOWFLAKE.test(args.channel)) fail(2, '--channel must be a Discord channel id');
if (args.reply_to && !SNOWFLAKE.test(args.reply_to)) fail(2, '--reply-to must be a message id');
if (args.ping.some((id) => !SNOWFLAKE.test(id))) fail(2, '--ping must be user ids');
if ((args.text != null) === (args.file != null)) fail(2, 'give exactly one of --text or --file');

let text;
try { text = args.text ?? fs.readFileSync(args.file, 'utf8'); } catch { fail(2, 'cannot read --file'); }
text = String(text).trim();
if (!text) fail(2, 'message is empty');
if (text.length > MAX_TOTAL) fail(2, `message is ${text.length} chars; max ${MAX_TOTAL}`);

const token = readToken();
if (!token) fail(3, 'set DISCORD_BOT_TOKEN, or DISCORD_BOT_TOKEN_FILE to a file containing DISCORD_BOT_TOKEN=...');

let channel;
try { channel = await discord('GET', `/channels/${args.channel}`, token); } catch (e) { fail(e.exit ?? 1, e.error ?? String(e), e.extra); }
const inAllowedChannel = TEXT_TYPES.has(channel.type) && allow.channels[channel.id];
const inAllowedThread = THREAD_TYPES.has(channel.type) && allow.channels[channel.parent_id];
if (channel.guild_id !== allow.guildId || !(inAllowedChannel || inAllowedThread)) fail(2, 'channel is not in the allowlist', { channel_id: channel.id, type: channel.type });
if (channel.thread_metadata?.locked) fail(2, 'thread is locked');

const chunks = splitMessage(text);
const where = inAllowedThread ? `thread "${channel.name}" in #${allow.channels[channel.parent_id]}` : `#${allow.channels[channel.id]}`;
if (args.dryRun) finish({ ok: true, dry_run: true, channel_id: channel.id, where, chunks: chunks.map((c) => c.length) }, 0);

const pingable = new Set(args.ping);
const ids = [];
for (const [i, chunk] of chunks.entries()) {
  const users = [...new Set([...chunk.matchAll(/<@!?(\d+)>/g)].map((m) => m[1]))].filter((id) => pingable.has(id));
  const body = { content: chunk, allowed_mentions: { parse: [], users, roles: [], replied_user: false } };
  if (i === 0 && args.reply_to) body.message_reference = { message_id: args.reply_to, fail_if_not_exists: false };
  try {
    ids.push((await discord('POST', `/channels/${channel.id}/messages`, token, body)).id);
  } catch (e) {
    fail(e.exit ?? 1, e.error ?? String(e?.message || e).slice(0, 200), { ...e.extra, posted_message_ids: ids });
  }
}
finish({ ok: true, channel_id: channel.id, where, message_ids: ids, url: `https://discord.com/channels/${allow.guildId}/${channel.id}/${ids[0]}` }, 0);
