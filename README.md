# grok-bot-discord-bridge

Forwards Discord @mentions to your agent's webhook, and posts the agent's reply back.

1. Someone @mentions the bot.
2. The listener reacts with 👀, opens a reply thread (or uses the thread the message is already in), and shows typing.
3. It sends the message, recent context, and `reply_channel_id` to your webhook.
4. Your agent posts the reply with `poster/discord-post.mjs` in that thread.

## Listener (Windows)

1. Install Node.js, then run `npm install` in this folder.
2. Copy `config.example.json` to `config.json`. Set your Discord server id and webhook URL.
3. Double-click `Save-Discord-Token-After-Reset.cmd` and paste the bot token.
4. Double-click `Save-Webhook-Secret.cmd` and paste the webhook secret.
5. In PowerShell, run `Register-BridgeTask.ps1` so it starts at logon. Run `Start-Bridge-Now.cmd` to start it now.

To also start at boot, run `Register-BridgeTask.ps1 -AtBoot` in an administrator PowerShell.

The listener needs the Message Content intent, and permission to read, send, and react in channels and threads.

## Poster

```
node poster/discord-post.mjs --channel <reply_channel_id> --file message.txt
```

`--text`, `--reply-to`, `--ping`, and `--dry-run` are optional. `--ping` lets `<@id>` in the text notify that person; nobody is notified otherwise. Long messages are split at 2000 characters.

1. Copy `poster/allowlist.example.json` to `poster/allowlist.json` and list the channels it may post in (threads inside those channels are allowed too).
2. Set `DISCORD_BOT_TOKEN`, or set `DISCORD_BOT_TOKEN_FILE` to a file containing `DISCORD_BOT_TOKEN=...`.

Exit codes: 0 posted, 2 bad input or channel not allowed, 3 missing token, 75 rate-limited or blocked, 1 other Discord error.

## Environment

Listener (the Windows scripts set these from encrypted files):

- `DISCORD_BOT_TOKEN`
- `WEBHOOK_SECRET`

Poster:

- `DISCORD_BOT_TOKEN` or `DISCORD_BOT_TOKEN_FILE`

`npm test` runs the offline tests. Logs are in `logs/`.
