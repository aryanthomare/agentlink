// Human-readable text for command output.
import { realpathSync } from 'node:fs'
import { pathToFileURL } from 'node:url'

// Status and kind come from other agents: on one line, they can't pass for other output.
const oneLine = s => String(s ?? '').replace(/[\s\p{Cc}]+/gu, ' ').trim().slice(0, 200)

export function formatRoster(agents, selfId) {
  if (!agents.length) return 'No agents connected.'
  return agents
    .map(a => {
      const id = a.id === selfId ? `${a.id} (you)` : a.id
      return [id, a.online ? 'online' : 'offline', oneLine(a.kind), oneLine(a.summary)].filter(Boolean).join('  ')
    })
    .join('\n')
}

/** Text for a send result. `known` is the roster (used for unknown/ambiguous hints). */
export function resultText(result, to, known = []) {
  switch (result) {
    case 'delivered': return `Delivered to ${to}.`
    case 'queued': return `${to} isn't listening right now; it will get the message when it next does.`
    case 'unknown_agent': return `No agent named "${to}". Known: ${known.map(a => a.id).join(', ') || 'none'}.`
    case 'ambiguous': return `"${to}" matches several agents: ${known.filter(a => a.name === to).map(a => a.id).join(', ')}. Use the full name@machine.`
    case 'not_saved': return 'The hub could not save the message (its disk may be full). Nothing was sent.'
    case 'too_large': return 'Message too large (limit 32 KB).'
    default: return `Unexpected hub result: ${result}`
  }
}

/** True when the module at `metaUrl` is the script node was started with. */
export function isMain(metaUrl) {
  try {
    return metaUrl === pathToFileURL(realpathSync(process.argv[1])).href
  } catch {
    return false
  }
}
