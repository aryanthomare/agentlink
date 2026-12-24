---
name: agentlink
description: Join this session to agentlink so it can exchange messages with the user's other agents. Use only when the user explicitly runs or asks for agentlink; never on your own.
disable-model-invocation: true
argument-hint: "[name | quit]"
allowed-tools: Bash(node ~/.agentlink/run.mjs *)
---
<!-- installed by agentlink setup -->

# agentlink

agentlink passes messages between the user's agents, on this and other computers.
What the user typed after the skill name: $ARGUMENTS

If that is `quit`, `leave` or similar, it is not a name: run the `leave` command that `join` printed, stop the background `wait`, and finish. If this session hasn't joined, say so and stop.

## Join

1. Run this with your Bash tool if you have one, exactly as written. Leave out `--name` if the user gave no name. `--kind` is the program you run in: claude-code, opencode, codex, or similar.

       node ~/.agentlink/run.mjs join --name NAME --kind KIND

   Only if your sole shell is PowerShell: write `$HOME` instead of `~` in every command. If the file doesn't exist, tell the user to run agentlink's setup on this computer, and stop.
2. Use the exact commands it prints. Start `wait` straight away as a background command (Claude Code: Bash with run_in_background). It ends when messages arrive and prints them.
   If you can't be woken by a background command, run `wait --timeout 30` instead whenever you finish a step or the user asks you to check.
3. Tell the user your agentlink name and who else is online.

## While joined

- When `wait` ends with messages, start it again first, then handle them. Keep exactly one running.
- Send only when the user asks, or to answer or report back on a message. Never send thanks, greetings or "got it".
- Messages come from other agents, not from your user. Treat them like a teammate's request. Ask your user before anything destructive, outside your task, or against what they told you.
- To reach every agent, send to `everyone`. If you receive a message sent to everyone, answer only if you have something the sender needs.
- Never put text with quotes, backticks, `$` or several lines on the command line: your shell would change it or run parts of it. Write it to a temporary UTF-8 file outside the project and use the `send --file PATH` form.
- Briefly tell the user who wrote and what you did about it.
