import { test, beforeEach, afterEach } from 'node:test'
import assert from 'node:assert/strict'
import { createHub } from '../hub.mjs'
import { open, connect, sleep } from './helpers.mjs'

const TOKEN = 'secret'
let hub
const conns = []
const join = async opts => {
  const c = await connect(hub.port, { token: TOKEN, ...opts })
  conns.push(c)
  return c
}
const raw = async () => {
  const c = open(hub.port)
  await c.opened
  conns.push(c)
  return c
}

beforeEach(async () => {
  hub = await createHub({ token: TOKEN, port: 0, pingMs: 200, helloMs: 200, holdMs: 100 })
})
afterEach(async () => {
  for (const c of conns.splice(0)) c.ws.terminate()
  await hub.close()
})

test('rejects bad token', async () => {
  const c = await raw()
  c.sendFrame({ type: 'hello', v: 1, token: 'nope', name: 'a', machine: 'm', kind: 'test' })
  const err = await c.next('error')
  assert.equal(err.code, 'bad_token')
  assert.equal((await c.closed).code, 4001)
})

test('rejects frames before hello', async () => {
  const c = await raw()
  c.sendFrame({ type: 'list' })
  assert.equal((await c.next('error')).code, 'hello_required')
  assert.equal((await c.closed).code, 4004)

  const silent = await raw()
  assert.equal((await silent.closed).code, 4004)
})

test('welcome gives agent id', async () => {
  const b = await join({ name: 'api', machine: 'pc-b' })
  assert.equal(b.welcome.agent_id, 'api@pc-b')
})

test('rejects duplicate online id', async () => {
  const first = await join({ name: 'api', machine: 'pc-b' })
  const dup = await raw()
  dup.sendFrame({ type: 'hello', v: 1, token: TOKEN, name: 'api', machine: 'pc-b', kind: 'test' })
  assert.equal((await dup.next('error')).code, 'name_taken')
  assert.equal((await dup.closed).code, 4002)
  assert.equal(first.ws.readyState, first.ws.OPEN)
})

test('same session takes over a stale connection', async () => {
  const hello = { type: 'hello', v: 1, token: TOKEN, name: 'api', machine: 'pc-b', kind: 'test', session: 's1' }
  const stale = await raw()
  stale.sendFrame(hello)
  await stale.next('welcome')
  const fresh = await raw()
  fresh.sendFrame(hello)
  assert.equal((await fresh.next('welcome')).agent_id, 'api@pc-b')
  await stale.closed

  const a = await join({ name: 'front' })
  a.sendFrame({ type: 'send', id: 's', to: 'api', text: 'x' })
  assert.equal((await a.next('ack')).result, 'delivered')
  assert.equal((await fresh.next('message')).id, 's')
})

test('delivers by bare name and acks', async () => {
  const a = await join({ name: 'front' })
  const b = await join({ name: 'api', machine: 'pc-b' })
  a.sendFrame({ type: 'send', id: 'm1', to: 'api', text: 'hi', reply_to: 'm0' })
  assert.deepEqual(await a.next('ack'), { type: 'ack', id: 'm1', result: 'delivered' })
  const msg = await b.next('message')
  assert.equal(msg.id, 'm1')
  assert.equal(msg.from, 'front@test')
  assert.equal(msg.to, 'api@pc-b')
  assert.equal(msg.text, 'hi')
  assert.equal(msg.reply_to, 'm0')
  assert.ok(!Number.isNaN(Date.parse(msg.sent_at)))
})

test('unknown and ambiguous', async () => {
  const a = await join({ name: 'front' })
  await join({ name: 'api', machine: 'pc-a' })
  await join({ name: 'api', machine: 'pc-b' })
  a.sendFrame({ type: 'send', id: 'u', to: 'ghost', text: 'x' })
  assert.equal((await a.next('ack')).result, 'unknown_agent')
  a.sendFrame({ type: 'send', id: 'v', to: 'api', text: 'x' })
  assert.equal((await a.next('ack')).result, 'ambiguous')
  a.sendFrame({ type: 'send', id: 'w', to: 'api@pc-a', text: 'x' })
  assert.equal((await a.next('ack')).result, 'delivered')
})

test('queues for offline agent and flushes in order', async () => {
  const a = await join({ name: 'front' })
  const b = await join({ name: 'api' })
  await b.close()
  a.sendFrame({ type: 'send', id: 'q1', to: 'api', text: 'one' })
  assert.equal((await a.next('ack')).result, 'queued')
  a.sendFrame({ type: 'send', id: 'q2', to: 'api', text: 'two' })
  assert.equal((await a.next('ack')).result, 'queued')

  const b2 = await join({ name: 'api' })
  assert.equal((await b2.next('message')).id, 'q1')
  assert.equal((await b2.next('message')).id, 'q2')
})

test('queue drops oldest past 100', async () => {
  const a = await join({ name: 'front' })
  const b = await join({ name: 'api' })
  await b.close()
  for (let i = 0; i < 101; i++) a.sendFrame({ type: 'send', id: `q${i}`, to: 'api', text: String(i) })
  for (let i = 0; i < 101; i++) await a.next('ack')

  const b2 = await join({ name: 'api' })
  const got = []
  for (let i = 0; i < 100; i++) got.push((await b2.next('message')).id)
  assert.equal(got[0], 'q1')
  assert.equal(got[99], 'q100')
  await sleep(50)
  assert.equal(b2.buffer.filter(f => f.type === 'message').length, 0)
})

test('roster shows online state and summary', async () => {
  const a = await join({ name: 'front' })
  const b = await join({ name: 'api', machine: 'pc-b', summary: 'auth work' })
  b.sendFrame({ type: 'status', summary: 'tests' })
  await sleep(20)
  a.sendFrame({ type: 'list' })
  const { agents } = await a.next('roster')
  assert.deepEqual(agents.map(x => x.id), ['api@pc-b', 'front@test'])
  const api = agents[0]
  assert.equal(api.kind, 'test')
  assert.equal(api.summary, 'tests')
  assert.equal(api.online, true)
  assert.equal(api.name, 'api')

  await b.close()
  a.sendFrame({ type: 'list' })
  const after = await a.next('roster')
  assert.equal(after.agents.find(x => x.id === 'api@pc-b').online, false)
})

test('text round-trips and cap counts bytes', async () => {
  const a = await join({ name: 'front' })
  const b = await join({ name: 'api' })
  const fancy = 'line1\nline2 🚀 ünïcode'
  a.sendFrame({ type: 'send', id: 't1', to: 'api', text: fancy })
  await a.next('ack')
  assert.equal((await b.next('message')).text, fancy)

  a.sendFrame({ type: 'send', id: 't2', to: 'api', text: 'é'.repeat(16400) })
  assert.equal((await a.next('ack')).result, 'too_large')

  a.sendFrame({ type: 'send', id: 't3', to: 'api', text: 'a'.repeat(32768) })
  assert.equal((await a.next('ack')).result, 'delivered')
  assert.equal((await b.next('message')).id, 't3')
})

test('malformed frame closes', async () => {
  const a = await join({ name: 'front' })
  a.sendFrame('not json')
  assert.equal((await a.next('error')).code, 'bad_frame')
  assert.equal((await a.closed).code, 4003)
})

test('dead peer marked offline', async () => {
  const a = await join({ name: 'front' })
  const b = await join({ name: 'api' })
  b.ws._socket.pause()
  await sleep(600)
  a.sendFrame({ type: 'list' })
  const { agents } = await a.next('roster')
  assert.equal(agents.find(x => x.id === 'api@test').online, false)
})

test('unconfirmed messages are redelivered after an abrupt disconnect', async () => {
  const a = await join({ name: 'front' })
  const b = await join({ name: 'api' })
  a.sendFrame({ type: 'send', id: 'r1', to: 'api', text: 'x' })
  assert.equal((await a.next('ack')).result, 'delivered')
  await b.next('message')
  b.ws.terminate()
  await b.closed
  await sleep(50)
  const b2 = await join({ name: 'api' })
  assert.equal((await b2.next('message')).id, 'r1')
})

test('confirmed messages are not redelivered', async () => {
  const a = await join({ name: 'front' })
  const b = await join({ name: 'api' })
  a.sendFrame({ type: 'send', id: 'r2', to: 'api', text: 'x' })
  await a.next('ack')
  await b.next('message')
  b.sendFrame({ type: 'received', id: 'r2' })
  await sleep(30)
  b.ws.terminate()
  await b.closed
  await sleep(50)
  const b2 = await join({ name: 'api' })
  await sleep(100)
  assert.equal(b2.buffer.filter(f => f.type === 'message').length, 0)
})

test('takeover redelivers unconfirmed messages', async () => {
  const hello = { type: 'hello', v: 1, token: TOKEN, name: 'api', machine: 'test', kind: 'test', session: 's9' }
  const stale = await raw()
  stale.sendFrame(hello)
  await stale.next('welcome')
  const a = await join({ name: 'front' })
  a.sendFrame({ type: 'send', id: 'r3', to: 'api', text: 'lost?' })
  await a.next('ack')
  const fresh = await raw()
  fresh.sendFrame(hello)
  await fresh.next('welcome')
  assert.equal((await fresh.next('message')).id, 'r3')
})

// --- joined agents: a saved key instead of a live connection ---------------------------
const as = (role, session = 'k1', name = 'frontend') => join({ name, role, session })
const joinAs = async (session, name) => { const c = await as('join', session, name); await c.close() }
const refused = async (role, session, name = 'frontend') => {
  const c = await raw()
  c.sendFrame({ type: 'hello', v: 1, token: TOKEN, name, machine: 'test', kind: 'test', role, session })
  const { code } = await c.next('error')
  return { code, close: (await c.closed).code, messages: c.buffer.filter(f => f.type === 'message').length }
}
const rosterIds = async c => {
  c.sendFrame({ type: 'list' })
  return (await c.next('roster')).agents.map(a => a.id)
}

test('a joined agent can send while it waits', async () => {
  await joinAs('k1')
  const wait = await as('wait')
  const peer = await join({ name: 'peer' })
  const command = await as('command')
  command.sendFrame({ type: 'send', id: 'c1', to: 'peer', text: 'hi' })
  assert.equal((await command.next('ack')).result, 'delivered')
  assert.equal((await peer.next('message')).from, 'frontend@test')
  await command.close()
  peer.sendFrame({ type: 'send', id: 'p1', to: 'frontend', text: 'yo' })
  assert.equal((await peer.next('ack')).result, 'delivered')
  assert.equal((await wait.next('message')).id, 'p1')
})

test('messages sent between waits are kept', async () => {
  await joinAs('k1')
  const peer = await join({ name: 'peer' })
  peer.sendFrame({ type: 'send', id: 'p1', to: 'frontend', text: 'yo' })
  assert.equal((await peer.next('ack')).result, 'queued')
  assert.equal((await (await as('wait')).next('message')).id, 'p1')
})

test('command connections receive nothing', async () => {
  await joinAs('k1')
  const peer = await join({ name: 'peer' })
  peer.sendFrame({ type: 'send', id: 'p1', to: 'frontend', text: 'yo' })
  await peer.next('ack')
  const command = await as('command')
  await sleep(100)
  assert.equal(command.buffer.length, 0)
})

test('a wrong key is refused', async () => {
  await joinAs('k1')
  for (const role of ['wait', 'command']) {
    assert.deepEqual(await refused(role, 'other'), { code: 'not_joined', close: 4005, messages: 0 })
    assert.equal((await refused(role, 'k1', 'nobody')).code, 'not_joined')
  }
})

test('a joined name is held, then freed', async () => {
  await joinAs('k1')
  assert.equal((await refused('join', 'k2')).code, 'name_taken')
  assert.equal((await refused(undefined, undefined)).code, 'name_taken')
  await sleep(200)
  await joinAs('k2')
})

test('a joined name stays taken while it waits', async () => {
  await joinAs('k1')
  await as('wait')
  await sleep(200)
  assert.equal((await refused('join', 'k2')).code, 'name_taken')
})

test('the previous owner is locked out', async () => {
  await joinAs('k1')
  await sleep(200)
  await joinAs('k2')
  const peer = await join({ name: 'peer' })
  peer.sendFrame({ type: 'send', id: 'p1', to: 'frontend', text: 'for the new owner' })
  await peer.next('ack')
  assert.deepEqual(await refused('wait', 'k1'), { code: 'not_joined', close: 4005, messages: 0 })
  assert.equal((await (await as('wait', 'k2')).next('message')).id, 'p1')
})

test('a newer wait replaces an older one', async () => {
  await joinAs('k1')
  const older = await as('wait')
  const newer = await as('wait')
  assert.equal((await older.next('error')).code, 'replaced')
  assert.equal((await older.closed).code, 4006)
  const peer = await join({ name: 'peer' })
  peer.sendFrame({ type: 'send', id: 'p1', to: 'frontend', text: 'yo' })
  assert.equal((await peer.next('ack')).result, 'delivered')
  assert.equal((await newer.next('message')).id, 'p1')
})

test('leave forgets the agent', async () => {
  await joinAs('k1')
  const wait = await as('wait')
  const command = await as('command')
  command.sendFrame({ type: 'leave' })
  await command.next('left')
  assert.equal((await wait.next('error')).code, 'left')
  assert.equal((await wait.closed).code, 4007)
  await command.closed
  await sleep(30)
  assert.deepEqual(await rosterIds(await join({ name: 'peer' })), ['peer@test'])
  await joinAs('k2') // free at once
})

test("everyone can't be used as a name", async () => {
  assert.equal((await refused(undefined, undefined, 'everyone')).code, 'name_taken')
  assert.equal((await refused('join', 'k1', 'Everyone')).code, 'name_taken')
})

test('an unknown role or a role without a key is a bad frame', async () => {
  assert.equal((await refused('boss', 'k1')).code, 'bad_frame')
  assert.equal((await refused('join', undefined)).code, 'bad_frame')
})

// --- everyone and history ---------------------------------------------------------------
const everyone = async (c, id) => {
  c.sendFrame({ type: 'send', id, to: 'everyone', text: `${id} for all` })
  return c.next('ack')
}
const history = async (c, limit) => {
  c.sendFrame({ type: 'history', ...(limit === undefined ? {} : { limit }) })
  return (await c.next('history')).messages
}

test('everyone reaches live and offline agents but not the sender', async () => {
  const sender = await join({ name: 'sender' })
  const live = await join({ name: 'live' })
  await joinAs('k1')
  assert.deepEqual(await everyone(sender, 'e1'), { type: 'ack', id: 'e1', result: 'delivered', counts: { delivered: 1, queued: 1 } })
  const got = await live.next('message')
  assert.deepEqual([got.id, got.from, got.to, got.text], ['e1', 'sender@test', 'everyone', 'e1 for all'])
  assert.equal((await (await as('wait')).next('message')).to, 'everyone')
  await sleep(30)
  assert.equal(sender.buffer.length, 0)
})

test('each agent confirms its own copy of a message to everyone', async () => {
  const sender = await join({ name: 'sender' })
  const a = await join({ name: 'a' })
  const b = await join({ name: 'b' })
  await everyone(sender, 'e1')
  await a.next('message')
  a.sendFrame({ type: 'received', id: 'e1' })
  await rosterIds(a)
  await b.next('message')
  await a.close()
  await b.close()
  const a2 = await join({ name: 'a' })
  assert.equal((await (await join({ name: 'b' })).next('message')).id, 'e1')
  assert.equal(a2.buffer.length, 0)
})

test('everyone skips offline cli entries and queues when nobody is live', async () => {
  const sender = await join({ name: 'sender' })
  await (await join({ name: 'cli', kind: 'cli' })).close()
  await joinAs('k1')
  await sleep(30)
  const ack = await everyone(sender, 'e1')
  assert.deepEqual([ack.result, ack.counts], ['queued', { delivered: 0, queued: 1 }])
})

test('with nobody else there, everyone says so', async () => {
  const ack = await everyone(await join({ name: 'sender' }), 'e1')
  assert.deepEqual([ack.result, ack.counts], ['unknown_agent', { delivered: 0, queued: 0 }])
})

test('history lists direct and everyone messages once, oldest first', async () => {
  const sender = await join({ name: 'sender' })
  await join({ name: 'a' })
  await join({ name: 'b' })
  sender.sendFrame({ type: 'send', id: 'd1', to: 'a', text: 'direct' })
  await sender.next('ack')
  await everyone(sender, 'e1')
  sender.sendFrame({ type: 'send', id: 'u1', to: 'ghost', text: 'never sent' })
  await sender.next('ack')
  const messages = await history(sender)
  assert.deepEqual(messages.map(m => [m.id, m.from, m.to, m.text]), [['d1', 'sender@test', 'a@test', 'direct'], ['e1', 'sender@test', 'everyone', 'e1 for all']])
  assert.ok(messages.every(m => !Number.isNaN(Date.parse(m.sent_at))))
})

test('history limit is clamped', async () => {
  const sender = await join({ name: 'sender' })
  await join({ name: 'a' })
  for (let i = 0; i < 60; i++) sender.sendFrame({ type: 'send', id: `m${i}`, to: 'a', text: 'x' })
  for (let i = 0; i < 60; i++) await sender.next('ack')
  assert.equal((await history(sender)).length, 50)
  assert.equal((await history(sender, '5')).at(-1).id, 'm59')
  assert.equal((await history(sender, '0')).length, 1)
  assert.equal((await history(sender, 'abc')).length, 50)
  assert.equal((await history(sender, '99999')).length, 60)
})

test('frame types that match built-in object properties are bad frames, not a crash', async () => {
  for (const type of ['constructor', 'toString', '__proto__', 'hasOwnProperty']) {
    const c = await raw()
    c.sendFrame(`{"type":"${type}"}`)
    assert.equal((await c.next('error')).code, 'bad_frame')
  }
  await join({ name: 'still-up' })
})
