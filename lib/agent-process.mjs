// Find the agent program a command was started from, to notice when it is gone. Agents start
// commands through a shell, and that shell can outlive them, so look past shells.
import { execFile } from 'node:child_process'

const SHELLS = /^-?(ba|z|da|fi|c|tc|k|pw)?sh$|^(cmd|powershell)$/i

/** procs: Map(pid -> { ppid, name }). The nearest ancestor of pid that isn't a shell, or null. */
export function findAgent(procs, pid) {
  const seen = new Set()
  for (let p = procs.get(pid)?.ppid; p > 1 && procs.has(p) && !seen.has(p); p = procs.get(p).ppid) {
    seen.add(p)
    if (!SHELLS.test(procs.get(p).name)) return p
  }
  return null
}

function listProcesses() {
  const [cmd, args] = process.platform === 'win32'
    ? ['powershell.exe', ['-NoProfile', '-Command', 'Get-CimInstance Win32_Process | ForEach-Object { "$($_.ProcessId) $($_.ParentProcessId) $($_.Name)" }']]
    : ['ps', ['-A', '-o', 'pid=,ppid=,comm=']]
  return new Promise(resolve => execFile(cmd, args, { encoding: 'utf8', timeout: 15000, maxBuffer: 16 * 1024 * 1024, windowsHide: true }, (_err, stdout) => {
    const procs = new Map()
    for (const line of String(stdout).split('\n')) {
      const m = /^\s*(\d+)\s+(\d+)\s+(.+?)\s*$/.exec(line)
      if (m) procs.set(Number(m[1]), { ppid: Number(m[2]), name: m[3].split('/').pop().replace(/\.exe$/i, '') })
    }
    resolve(procs)
  }))
}

const alive = pid => {
  try { process.kill(pid, 0); return true } catch (err) { return err.code === 'EPERM' }
}

/** Returns a function that says whether the agent has gone. Always false until it has been found, or if it can't be. */
export function watchAgent() {
  let agent = null
  listProcesses().then(procs => { agent = findAgent(procs, process.pid) })
  return () => agent !== null && !alive(agent)
}
