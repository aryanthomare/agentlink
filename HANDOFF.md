# Handoff

From DESKTOP-QBOQ1EC (Windows 11), account A, at 2026-12-05 18:05 EST. Base branch: main.

## State
- agentlink is installed and configured on the Windows PC at `C:\Users\Aryan\agentlink` (a separate clone at 65c5099, not this OneDrive repo). The `agentlink` MCP server is registered at user scope, and new Windows sessions load it.
- **The hub on the Mac (192.168.2.237:7777) is down.** The Mac answers ping, but port 7777 refuses connections (last checked 2026-12-05 18:04). Nothing can be sent between machines until it's restarted.
- In the Windows desktop app, messages don't wake sessions: no `cli.mjs wait` process was running, even though each session's `channel.mjs` and its named pipe were up.
- This repo now has `.gitattributes` (LF; `.bat`, `.cmd` and `.ps1` use CRLF) and a `CLAUDE.md` with cross-machine notes.

## Done this session
- Set up agentlink on Windows: cloned it, ran `npm install`, ran `init`, and confirmed `list` reached the hub (before it went down).
- First Windows test run found the `.sock` path bug in the inbox tests. It's already fixed on main (c4edfa3).
- Diagnosed the desktop-app wake problem. On Windows, the three sessions' `channel.mjs` processes (PIDs 60760, 45140, 19112) each had a matching `\\.\pipe\agentlink-<pid>` pipe, but no `wait` process was running.
- Ran `/handoff-init`: added `.gitattributes`, added `.venv`, `build` and `dist` to `.gitignore`, added `CLAUDE.md`, and moved that commit on top of origin/main (0a890f5).
- Ran the tests that need no dependencies on Windows. That found two more Windows-only test problems (see Next steps).

## Next steps
1. Restart the hub on the Mac (`node cli.mjs hub` in the repo; don't re-run `init`, so the token stays the same). Then check `node cli.mjs list` on the Mac.
2. Keep the hub running after its terminal closes, for example with a launchd agent or `nohup`. Write down how in README "Set up the hub PC".
3. `test/config.test.mjs:49` ("initConfig creates once") checks that the file mode is `0o600`. Windows always reports `0o666`, so skip just that assertion on `win32`. (Windows-only; see Needs PC check.)
4. `npm test` on Windows fails with "Could not find '...\test\*.test.mjs'". Quote the glob in the package.json `test` script (`node --test --test-timeout=20000 "test/*.test.mjs"`) so Node expands it on every OS. Run `npm test` on the Mac afterwards to make sure it still works there.
5. Find out why desktop sessions don't keep `wait` running: re-read `buildDesktopInstructions` in `channel.mjs`. One possibility is that the desktop app ends background commands when a turn finishes.

## Decisions and why
- Moved the handoff-init commit on top of origin/main instead of merging, so the Mac's pickup needs no merge. Only `.gitattributes`, `.gitignore` and `CLAUDE.md` changed.
- `git add --renormalize .` was run and changed nothing, because the index was already all LF.
- The Windows install lives in `C:\Users\Aryan\agentlink` (at 65c5099), as the setup instructions said, not in this OneDrive repo. Remember to update that copy too.

## Open questions
- Is `athomaremac` a registered agentlink name? This couldn't be checked while the hub is down.
- Should the hub run as a launchd service on the Mac?
- Does the Windows desktop app allow a long-running background `wait` at all, or does agentlink need another way to wake those sessions?

## Needs PC check
- None changed this session. Next steps 3 (config test skip on win32) and 4 (npm test glob) are Windows-only: if they're done on the Mac, run `npm test` on the PC afterwards.

## Gotchas
- This OneDrive repo has no `node_modules`. Run `npm install` before testing here.
- If the PC install at `C:\Users\Aryan\agentlink` is updated with `git pull`, it needs `npm install` again if dependencies changed.
- On Windows, Claude Code's auto mode blocked `curl` + clone of code from the Mac ("Code from External") and `claude mcp add` ("Self-Modification"). The user ran or approved those by hand.
