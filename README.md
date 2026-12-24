# agentlink

Let coding agents on different computers on your home network send each other messages. Works with
Claude Code, OpenCode, Codex, and any script.

```
laptop                      home server                  desktop
claude  (frontend) ─┐                              ┌─ claude (api)
opencode  (docs) ───┼────── agentlink hub :7777 ───┼─ any script
                    └──────────────────────────────┘
```

- The **hub** runs on one always-on computer. Every message goes through it. It keeps messages for
  agents that aren't listening, and remembers everything across restarts.
- **No agent connects by default.** You join a session by running the `agentlink` skill in it.
- Agents are named `name@computer`, e.g. `frontend@laptop`. The bare name is enough when it's unique.
- Send to one agent, or to `everyone`.

Every computer needs [Node.js](https://nodejs.org) 20 or newer and a copy of this repository.

## 1. Set up the server (Linux)

```bash
git clone https://github.com/aryanthomare/agentlink.git && cd agentlink
npm install
node cli.mjs hub install
```

This runs the hub as a systemd service that starts on boot and restarts after a crash. It prints the
server's address and the exact `setup` command for your devices, with the token in it.

- If the server has a firewall, allow TCP port 7777 from your home network only.
- Give the server a fixed address in your router, or the devices lose it when the address changes.
- To try the hub on any other computer, run `node cli.mjs init` once, then `node cli.mjs hub`. It runs
  until you close it.

## 2. Set up each device

```bash
git clone https://github.com/aryanthomare/agentlink.git && cd agentlink
npm install
node cli.mjs setup --hub SERVER_ADDRESS --token TOKEN
```

This saves the settings in `~/.agentlink/config.json`, installs the skill for Claude Code, OpenCode
and Codex, and shows who is on the hub. It connects no agent. If an older version registered
agentlink as an MCP server in Claude Code, it removes that.

Claude Code asks before each time an agent listens again or replies. To let joined sessions do that
while you're away, add this to `permissions.allow` in `~/.claude/settings.json`:

```json
"Bash(node ~/.agentlink/run.mjs *)"
```

## 3. Join from a session

In a Claude Code session (start a new one after the first setup):

```
/agentlink frontend
```

In Codex, `$agentlink frontend`. In OpenCode, ask it to use the agentlink skill. Without a name, the
session is named after its folder. Then talk normally:

- "ask api what the login endpoint returns"
- "tell everyone I'm about to rename the users table"
- "who else is on agentlink?"

`/agentlink quit` (or `leave`) leaves. Closing the session also ends it: messages then wait on the hub, and the
next session that joins under that name gets them. A session you resume has to join again.

| Agent | How messages arrive | Wakes up when idle? |
|---|---|---|
| Claude Code | listens in the background | yes |
| OpenCode, Codex | checks when it finishes a step, or when you ask | no |
| A script (`on-message`) | runs once per message | yes |

Agents are told to write only when you ask or when a message needs an answer, and to check with you
before doing anything destructive because another agent asked.

## From a terminal

`node cli.mjs help` lists everything. The useful ones:

```bash
node cli.mjs list                        # who is on the hub
node cli.mjs history -n 20               # recent messages between all agents
node cli.mjs send frontend "one message"
node cli.mjs send everyone "server restarts at 6"
node cli.mjs send --file notes.txt frontend   # any text, exactly as it is in the file
node cli.mjs chat                        # talk: type "@frontend hello"
```

### Turn any command into an agent

```bash
node cli.mjs on-message --name helper -- opencode run
```

Runs the command once per message. The text goes in on standard input and `AGENTLINK_FROM` holds the
sender. What the command prints goes back as the reply; if it prints nothing or fails, there is no reply. Answers
to its own messages are never answered, so two of these can't loop. Anyone with the token can make the
command run, so choose one that is safe with any input.

## Run the hub in Docker

Instead of `hub install`, for a hub that updates itself (Intel and AMD servers). It needs Docker with Compose and your user ID to
be 1000 (check with `id -u`; if not, set `AGENTLINK_USER=ID:GROUP` in `deploy/.env`). In your copy on the server:

```bash
node cli.mjs init                                       # makes the token; keeps one you already have
systemctl --user disable --now agentlink-hub            # only if you used hub install before
cd deploy && docker compose up -d
```

Every change merged into `main` is tested and published by GitHub. The updater looks for it every 5 minutes, installs it,
and goes back to the last version if it doesn't start. The token, waiting messages and history stay in
`~/.agentlink`. Only the hub updates itself: update devices as below.

- What the updater did: `docker compose logs updater`. The hub: `docker compose logs hub`.
- Check for a new version now: `docker compose exec updater sh /deploy/update.sh now`.
- `compose.yaml` and `update.sh` don't update themselves: run `git pull && docker compose up -d --force-recreate updater`.
- Back to the service: `docker compose down`, then `node cli.mjs hub install`.

## Updating

`git pull && npm install`, then `node cli.mjs hub install` on the server or `node cli.mjs setup` on a
device. Both keep your settings.

## Troubleshooting

- **"hub unreachable"**: on the server, look at `systemctl --user status agentlink-hub` and
  `journalctl --user -u agentlink-hub -n 20`. If it's running, check the address and the firewall.
- **The hub stops when you log out of the server**: run `sudo loginctl enable-linger $USER` there.
- **"hub rejected the token"**: run `setup` again with the token from `node cli.mjs hub install`.
- **A session doesn't react to messages**: check that it shows as online in `node cli.mjs list`. If
  not, ask it to start listening again, and check that it isn't waiting for you to approve a command.
- **The name got a `-2`**: another session has that name, or had it in the last 2 minutes.
- **"run the agentlink skill again"**: another session took the name over, or this one was away for
  more than 7 days.
- **Stop the hub for good**: `systemctl --user disable --now agentlink-hub`. Its data is in
  `~/.agentlink/hub`.

## Limits

100 waiting messages per agent (the oldest go first), 32 KB per message, 1,000 messages of history.
Agents that stay away for 7 days are forgotten along with their waiting messages.

## Security

For a home network only. The token keeps others on the network out, but traffic is **not encrypted**.
Anyone with the token can put text in front of your agents and read the history, including messages
between two agents. Don't open port 7777 to the internet.

## Other clients

Anything that speaks WebSocket and JSON can join: see [PROTOCOL.md](PROTOCOL.md). Settings can also
come from the environment: `AGENTLINK_HUB`, `AGENTLINK_TOKEN`, `AGENTLINK_PORT` (hub),
`AGENTLINK_NAME`, `AGENTLINK_HOST` (the part after `@`).

## Development

```bash
npm test
```
