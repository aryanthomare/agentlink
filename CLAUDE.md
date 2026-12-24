## Cross-machine notes
- Windows-only (do not run on macOS; add to "Needs PC check" instead): changes to the `win32` branches, namely starting `.cmd` programs through a shell in `lib/setup.mjs` (`runProgram`) and `lib/on-message.mjs` (`run`), and the PowerShell process list in `lib/agent-process.mjs`. Checking that a message wakes a Windows desktop session needs the PC.
- Linux-only: `node cli.mjs hub install` (`lib/service.mjs`). Its tests run anywhere; the real install needs systemd.
- GitHub only: `deploy/test-update.sh`. It removes the agentlink containers, so never run it on the server. A push to `main` deploys to the home server.
- Safe to run on macOS: everything else, including `npm test`, and `node cli.mjs hub`, `setup` and the session commands. No native modules or platform-only dependencies.
- Tests start child processes only through `testEnv()` in `test/helpers.mjs`, so they never touch the real `~/.agentlink`. `HOME` alone is ignored on Windows.
