# Messaging gateway

Talk to Jade from your phone (Telegram, two-way) and send schedule results to Slack, Discord or Microsoft Teams.

## Telegram

1. In Telegram, talk to @BotFather, create a bot and copy its token.
2. Desktop: open **Gateway**, Telegram **Settings**, paste the token, choose the project folder, **Save**, then **Start**.
   Terminal: `jade gateway set telegram-token <token>`, `jade gateway set root <folder>`, `jade gateway run`.
3. Pair your phone: send `/start` to the bot. The bot replies with a 6 digit code. The same code appears on the Gateway page
   (or in the terminal as `[pairing] ...`). Approve it only if the codes match (terminal: type `pair <code>`).
   Without a screen (service), run `jade gateway allow <your Telegram id>`; the bot tells you your id.
4. Chat. Commands: `/new` `/status` `/stop` `/mode plan|auto` `/help`. Approvals arrive as **Approve once / Reject** buttons.
   Voice notes are transcribed when a speech-to-text key is set (OpenAI-compatible `/audio/transcriptions`; Gateway settings,
   `jade gateway set voice-key <key>`, or `OPENAI_API_KEY`). Otherwise the bot asks for text.

Each chat is a normal Jade session (its own engine process). It is saved to the history, tagged `telegram`, when you send `/new`, after an
hour idle, or when the gateway stops; it then shows in the desktop sidebar.

Safety: only allow-listed ids are served (strangers can only start a pairing); private chats only; 20 messages per minute per user;
plan (read only) mode unless auto is enabled for the gateway (`jade gateway set auto on`); never yolo; the engine is confined to the
project folder and no file is ever sent; outgoing text is redacted.

## Slack, Discord, Teams

Paste an incoming-webhook URL on the Gateway page (`jade gateway set slack|discord|teams <url>`). URLs must be https on the vendor's
host and are stored encrypted in the desktop app (the CLI keeps them in `gateway.json`, mode 0600). Use **Send test** or
`jade gateway test <platform>`. In **Schedules**, choose **Deliver to** to send each result there.

## Running headless

`jade gateway run` is a foreground process (Ctrl+C stops it cleanly). Settings: `jade gateway show` (secrets masked), file
`%APPDATA%\jade\gateway.json` on Windows or `~/.config/jade/gateway.json`; the token can come from `JADE_TELEGRAM_TOKEN`.

**Linux (systemd user service)** `~/.config/systemd/user/jade-gateway.service`:

```ini
[Unit]
Description=Jade gateway
[Service]
ExecStart=/usr/bin/env jade gateway run
Restart=on-failure
[Install]
WantedBy=default.target
```

Then `systemctl --user enable --now jade-gateway`.

**Windows (Task Scheduler)**:

```powershell
$a = New-ScheduledTaskAction -Execute "jade.exe" -Argument "gateway run"
$t = New-ScheduledTaskTrigger -AtLogOn
Register-ScheduledTask -TaskName "Jade gateway" -Action $a -Trigger $t -RunLevel Limited
```

(Use `python -m jade_cli gateway run` as the command if `jade` is not on the PATH.) Do not run the desktop gateway and the
service with the same bot at once: Telegram allows one long poll per bot.
