// Wire protocol shared by the hub and all clients. See PROTOCOL.md.

export const PROTOCOL_VERSION = 1
export const DEFAULT_PORT = 7777
export const MAX_TEXT_BYTES = 32768
export const QUEUE_LIMIT = 100
export const CLOSE = { BAD_TOKEN: 4001, NAME_TAKEN: 4002, BAD_FRAME: 4003, HELLO_REQUIRED: 4004, NOT_JOINED: 4005, REPLACED: 4006, LEFT: 4007 }
export const ROLES = ['join', 'wait', 'command']
/** Reserved address: never an agent's name. */
export const EVERYONE = 'everyone'
export const ACK_RESULTS = ['delivered', 'queued', 'unknown_agent', 'ambiguous', 'too_large', 'not_saved']

export const agentId = (name, machine) => `${name}@${machine}`

const REQUIRED = {
  hello: ['token', 'name', 'machine', 'kind'],
  send: ['id', 'to', 'text'],
  list: [],
  status: ['summary'],
  received: ['id'],
  leave: [],
  history: [],
}
const OPTIONAL = {
  hello: ['summary', 'session', 'role'],
  send: ['reply_to'],
  list: [],
  status: [],
  received: [],
  leave: [],
  history: ['limit'],
}

/** Validate a client→hub frame. Unknown fields are ignored. */
export function parseFrame(raw) {
  let frame
  try {
    frame = JSON.parse(String(raw))
  } catch {
    return { ok: false, message: 'frame is not valid JSON' }
  }
  if (!frame || typeof frame !== 'object' || Array.isArray(frame)) {
    return { ok: false, message: 'frame must be a JSON object' }
  }
  // hasOwn: a type like "constructor" must not find an inherited property
  const required = Object.hasOwn(REQUIRED, frame.type) && REQUIRED[frame.type]
  if (!required) return { ok: false, message: `unknown frame type ${JSON.stringify(frame.type)}` }
  for (const key of required) {
    if (typeof frame[key] !== 'string') return { ok: false, message: `${frame.type}.${key} must be a string` }
  }
  for (const key of OPTIONAL[frame.type]) {
    if (frame[key] !== undefined && typeof frame[key] !== 'string') {
      return { ok: false, message: `${frame.type}.${key} must be a string` }
    }
  }
  if (frame.role !== undefined && frame.type === 'hello') {
    if (!ROLES.includes(frame.role)) return { ok: false, message: `unknown role ${JSON.stringify(frame.role)}` }
    if (!frame.session) return { ok: false, message: 'hello.role needs a session' }
  }
  return { ok: true, frame }
}
