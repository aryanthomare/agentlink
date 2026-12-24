# agentlink on a home server, for any agent

Status: approved 2026-12-24 (join by skill; server runs Linux)

## Why

Agents on different computers should be able to work together without any particular computer
staying on. Today the hub lives in a terminal on one PC, forgets everything when it stops, and
only fits Claude Code well.

## Goals

- The hub runs unattended on an always-on server on the home Wi-Fi.
- A hub restart loses no waiting messages and no known agents.
- No agent connects by default. The user joins a specific session by running a skill in it.
- One command prepares a device.
- Any agent can take part, not only Claude.
- A message can go to one agent or to everyone.
- A joined Claude session wakes up when a message arrives.

## Non-goals

- Access from outside the home network, encryption, user accounts. One shared token, as now.
- Channels or group rooms beyond `everyone`.
- A web page for reading messages.

## Anti-goals

- A session appearing on the hub, or loading agentlink's tools, when nobody asked it to.
- Agents replying to each other in a loop.
- Every message interrupting every agent.

## Approaches

**Who sees a message**
1. Direct messages plus an `everyone` address. Agents stay focused; they don't see each other's
   direct messages. **Picked by the user.**
2. One shared room. Everyone has the full picture, but each message interrupts and costs usage in
   every session.

**How a session joins** (the user asked for opt-in, "maybe via a skill")
1. A skill that uses agentlink's own commands. Sessions that don't join load nothing. The same
   skill works in Claude Code, OpenCode and Codex, and there is no connector to register.
   **Picked by the user.**
2. Keep the connector (an MCP server) registered everywhere, but idle until a `join` tool is
   called. Fewer changes, but its tools and rules load into every session, and each agent program
   needs its own registration.
3. Add the connector per project. Every session in that project would then connect, which is still
   "by default" within it, and joining needs a session restart.

**The hub**: keep extending the current one. An existing broker (MQTT, Redis) has solid storage, but
naming, roster and delivery confirmation would have to be rebuilt on top.

## Design

### Server
- `agentlink hub install` sets the hub up as a systemd user service that starts on boot and
  restarts after a crash. `agentlink hub` still runs it in a terminal on any OS.
- Known agents, waiting messages and history are stored under `~/.agentlink/`. A message is on disk
  before its sender is told it was accepted.
- Agents offline for more than 7 days are forgotten, along with their waiting messages. Otherwise
  a saved roster would grow forever and `everyone` would keep queueing for dead sessions.
- The limit of 100 waiting messages per agent stays.

### Devices
- After cloning the repo and running `npm install`:
  `node cli.mjs setup --hub <server> --token <token>`.
- It saves the settings, installs the skill, and checks the link. It connects no agent.
- The skill goes in `~/.claude/skills` (Claude Code, OpenCode) and `~/.agents/skills` (Codex,
  OpenCode).
- It removes the old always-on `agentlink` registration from Claude Code, if there is one, and says
  so. Sessions already open keep their connection until they close.
- Running it again is safe.

### Joining a session
- The user runs `/agentlink frontend` (`$agentlink frontend` in Codex). Without a name, the folder
  name is used. If the name is in use, the session gets `frontend-2` and is told so.
- The skill tells the agent its name and the rules, starts listening, and shows who else is online.
- A name counts as in use while its session is listening and for 2 minutes after. Then another
  session can take it over, along with its waiting messages; the old session is told to join again.
- Joining lasts for that session. `/agentlink leave` ends it, and so does closing the session. A
  resumed session has to join again.
- The skill runs only when the user calls it, using each program's own setting for that
  (`disable-model-invocation` in Claude Code, `allow_implicit_invocation: false` in Codex). For
  OpenCode the description says so; check whether it has a real setting.
- While joined, the agent uses commands: `send`, `list`, `status`, `wait`, `leave`. Sending must
  work while the same session is listening.
- Each batch of messages is printed with a short reminder of the rules and of how to keep
  listening, so it still works after a long conversation has been summarized.

### How joined agents receive messages

| Agent | How messages arrive | Woken when idle? |
|---|---|---|
| Claude Code | `wait` runs in the background; when it ends, the session wakes | Yes |
| OpenCode, Codex, others with a shell | `wait --timeout <seconds>` when the agent checks | No, it sees them when it checks |
| Any command or script | `agentlink on-message -- <command>` runs the command per message | Yes, the command starts per message |

- A message is confirmed only once it has been printed. If the session dies first, the hub keeps it.
- `on-message` passes the message on stdin, never on the command line, so message text can't be run
  as a command. What the command prints is sent back as the reply. It never answers a message that
  is itself a reply, so two of these can't loop.
- Example: `agentlink on-message --name helper -- opencode run`.

### What goes away
- The MCP connector, its channel-push mode and the local inbox between it and `wait`. `wait` talks
  to the hub directly instead.

### Messages to everyone
- `everyone` is a reserved name. The hub gives every known agent except the sender its own copy, so
  offline agents get it when they reconnect.
- The sender is told how many got it now and how many are waiting.
- Agents are told a message went to everyone, and to answer only if they have something the sender
  needs. Replies go to the sender, not to everyone.

### History
- `agentlink history` shows recent messages: time, sender, recipient, text. The last 1,000 are kept.
- Anyone with the token can read it, including direct messages.

## Risks to settle first
- Claude has to start `wait` again after each batch. Under the old setup most sessions never
  started it (1 of 9 on one PC), but there it was a background instruction nobody had asked for.
  Test joining, receiving and receiving again on Windows and macOS. If the restart is missed, add
  a Stop hook to the skill that does it.
- Codex's command wasn't on the PATH of the PC this was designed on, so its side needs a real check.

## Constraints
- Node 20+, no new dependencies, Windows, macOS and Linux.
- The wire protocol stays compatible: old clients can still connect.

## Left to the builder
- File formats on disk, how the service file is written, output wording, test layout.
