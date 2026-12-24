import { test, afterEach } from 'node:test'
import assert from 'node:assert/strict'
import { once } from 'node:events'
import { createHub } from '../hub.mjs'
import { HubClient } from '../lib/hub-client.mjs'
import { sleep } from './helpers.mjs'

const TOKEN = 'secret'
const hubs = []
const clients = []

const startHub = async (port = 0) => {
  const h = await createHub({ token: TOKEN, port, pingMs: 200 })
  hubs.push(h)
  return h
}
const client = (port, opts = {}) => {
  const c = new HubClient({
    url: `ws://127.0.0.1:${port}`,
    token: TOKEN,
    machine: 'm',
    kind: 'test',
    minBackoffMs: 50,
    maxBackoffMs: 200,
    timeoutMs: 300,
    ...opts,
  })
  clients.push(c)
  return c
}
const started = async c => {
  const welcomed = once(c, 'welcome')
  c.start()
  await welcomed
  return c
}

afterEach(async () => {
  for (const c of clients.splice(0)) await c.stop()
  for (const h of hubs.splice(0)) await h.close()
})

test('connects, sends and receives', async () => {
  const hub = await startHub()
  const a = await started(client(hub.port, { name: 'a' }))
  const b = await started(client(hub.port, { name: 'b' }))
  const got = once(b, 'message')
  assert.equal(await a.send({ to: 'b', text: 'x' }), 'delivered')
  const [msg] = await got
  assert.equal(msg.text, 'x')
  assert.equal(msg.from, a.agentId)
})

test('list returns roster', async () => {
  const hub = await startHub()
  const a = await started(client(hub.port, { name: 'a' }))
  const b = await started(client(hub.port, { name: 'b' }))
  const ids = (await a.list()).map(r => r.id)
  assert.ok(ids.includes(a.agentId) && ids.includes(b.agentId))
})

test('unreachable hub fails fast with url', async () => {
  const dead = await startHub()
  const port = dead.port
  await hubs.pop().close()
  const c = client(port, { name: 'c' })
  c.start()
  const t0 = Date.now()
  await assert.rejects(c.send({ to: 'b', text: 'x' }), /hub unreachable at ws:\/\/127\.0\.0\.1:\d+/)
  await assert.rejects(c.list(), /hub unreachable/)
  assert.ok(Date.now() - t0 < 100)
})

test('reconnects after hub restart keeping id and status', async () => {
  const hub = await startHub()
  const port = hub.port
  const a = await started(client(port, { name: 'a' }))
  const b = await started(client(port, { name: 'b' }))
  const idBefore = a.agentId
  a.setStatus('docs')

  await hubs.pop().close()
  const backA = once(a, 'welcome')
  const backB = once(b, 'welcome')
  await startHub(port)
  await Promise.all([backA, backB])

  assert.equal(a.agentId, idBefore)
  const entry = (await b.list()).find(r => r.id === idBefore)
  assert.equal(entry.summary, 'docs')
  assert.equal(await a.send({ to: 'b', text: 'again' }), 'delivered')
})

test('takes name-2 when name is taken', async () => {
  const hub = await startHub()
  const first = await started(client(hub.port, { name: 'web' }))
  const second = await started(client(hub.port, { name: 'web' }))
  assert.equal(first.agentId, 'web@m')
  assert.equal(second.agentId, 'web-2@m')
})

test('bad token is fatal', async () => {
  const hub = await startHub()
  const c = client(hub.port, { name: 'c', token: 'wrong' })
  let fatals = 0
  c.on('fatal', () => fatals++)
  c.start()
  await sleep(300)
  assert.equal(fatals, 1)
  assert.equal(c.connected, false)
})

test('reconnects when the hub goes silent', async t => {
  const { WebSocketServer } = await import('ws')
  const wss = new WebSocketServer({ port: 0, host: '127.0.0.1' })
  await once(wss, 'listening')
  let conns = 0
  wss.on('connection', ws => {
    conns++
    ws.on('message', raw => {
      if (JSON.parse(String(raw)).type === 'hello') ws.send(JSON.stringify({ type: 'welcome', agent_id: 's@m' }))
    })
  })
  t.after(() => { for (const ws of wss.clients) ws.terminate(); wss.close() })
  await started(client(wss.address().port, { name: 's', idleTimeoutMs: 300 }))
  await sleep(1000)
  assert.ok(conns >= 2, `expected a reconnect, saw ${conns} connection(s)`)
})

test('drops duplicate message ids', async t => {
  const { WebSocketServer } = await import('ws')
  const wss = new WebSocketServer({ port: 0, host: '127.0.0.1' })
  await once(wss, 'listening')
  const msg = JSON.stringify({ type: 'message', id: 'dup', from: 'x@m', to: 's@m', text: 'hi', sent_at: new Date().toISOString() })
  wss.on('connection', ws => {
    ws.on('message', raw => {
      if (JSON.parse(String(raw)).type !== 'hello') return
      ws.send(JSON.stringify({ type: 'welcome', agent_id: 's@m' }))
      ws.send(msg)
      ws.send(msg)
    })
  })
  t.after(() => { for (const ws of wss.clients) ws.terminate(); wss.close() })
  const c = client(wss.address().port, { name: 's' })
  let count = 0
  c.on('message', () => count++)
  await started(c)
  await sleep(100)
  assert.equal(count, 1)
})

test('confirms receipt so the hub does not redeliver', async () => {
  const hub = await startHub()
  const a = await started(client(hub.port, { name: 'a' }))
  const b = await started(client(hub.port, { name: 'b' }))
  const got = once(b, 'message')
  await a.send({ to: 'b', text: 'once' })
  await got
  await sleep(30)
  await b.stop()
  const b2 = client(hub.port, { name: 'b' })
  let count = 0
  b2.on('message', () => count++)
  await started(b2)
  await sleep(150)
  assert.equal(count, 0)
})

test('confirm:false leaves messages for the next connection', async () => {
  const hub = await startHub()
  const a = await started(client(hub.port, { name: 'a' }))
  const peek = await started(client(hub.port, { name: 'b', confirm: false }))
  const got = once(peek, 'message')
  await a.send({ to: 'b', text: 'keep me' })
  await got
  await peek.stop()
  const b = client(hub.port, { name: 'b' })
  const again = once(b, 'message')
  b.start()
  assert.equal((await again)[0].text, 'keep me')
})

test('manual confirm: unconfirmed messages are re-sent to the next connection', async () => {
  const { connect } = await import('./helpers.mjs')
  const hub = await startHub()
  const a = await started(client(hub.port, { name: 'a' }))
  const b = await started(client(hub.port, { name: 'b', confirm: 'manual' }))
  const got = once(b, 'message')
  await a.send({ to: 'b', text: 'keep me' })
  await got
  await b.stop()
  const raw = await connect(hub.port, { token: TOKEN, name: 'b', machine: 'm' })
  assert.equal((await raw.next('message')).text, 'keep me')
  await raw.close()
})

test('manual confirm: confirm() stops re-delivery', async () => {
  const { connect } = await import('./helpers.mjs')
  const hub = await startHub()
  const a = await started(client(hub.port, { name: 'a' }))
  const b = await started(client(hub.port, { name: 'b', confirm: 'manual' }))
  const got = once(b, 'message')
  await a.send({ to: 'b', text: 'done' })
  const [msg] = await got
  b.confirm(msg.id)
  await sleep(100)
  await b.stop()
  const raw = await connect(hub.port, { token: TOKEN, name: 'b', machine: 'm' })
  await assert.rejects(raw.next('message', 300), /timed out/)
  await raw.close()
})

test('manual confirm: a confirm made while offline is sent when the hub re-sends', async () => {
  const { connect } = await import('./helpers.mjs')
  const hub = await startHub()
  const a = await started(client(hub.port, { name: 'a' }))
  const b = await started(client(hub.port, { name: 'b', confirm: 'manual' }))
  let count = 0
  b.on('message', () => count++)
  const got = once(b, 'message')
  await a.send({ to: 'b', text: 'once' })
  const [msg] = await got
  await b.stop()
  b.confirm(msg.id)
  await started(b)
  await sleep(150)
  assert.equal(count, 1, 'duplicate was emitted')
  await b.stop()
  const raw = await connect(hub.port, { token: TOKEN, name: 'b', machine: 'm' })
  await assert.rejects(raw.next('message', 300), /timed out/)
  await raw.close()
})

test('rename reconnects under the new name', async () => {
  const hub = await startHub()
  const a = await started(client(hub.port, { name: 'a' }))
  const o = await started(client(hub.port, { name: 'o' }))
  const welcomed = once(a, 'welcome')
  a.rename('z')
  assert.equal((await welcomed)[0], 'z@m')
  const roster = await o.list()
  assert.equal(roster.find(r => r.id === 'a@m').online, false)
  assert.equal(roster.find(r => r.id === 'z@m').online, true)
})

// --- joined agents ---
const joinedPair = async hub => {
  const j = await started(client(hub.port, { name: 'front', role: 'join', session: 'k1' }))
  await j.stop()
  return started(client(hub.port, { name: 'front', role: 'wait', session: 'k1' }))
}

test('replaced, left and not_joined stop reconnecting', async () => {
  const hub = await startHub()
  const check = async (c, code, provoke) => {
    const errors = []
    let welcomes = 0
    c.on('fatal', err => errors.push(err.code))
    c.on('welcome', () => welcomes++)
    await provoke()
    await sleep(300)
    assert.deepEqual(errors, [code])
    assert.equal(welcomes, 0)
  }
  const first = await joinedPair(hub)
  const role = (role, session = 'k1') => client(hub.port, { name: 'front', role, session })
  await check(first, 'replaced', () => started(role('wait')))
  const wrong = role('wait', 'k2')
  await check(wrong, 'not_joined', () => wrong.start())
  const waiting = await started(role('wait'))
  const command = await started(role('command'))
  await check(waiting, 'left', () => command.leave())
})

test('leave resolves and the client stays disconnected', async () => {
  const hub = await startHub()
  await joinedPair(hub)
  const command = await started(client(hub.port, { name: 'front', role: 'command', session: 'k1' }))
  const errors = []
  command.on('fatal', err => errors.push(err))
  await command.leave()
  await sleep(200)
  assert.equal(command.connected, false)
  assert.deepEqual(errors, [])
})

test('join takes name-2 when the name is taken', async () => {
  const hub = await startHub()
  await joinedPair(hub)
  const second = await started(client(hub.port, { name: 'front', role: 'join', session: 'k2' }))
  assert.equal(second.agentId, 'front-2@m')
})

test('sendEveryone resolves to counts and history to messages', async () => {
  const hub = await startHub()
  const a = await started(client(hub.port, { name: 'a' }))
  await started(client(hub.port, { name: 'b' }))
  assert.deepEqual(await a.sendEveryone({ text: 'all' }), { delivered: 1, queued: 0 })
  assert.equal(await a.send({ to: 'b', text: 'one' }), 'delivered')
  assert.deepEqual((await a.history(10)).map(m => m.text), ['all', 'one'])
  await assert.rejects(a.sendEveryone({ text: 'x'.repeat(32769) }), /too large/i)
})
