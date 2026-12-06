import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { makeHandler, makeLogger, stripMention, signWebhook, resolveReplyThread, postWebhook, buildPayload, capBySize } from './bridge-core.mjs';

const cfg = { ...JSON.parse(fs.readFileSync(new URL('./config.example.json', import.meta.url))), rateLimitPerMinute: 3 };
const BOT = '111';
const got = [];
const server = http.createServer((req, res) => {
  let b = '';
  req.on('data', (d) => (b += d));
  req.on('end', () => { got.push({ headers: req.headers, raw: b, body: JSON.parse(b) }); res.end('ok'); });
});
await new Promise((r) => server.listen(0, '127.0.0.1', r));
const url = `http://127.0.0.1:${server.address().port}/hook`;
const logDir = fs.mkdtempSync(path.join(os.tmpdir(), 'bridge-test-'));
const log = makeLogger(logDir);

const reactions = [];
const entry = (id, content) => ({ id, content, author: { username: 'u' }, attachments: new Map() });
const mk = (id, content, over = {}) => ({
  id, content, guildId: cfg.guildId, channelId: '900', inGuild: () => true,
  author: { id: '5', username: 'ada', bot: false }, member: { displayName: 'Ada' },
  mentions: { parsedUsers: new Map(content.includes(`<@${BOT}>`) ? [[BOT, 1]] : []), roles: { some: () => false, filter: () => new Map() } },
  attachments: new Map([['a', { url: 'https://cdn.example/x.png' }]]),
  channel: { name: 'general', messages: { fetch: async () => new Map([['1', entry('1', 'older')], ['2', entry('2', 'newer')]]) } },
  react: async (e) => { reactions.push(e); }, ...over,
});

const prepared = [];
const prepareReply = async (m) => { prepared.push(m.id); return 'thread-' + m.id; };
const handler = makeHandler({ cfg, botId: BOT, url, secret: 'TESTSECRET', log, prepareReply });

assert.equal(stripMention(`<@${BOT}> hi <@!${BOT}>`, BOT), 'hi');
assert.equal(await handler(mk('m1', 'hello')), 'ignored');
assert.equal(await handler(mk('m2', `<@${BOT}> do X`, { guildId: 'other' })), 'ignored');
assert.equal(await handler(mk('m3', `<@${BOT}> do X`, { author: { id: '6', bot: true } })), 'ignored');
assert.equal(await handler(mk('m4', `<@${BOT}> do X`)), 'delivered');
assert.equal(await handler(mk('m4', `<@${BOT}> do X`)), 'duplicate');

const p = got[0];
const [tPart, vPart] = p.headers.authorization.split(',');
const expected = crypto.createHmac('sha256', 'TESTSECRET').update(`${tPart.slice(2)}.${p.raw}`).digest('hex');
assert.equal(vPart.slice(3), expected);
assert.equal(signWebhook('TESTSECRET', p.raw, Number(tPart.slice(2))).header, p.headers.authorization);
assert.equal(p.body.content, 'do X');
assert.deepEqual(p.body.attachments, ['https://cdn.example/x.png']);
assert.deepEqual(p.body.recent_context.map((c) => c.content), ['older', 'newer']);
assert.equal(p.body.reply_channel_id, 'thread-m4');
assert.deepEqual(prepared, ['m4']);
assert.ok(reactions.includes(cfg.reactionEmoji));

await handler(mk('m5', `<@${BOT}> a`));
await handler(mk('m6', `<@${BOT}> b`));
assert.equal(await handler(mk('m7', `<@${BOT}> c`)), 'rate_limited');

let attempts = 0;
const flaky = makeHandler({ cfg, botId: BOT, url, secret: 'S', log, prepareReply: async () => { if (attempts++ === 0) throw new Error('boom'); return 'thread-retry'; } });
assert.equal(await flaky(mk('m8', `<@${BOT}> x`)), 'delivered');
assert.equal(got.at(-1).body.reply_channel_id, 'thread-retry');

const broken = makeHandler({ cfg, botId: BOT, url, secret: 'S', log, prepareReply: async () => { throw new Error('Missing Permissions'); } });
assert.equal(await broken(mk('m9', `<@${BOT}> x`)), 'delivered');
assert.equal(got.at(-1).body.reply_channel_id, null);

const logText = fs.readdirSync(logDir).map((f) => fs.readFileSync(path.join(logDir, f), 'utf8')).join('');
assert.ok(logText.includes('"event":"ask"') && logText.includes('delivered') && !logText.includes('TESTSECRET'));

const pages = [];
const threadMsgs = Array.from({ length: 250 }, (_, i) => entry(String(1000 + i), `msg ${i}`));
const thread = {
  name: 't', parentId: 'p', isThread: () => true,
  fetchStarterMessage: async () => entry('1', 'starter'),
  messages: { fetch: async ({ limit, before }) => {
    pages.push(limit);
    const older = threadMsgs.filter((m) => BigInt(m.id) < BigInt(before)).slice(-limit);
    return new Map(older.map((m) => [m.id, m]));
  } },
};
const big = await buildPayload(mk('2000', `<@${BOT}> go`, { channel: thread, channelId: 't1' }), BOT, { ...cfg, threadContextMessages: 1000, threadContextChars: 400000 });
assert.equal(big.recent_context.length, 250);
assert.equal(big.context_message_count, 250);
assert.equal(big.context_truncated, false);
assert.equal(big.thread_starter_message.content, 'starter');
assert.deepEqual(pages, [100, 100, 100]);
const capped = await buildPayload(mk('2000', `<@${BOT}> go`, { channel: thread, channelId: 't1' }), BOT, { ...cfg, threadContextMessages: 100, threadContextChars: 400000 });
assert.equal(capped.recent_context.length, 100);
assert.equal(capped.context_truncated, true);
assert.equal(capped.recent_context.at(-1).content, 'msg 249');
const entries = threadMsgs.slice(0, 10).map((m) => ({ ...m, attachments: [] }));
assert.equal(capBySize(entries, 10 * (5 + 120)).length, 10);
assert.equal(capBySize(entries, 3 * (5 + 120) + 1).length, 3);
assert.equal(capBySize(entries, 3 * (5 + 120) + 1).at(-1).content, 'msg 9');

const inThread = { channel: { isThread: () => true, archived: true, setArchived: async function () { this.archived = false; } } };
assert.equal(await resolveReplyThread(inThread), inThread.channel);
assert.equal(inThread.channel.archived, false);
const existing = { id: 'm20', archived: true, setArchived: async (v) => { existing.archived = v; } };
assert.equal(await resolveReplyThread({ channel: { isThread: () => false }, thread: existing }), existing);
let started = null;
const fresh = await resolveReplyThread({ id: 'm21', content: `<@${BOT}>   please   help`, channel: { isThread: () => false }, startThread: async (o) => { started = o; return { id: 'm21' }; } });
assert.equal(fresh.id, 'm21');
assert.equal(started.name, 'please help');
const raced = await resolveReplyThread({ id: 'm22', content: 'x', channel: { isThread: () => false }, startThread: async () => { const e = new Error('exists'); e.code = 160004; throw e; }, client: { channels: { fetch: async (id) => ({ id }) } } });
assert.equal(raced.id, 'm22');

const t0 = Date.now();
let calls = 0;
const r = await postWebhook('http://x', 'S', {}, async () => { calls++; return { ok: false, status: 503 }; });
assert.equal(r.ok, false);
assert.equal(calls, 3);
assert.ok(Date.now() - t0 < 7000);

console.log('ALL TESTS PASSED');
server.close();
fs.rmSync(logDir, { recursive: true, force: true });
