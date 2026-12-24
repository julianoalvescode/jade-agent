# Messaging gateway

Talk to Jade from your phone: Telegram, Slack and Microsoft Teams (two-way, no public URL), and send schedule results to Discord.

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

## Control Jade from anywhere: Slack and Teams

Both channels need **no public URL** and work on mobile data, far from the computer. Jade Desktop (or `jade gateway run`) must be running on the computer.
Sessions are normal Jade sessions, tagged `slack` or `teams`, and use the same safety rules as Telegram: plan (read only) mode unless auto is
allowed on the computer, never yolo, only allow-listed people, 20 messages per minute per person, every outgoing text redacted
(tokens never leave the main process; they reach the engine over stdin only).

Commands (plain words, no slash, because Slack and Teams swallow slashes): `new`, `status`, `stop`, `mode plan|auto`, `workspace <name>`,
`chats`, `approve <n>`, `reject <n>`, `help`. Anything else is sent to Jade. `status` lists the sessions that are active, the mode, and the
workspaces of the Projects rail; `workspace shop` makes your next message start a session in that project.
Cards: `Jade is working`, `Waiting on you` (with the approval), `Done` (changed files, PR link, "full answer in the Jade app" when the answer was trimmed).

### Slack (Socket Mode)

1. Open <https://api.slack.com/apps>, **Create New App**, **From a manifest**, pick the workspace, paste [`docs/slack-app-manifest.json`](slack-app-manifest.json)
   (the Gateway page has a **Copy app manifest** button). It asks for the minimal bot scopes `app_mentions:read`, `chat:write`, `im:history`,
   `im:write`, `files:read`, subscribes to `app_mention` and `message.im`, and turns on Socket Mode and interactivity.
2. **Install to Workspace**, then copy the **Bot User OAuth Token** (`xoxb-...`) from *OAuth & Permissions*.
3. *Basic Information*, **App-Level Tokens**, **Generate** with the `connections:write` scope, copy the `xapp-...` token.
4. Gateway page, Slack **Settings**: paste both tokens, **Save**, **Start**. (Terminal: `jade gateway set slack-bot-token ...`, `slack-app-token ...`, `root <folder>`.)
5. **Create pairing code** on the Gateway page, then send `pair 123456` to the Jade app in a Slack DM. Only paired Slack user ids are served; a
   stranger gets no answer. (Terminal: type `code slack`; headless without a screen: `jade gateway allow U0123ABCD slack`.)
6. DM the app, or @mention it in a channel it was invited to. Replies come in a thread; the answer streams by editing one message.
   Approvals are **Approve once / Reject** buttons. Files and images you attach are saved in `<project>/.jade/attachments` (10 MB cap, a few
   file types are refused) and their paths are given to Jade.

### Microsoft Teams (Microsoft Graph, your own account)

Jade signs in as you with the **device-code** flow and polls **one chat you choose** every 7 seconds (it backs off on errors and rate limits).
It posts as you, so each reply starts with `🤖 Jade:`; messages with that marker are ignored. A chat with yourself (Notes) is the simplest
setup; a 1:1 chat with a second account also works (that person must pair with `pair <code>`).
Teams cannot edit messages with these scopes, so you get the full answer once, and approvals are text replies: `approve 12` / `reject 12`.

**Register a public client app in Entra ID** (<https://entra.microsoft.com>, *App registrations*, **New registration**):

1. Name `Jade`, supported account types *Accounts in this organizational directory only* (single tenant).
2. *Authentication*, **Add a platform**, *Mobile and desktop applications*, tick `https://login.microsoftonline.com/common/oauth2/nativeclient`,
   and turn **Allow public client flows** on (this is what enables device code).
3. *API permissions*, **Add a permission**, *Microsoft Graph*, **Delegated**: `Chat.ReadWrite`, `ChatMessage.Send`, `User.Read`, `offline_access`. Click
   **Grant admin consent** if you can; otherwise your first sign-in asks you to consent.
4. Copy the **Application (client) ID** and your **Directory (tenant) ID** (or your domain, such as `contoso.onmicrosoft.com`).
5. Gateway page, Teams **Settings**: paste both, **Save**, **Sign in with Microsoft** (open the page it shows and type the code), **Load my chats**, **Choose** one, then **Start**.
   (Terminal: `jade gateway set teams-tenant ...`, `teams-client-id ...`, then type `login` while `jade gateway run` is running; pick the chat with `jade gateway set teams-chat <id>`.)

**Some company tenants block this.** Many organisations stop users from registering apps, or require an administrator to consent to
`Chat.ReadWrite`. If you cannot register the app or the consent screen says "needs admin approval", ask your IT admin, or use Slack or Telegram instead.
The refresh token is stored encrypted on this computer (the CLI keeps it in `gateway.json`, mode 0600) and is renewed automatically; if
Microsoft revokes it, the card shows "Sign in again".

### Away mode

On the Gateway page, **Away mode** sends approvals and finished runs of the sessions you run **in the desktop app** to the channels you tick first:
Slack gets Approve once / Reject buttons (answering them answers the desktop approval), Teams gets `approve d7` / `reject d7`, Telegram gets a note
to open Jade. An approval can only be answered from the phone if Jade offered it. Schedules and Bots deliver to the Slack DM or the Teams chat
when they are set up (else to the old webhook).

## Discord, and Slack/Teams webhooks (notifications only)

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
