// What the hub remembers across restarts: agents with their waiting messages, and recent history.
import { appendFileSync, closeSync, fsyncSync, mkdirSync, openSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

/** null when there is no such file. */
const read = path => {
  try { return readFileSync(path, 'utf8') } catch (err) {
    if (err.code === 'ENOENT') return null
    throw err
  }
}

/** Replace a file in one step, so a power cut leaves the old or the new one, never half. */
function replaceFile(path, text) {
  const fd = openSync(`${path}.tmp`, 'w', 0o600)
  try {
    writeFileSync(fd, text)
    fsyncSync(fd)
  } finally {
    closeSync(fd)
  }
  renameSync(`${path}.tmp`, path)
}

/**
 * { agents, savedAt } as last saved, save(agents), record(message), history(limit).
 * save and record throw when the disk write fails. Without a folder, everything stays in memory.
 */
export function openStore(dir, { historyLimit = 1000 } = {}) {
  const statePath = dir && join(dir, 'state.json')
  const historyPath = dir && join(dir, 'history.jsonl')
  let state = { agents: [], savedAt: Date.now() }
  let recent = []
  let lines = 0

  const compact = () => {
    recent = recent.slice(-historyLimit)
    lines = recent.length
    if (dir) replaceFile(historyPath, recent.map(m => JSON.stringify(m) + '\n').join(''))
  }

  if (dir) {
    mkdirSync(dir, { recursive: true, mode: 0o700 })
    const saved = read(statePath)
    if (saved !== null) {
      try {
        const parsed = JSON.parse(saved)
        if (!Array.isArray(parsed?.agents) || !Number.isFinite(parsed.savedAt)) throw new Error('it is incomplete')
        if (!parsed.agents.every(a => typeof a?.id === 'string' && Array.isArray(a.queue))) throw new Error('an agent in it is incomplete')
        state = parsed
      } catch (err) {
        const aside = `state.json.corrupt-${Date.now()}`
        renameSync(statePath, join(dir, aside))
        console.error(`agentlink: could not read the saved state (${err.message}). Starting empty; the old file is ${join(dir, aside)}`)
      }
    }
    for (const line of (read(historyPath) ?? '').split('\n')) {
      try { if (line) recent.push(JSON.parse(line)) } catch { /* cut off by a crash */ }
    }
    compact()
  }

  return {
    ...state,
    save(agents) {
      if (dir) replaceFile(statePath, JSON.stringify({ savedAt: Date.now(), agents }))
    },
    record(message) {
      recent.push(message)
      lines++
      if (lines > historyLimit * 2) return compact()
      if (dir) appendFileSync(historyPath, JSON.stringify(message) + '\n', { mode: 0o600 })
    },
    history: limit => recent.slice(-historyLimit).slice(-limit),
  }
}
