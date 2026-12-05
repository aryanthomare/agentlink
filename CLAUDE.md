## Cross-machine notes
- Windows-only (do not run on macOS; add to "Needs PC check" instead): changes to the `win32` branches, namely the named-pipe inbox path in `lib/inbox.mjs` (`inboxPath`, `isPipe`), the PowerShell parent-process lookup in `channel.mjs` (`process.platform === 'win32'`), and the Windows/PowerShell setup steps in `README.md`. Checking that `agentlink wait` wakes a Windows desktop session needs the PC.
- Safe to run on macOS: everything else, including `npm test` (all of `test/*.test.mjs`), `node cli.mjs hub|list|send|wait`, and `channel.mjs`. No native modules or Windows-only dependencies.
- Known Windows test bug: `tmpPath` in `test/inbox.test.mjs` passes a `.sock` file path, which Windows can't listen on, so 5 inbox tests fail on the PC only. They pass on macOS.
