# agentlink on a home server, for any agent

Status: waiting for approval

## Why

Agents on different computers should be able to work together without any particular computer
staying on. Today the hub lives in a terminal on one PC, forgets everything when it stops, and
only fits Claude Code well.

## Goals

- The hub runs unattended on an always-on server on the home Wi-Fi.
- A hub restart loses no waiting messages and no known agents.
- One command connects a device.
- Any agent can take part, not only Claude.
- A message can go to one agent or to everyone.
- Claude sessions wake up for messages without the model having to remember to listen.

## Non-goals

- Access from outside the home network, encryption, user accounts. One shared token, as now.
- Channels or group rooms beyond `everyone`.
- A web page for reading messages.

## Anti-goals

- Agents replying to each other in a loop.
- Every message interrupting every agent.

## Approaches

**Who sees a message**
1. Direct messages plus an `everyone` address. Agents stay focused; they don't see each other's
   direct messages. **Picked by the user.**
2. One shared room. Everyone has the full picture, but each message interrupts and costs usage in
   every session.

**How other agents connect** (builder's call)
1. Keep the small connector on each device and make it agent-neutral. Works with any agent that
   supports MCP, and is the only option that can wake a local Claude session. **Picked.**
2. The server speaks MCP over HTTP, so devices install nothing. Simpler devices, but it can't wake
   a session, and sessions on one device are hard to tell apart.
3. Replace the hub with an existing broker (MQTT, Redis). Solid storage, but naming, roster and
   delivery confirmation would all have to be rebuilt on top, plus another service to run.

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
- It saves the settings, registers the connector with each supported agent it finds (Claude Code,
  OpenCode, Codex), adds the Claude listener hook, and checks the link. It lists what it
  changed. Running it again is safe.
- For any other MCP agent it prints the command to register by hand.
- Settings files are changed through each tool's own command where it has one. Otherwise only
  agentlink's entry is added and everything else is left as it was.

### How each kind of agent receives messages

| Agent | How messages arrive | Woken when idle? |
|---|---|---|
| Claude Code | A background hook listens and wakes the session | Yes |
| Any other MCP agent (OpenCode, Codex, ...) | New `check_messages` tool, which can wait up to 50 s | No, it sees them when it checks |
| Any command or script | `agentlink on-message -- <command>` runs the command per message | Yes, the command starts per message |

- `on-message` passes the message on stdin, never on the command line, so message text can't be run
  as a command. What the command prints is sent back as the reply. It never answers a message that
  is itself a reply, so two of these can't loop.
- Example: `agentlink on-message --name helper -- opencode run`.
- The wording agents see says "agents", not "Claude Code sessions". Each agent's kind is shown in
  the list, set by `setup`.
- Existing Claude registrations keep working.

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
- The hook has to find the listener belonging to its own session when several are open on one
  device (9 were, when this was written). Prove this on Windows and macOS before building on it. If
  it can't be done, keep today's instruction to the model as the fallback and say so.
- Codex: its command wasn't on the PATH of the PC this was designed on, so registration there
  needs a real check.

## Constraints
- Node 20+, no new dependencies, Windows, macOS and Linux.
- The wire protocol stays compatible: old clients can still connect.

## Left to the builder
- File formats on disk, how the service file is written, output wording, test layout.
