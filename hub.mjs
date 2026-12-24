#!/usr/bin/env node
// agentlink hub: routes messages between agents, keeps the roster, queues for offline agents.
import { once } from 'node:events'
import { timingSafeEqual } from 'node:crypto'
import { homedir, networkInterfaces } from 'node:os'
import { join } from 'node:path'
import { WebSocketServer } from 'ws'
import { loadConfig, sanitize } from './lib/config.mjs'
import { isMain } from './lib/format.mjs'
import { openStore } from './lib/store.mjs'
import { CLOSE, DEFAULT_PORT, EVERYONE, MAX_TEXT_BYTES, QUEUE_LIMIT, agentId, parseFrame } from './lib/protocol.mjs'

const tokenMatches = (given, expected) => {
  const a = Buffer.from(String(given).trim())
  const b = Buffer.from(expected)
  return a.length === b.length && timingSafeEqual(a, b)
}

const HOUR = 3600000

/** dir: where agents, waiting messages and history are kept. Without it they are lost when the hub stops. */
export async function createHub({ token, port = DEFAULT_PORT, host = '0.0.0.0', pingMs = 20000, helloMs = 5000, holdMs = 120000, expireMs = 7 * 24 * HOUR, dir } = {}) {
  if (!token) throw new Error('createHub: token is required')
  /** id -> { id, name, kind, summary, online, since, ws, queue, inflight, session, joined, lastSeen } */
  const agents = new Map()
  const wss = new WebSocketServer({ port, host, maxPayload: 1024 * 1024 })
  await once(wss, 'listening') // before touching the files: a second hub fails here

  const store = openStore(dir)
  // Time the hub was off doesn't count as time an agent was away.
  const off = Date.now() - store.savedAt
  for (const { queue, online, ...saved } of store.agents) {
    agents.set(saved.id, { ...saved, lastSeen: online ? Date.now() : saved.lastSeen + off, online: false, ws: null, queue, inflight: new Map() })
  }
  let closed = false
  let savedAt = 0
  let saveTimer = null
  const saveNow = () => {
    clearTimeout(saveTimer)
    saveTimer = null
    store.save([...agents.values()].map(({ ws, inflight, queue, ...a }) => ({ ...a, queue: [...inflight.values(), ...queue] })))
    savedAt = Date.now()
  }
  const trySave = () => {
    try { saveNow() } catch (err) { console.error(`agentlink: could not save the hub's state: ${err.message}`) }
  }
  /** For changes that can wait a moment: a crash before this repeats a message at worst. */
  const saveSoon = () => {
    if (!closed) saveTimer ??= setTimeout(trySave, 50)
  }
  const forgetExpired = () => {
    let changed = false
    for (const a of agents.values()) {
      if (!isLive(a) && Date.now() - a.lastSeen > expireMs) changed = agents.delete(a.id)
    }
    return changed
  }

  const sendJson = (ws, obj) => {
    if (ws.readyState === ws.OPEN) ws.send(JSON.stringify(obj))
  }
  const reject = (ws, code, message, closeCode) => {
    sendJson(ws, { type: 'error', code, message })
    ws.close(closeCode, code)
  }
  const roster = () =>
    [...agents.values()]
      .sort((x, y) => (x.id < y.id ? -1 : x.id > y.id ? 1 : 0))
      .map(a => ({ id: a.id, name: a.name, kind: a.kind, summary: a.summary, online: isLive(a), since: a.since }))

  // A socket that has started closing can no longer receive; treat it as offline.
  const isLive = agent => agent.online && agent.ws?.readyState === agent.ws?.OPEN

  const resolve = to => {
    if (agents.has(to)) return { agent: agents.get(to) }
    const matches = [...agents.values()].filter(a => a.name === to)
    if (matches.length === 1) return { agent: matches[0] }
    return { result: matches.length ? 'ambiguous' : 'unknown_agent' }
  }

  const handleHello = (ws, frame) => {
    if (!tokenMatches(frame.token, token)) return reject(ws, 'bad_token', 'token does not match this hub', CLOSE.BAD_TOKEN)
    const name = sanitize(frame.name, 'agent')
    const id = agentId(name, sanitize(frame.machine, 'host'))
    const existing = agents.get(id)
    const { role } = frame
    if (role === 'wait' || role === 'command') {
      if (!existing?.joined || existing.session !== frame.session) {
        return reject(ws, 'not_joined', `${id} is not joined with this key`, CLOSE.NOT_JOINED)
      }
      ws.agent = existing
      existing.lastSeen = Date.now()
      if (role === 'wait') goOnline(existing, ws)
      sendJson(ws, { type: 'welcome', agent_id: id })
      if (role === 'wait') flush(existing)
      return
    }
    const sameSession = existing && typeof frame.session === 'string' && frame.session !== '' && frame.session === existing.session
    if (name === EVERYONE || (existing && !sameSession && inUse(existing))) {
      return reject(ws, 'name_taken', `${id} is already taken`, CLOSE.NAME_TAKEN)
    }
    const entry = existing ?? { id, name, queue: [], inflight: new Map(), online: false, ws: null, since: new Date().toISOString() }
    Object.assign(entry, {
      kind: frame.kind,
      session: typeof frame.session === 'string' ? frame.session : undefined,
      summary: frame.summary ?? entry.summary ?? '',
      joined: role === 'join',
      lastSeen: Date.now(),
    })
    agents.set(id, entry)
    ws.agent = entry
    if (role === 'join') trySave()
    else saveSoon()
    // Same client process reconnecting (e.g. after a Wi-Fi blip) before we noticed the old socket died.
    if (role !== 'join') goOnline(entry, ws)
    sendJson(ws, { type: 'welcome', agent_id: id })
    if (role !== 'join') flush(entry)
  }

  // A joined agent has no connection between two waits, so its name stays reserved for a while.
  const inUse = entry => isLive(entry) || (entry.joined && Date.now() - entry.lastSeen < holdMs)

  /** Make ws the connection that receives this agent's messages. */
  const goOnline = (entry, ws) => {
    const old = entry.ws
    requeueInflight(entry)
    Object.assign(entry, { online: true, since: new Date().toISOString(), ws })
    if (!old) return
    if (entry.joined) reject(old, 'replaced', 'a newer wait took over', CLOSE.REPLACED)
    else old.terminate()
  }
  const flush = entry => {
    for (const msg of entry.queue.splice(0)) deliver(entry, msg)
  }

  const handleLeave = ws => {
    const entry = ws.agent
    if (agents.get(entry.id) === entry) agents.delete(entry.id)
    trySave()
    sendJson(ws, { type: 'left' })
    if (entry.ws && entry.ws !== ws) reject(entry.ws, 'left', `${entry.id} left`, CLOSE.LEFT)
    ws.close()
  }

  // Delivered-but-unconfirmed messages go back to the front of the queue, oldest first.
  const requeueInflight = entry => {
    if (!entry.inflight.size) return
    entry.queue.unshift(...entry.inflight.values())
    entry.inflight.clear()
    if (entry.queue.length > QUEUE_LIMIT) entry.queue.splice(0, entry.queue.length - QUEUE_LIMIT)
  }
  const deliver = (entry, msg) => {
    entry.inflight.set(msg.id, msg)
    sendJson(entry.ws, msg)
  }

  /** Everyone the hub knows but the sender. A one-off terminal command (kind cli) that has ended won't read it. */
  const everyoneBut = sender => [...agents.values()].filter(a => a !== sender && (isLive(a) || a.kind !== 'cli'))

  const handleSend = (ws, frame) => {
    const ack = (result, extra) => sendJson(ws, { type: 'ack', id: frame.id, result, ...extra })
    if (Buffer.byteLength(frame.text, 'utf8') > MAX_TEXT_BYTES) return ack('too_large')
    const toAll = frame.to === EVERYONE
    const { agent, result } = toAll ? {} : resolve(frame.to)
    if (result) return ack(result)
    const recipients = toAll ? everyoneBut(ws.agent) : [agent]
    const live = recipients.filter(isLive)
    const away = recipients.filter(a => !isLive(a))
    const counts = toAll ? { counts: { delivered: live.length, queued: away.length } } : {}
    if (!recipients.length) return ack('unknown_agent', counts)
    const msg = {
      type: 'message',
      id: frame.id,
      from: ws.agent.id,
      to: toAll ? EVERYONE : agent.id,
      text: frame.text,
      ...(frame.reply_to ? { reply_to: frame.reply_to } : {}),
      sent_at: new Date().toISOString(),
    }
    // On disk before anyone hears of it: an ack means a hub restart won't lose the message.
    const before = away.map(a => a.queue)
    for (const a of live) a.inflight.set(msg.id, msg)
    for (const a of away) a.queue = [...a.queue, msg].slice(-QUEUE_LIMIT)
    try {
      saveNow()
    } catch (err) {
      console.error(`agentlink: could not save a message: ${err.message}`)
      for (const a of live) a.inflight.delete(msg.id)
      away.forEach((a, i) => { a.queue = before[i] })
      return ack('not_saved')
    }
    record(msg)
    for (const a of live) sendJson(a.ws, msg)
    ack(live.length ? 'delivered' : 'queued', counts)
  }
  const handleHistory = (ws, frame) => {
    const wanted = Number.parseInt(frame.limit, 10)
    const limit = Number.isNaN(wanted) ? 50 : Math.min(Math.max(wanted, 1), 1000)
    sendJson(ws, { type: 'history', messages: store.history(limit) })
  }
  const record = msg => {
    try { store.record(msg) } catch (err) { console.error(`agentlink: could not save history: ${err.message}`) }
  }

  wss.on('connection', ws => {
    ws.isAlive = true
    ws.on('pong', () => { ws.isAlive = true })
    const helloTimer = setTimeout(() => {
      if (!ws.agent) reject(ws, 'hello_required', 'send hello first', CLOSE.HELLO_REQUIRED)
    }, helloMs)

    ws.on('message', raw => {
      const parsed = parseFrame(raw)
      if (!parsed.ok) return reject(ws, 'bad_frame', parsed.message, CLOSE.BAD_FRAME)
      const { frame } = parsed
      if (!ws.agent) {
        if (frame.type !== 'hello') return reject(ws, 'hello_required', 'send hello first', CLOSE.HELLO_REQUIRED)
        clearTimeout(helloTimer)
        return handleHello(ws, frame)
      }
      switch (frame.type) {
        case 'send': return handleSend(ws, frame)
        case 'list': return sendJson(ws, { type: 'roster', agents: roster() })
        case 'status': ws.agent.summary = frame.summary; return saveSoon()
        case 'received': ws.agent.inflight.delete(frame.id); return saveSoon()
        case 'leave': return handleLeave(ws)
        case 'history': return handleHistory(ws, frame)
        default: return reject(ws, 'bad_frame', 'already said hello', CLOSE.BAD_FRAME)
      }
    })

    ws.on('close', () => {
      clearTimeout(helloTimer)
      const entry = ws.agent
      if (entry) {
        entry.lastSeen = Date.now()
        saveSoon()
      }
      if (entry && entry.ws === ws) {
        entry.online = false
        entry.ws = null
        entry.since = new Date().toISOString()
        requeueInflight(entry)
      }
    })
    ws.on('error', () => {})
  })

  if (forgetExpired()) trySave()
  const pinger = setInterval(() => {
    if (forgetExpired() || Date.now() - savedAt > HOUR) trySave()
    for (const ws of wss.clients) {
      if (!ws.isAlive) { ws.terminate(); continue }
      ws.isAlive = false
      ws.ping()
    }
  }, pingMs)

  return {
    port: wss.address().port,
    async close() {
      clearInterval(pinger)
      closed = true
      trySave()
      for (const ws of wss.clients) ws.terminate()
      await new Promise(r => wss.close(() => r()))
    },
  }
}

export function lanUrls(port) {
  return Object.values(networkInterfaces())
    .flat()
    .filter(i => i && i.family === 'IPv4' && !i.internal)
    .map(i => `ws://${i.address}:${port}`)
}

export async function runHub() {
  const config = loadConfig()
  const hub = await createHub({ token: config.token, port: config.port, dir: join(homedir(), '.agentlink', 'hub') })
  console.error(`agentlink hub listening on :${hub.port}`)
  for (const url of lanUrls(hub.port)) console.error(`  reachable at ${url}`)
  const stop = async () => { await hub.close(); process.exit(0) }
  process.on('SIGINT', stop)
  process.on('SIGTERM', stop)
  return hub
}

if (isMain(import.meta.url)) {
  runHub().catch(err => {
    console.error(err.message)
    process.exit(1)
  })
}
