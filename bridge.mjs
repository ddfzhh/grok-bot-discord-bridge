import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { Client, Events, GatewayIntentBits } from 'discord.js';
import { makeHandler, makeLogger, resolveReplyThread } from './bridge-core.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const cfg = JSON.parse(fs.readFileSync(path.join(here, 'config.json'), 'utf8'));
const token = process.env.DISCORD_BOT_TOKEN;
const secret = process.env.WEBHOOK_SECRET;
delete process.env.DISCORD_BOT_TOKEN;
delete process.env.WEBHOOK_SECRET;

if (!token || !secret) { console.error('Missing DISCORD_BOT_TOKEN or WEBHOOK_SECRET (start with Start-Bridge.ps1).'); process.exit(3); }

const lock = path.join(here, 'bridge.lock');
try { process.kill(Number(fs.readFileSync(lock, 'utf8')), 0); console.error('Another bridge instance is running.'); process.exit(2); } catch {}
fs.writeFileSync(lock, String(process.pid));
process.on('exit', () => { try { fs.unlinkSync(lock); } catch {} });
for (const s of ['SIGINT', 'SIGTERM']) process.on(s, () => process.exit(0));
process.on('unhandledRejection', (e) => console.error('Unhandled rejection:', e?.message || e));

const log = makeLogger(path.join(here, 'logs'));
const client = new Client({
  intents: [GatewayIntentBits.Guilds, GatewayIntentBits.GuildMessages, GatewayIntentBits.MessageContent],
  allowedMentions: { parse: [], repliedUser: false },
});

const typing = new Map();
const stopTyping = (id) => { clearInterval(typing.get(id)); typing.delete(id); };
const startTyping = (thread) => {
  stopTyping(thread.id);
  const started = Date.now();
  const tick = () => (Date.now() - started > cfg.typingMaxMs ? stopTyping(thread.id) : thread.sendTyping().catch(() => {}));
  tick();
  typing.set(thread.id, setInterval(tick, 8_000));
};

client.once(Events.ClientReady, (c) => {
  console.log(`Logged in as ${c.user.tag}; guild visible: ${c.guilds.cache.has(cfg.guildId)}`);
  log({ event: 'started', bot: c.user.tag, guild_visible: c.guilds.cache.has(cfg.guildId) });
  const handle = makeHandler({
    cfg, botId: c.user.id, url: cfg.webhookUrl, secret, log,
    prepareReply: async (message) => {
      const thread = await resolveReplyThread(message);
      startTyping(thread);
      return thread.id;
    },
  });
  client.on(Events.MessageCreate, (m) => {
    if (m.author.id === c.user.id) return stopTyping(m.channelId);
    handle(m).catch((e) => log({ event: 'handler_error', message_id: m.id, error: String(e?.message || e).slice(0, 200) }));
  });
});
client.on(Events.Error, (e) => console.error('Discord client error:', e?.message));
client.on(Events.ShardDisconnect, (ev, id) => console.warn(`Shard ${id} disconnected (code ${ev.code})`));
await client.login(token);
