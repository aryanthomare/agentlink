import { describe, test } from 'node:test'
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { appendFileSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { createHub } from '../hub.mjs'
import { openStore } from '../lib/store.mjs'
import { connect, open, sleep, testEnv } from './helpers.mjs'

const HUB = pathToFileURL(join(dirname(fileURLToPath(import.meta.url)), '..', 'hub.mjs')).href
const freshDir = () => mkdtempSync(join(tmpdir(), 'al-hub-'))
const TOKEN = 'secret'

const start = async (t, dir, options = {}) => {
  const hub = await createHub({ token: TOKEN, port: 0, dir, ...options })
  t.after(() => hub.close())
  return hub
}
const joiner = (t, port) => async (name, role, session = 'k1') => {
  const c = await connect(port, { token: TOKEN, name, role, session })
  t.after(() => c.ws.terminate())
  return c
}
const say = async (c, id, to, text = id) => {
  c.sendFrame({ type: 'send', id, to, text })
  return (await c.next('ack')).result
}
const roster = async c => {
  c.sendFrame({ type: 'list' })
  return (await c.next('roster')).agents
}
const message = (id, text = id) => ({ type: 'message', id, from: 'a@x', to: 'b@x', text, sent_at: '2026-01-01T00:00:00.000Z' })

describe('hub state on disk', { concurrency: 6 }, () => {
  test('state survives a kill', async t => {
    const dir = freshDir()
    const child = spawn(process.execPath, ['--input-type=module', '-e',
      `import { createHub } from ${JSON.stringify(HUB)}; const h = await createHub({ token: '${TOKEN}', port: 0, dir: ${JSON.stringify(dir)} }); console.log(h.port)`], { env: testEnv() })
    t.after(() => child.kill('SIGKILL'))
    const port = Number((await once(child.stdout, 'data'))[0])
    let c = joiner(t, port)
    await (await c('front', 'join')).close()
    const peer = await c('peer')
    assert.equal(await say(peer, 'm1', 'front'), 'queued')
    assert.equal(await say(peer, 'm2', 'front'), 'queued')
    child.kill('SIGKILL') // the acks are in, so both must be on disk already
    await once(child, 'exit')

    const hub = await start(t, dir)
    c = joiner(t, hub.port)
    const wait = await c('front', 'wait')
    assert.equal((await wait.next('message')).id, 'm1')
    assert.equal((await wait.next('message')).id, 'm2')
    assert.deepEqual((await roster(wait)).map(a => [a.id, a.online]), [['front@test', true], ['peer@test', false]])
  })

  test('confirmed messages stay confirmed and unconfirmed ones come back after a restart', async t => {
    const dir = freshDir()
    const hub = await start(t, dir)
    const c = joiner(t, hub.port)
    await (await c('front', 'join')).close()
    const wait = await c('front', 'wait')
    const peer = await c('peer')
    assert.equal(await say(peer, 'm1', 'front'), 'delivered')
    assert.equal(await say(peer, 'm2', 'front'), 'delivered')
    await wait.next('message')
    wait.sendFrame({ type: 'received', id: 'm1' })
    await roster(wait) // the hub has handled the confirmation once this is answered
    await hub.close()

    const again = await start(t, dir)
    const back = await joiner(t, again.port)('front', 'wait')
    assert.equal((await back.next('message')).id, 'm2')
    await sleep(50)
    assert.equal(back.buffer.length, 0)
  })

  test('agents offline longer than expireMs are forgotten, online ones are not', async t => {
    const dir = freshDir()
    const hub = await start(t, dir, { expireMs: 300, pingMs: 50 })
    const c = joiner(t, hub.port)
    const online = await c('online')
    await (await c('gone', 'join')).close()
    assert.equal((await roster(online)).length, 2)
    await sleep(600)
    assert.deepEqual((await roster(online)).map(a => a.id), ['online@test'])
    assert.equal(await say(online, 'm1', 'gone'), 'unknown_agent')
  })

  test('agents are also forgotten on start, but time the hub was off does not count', async t => {
    const DAY = 86400000
    const now = Date.now()
    const agent = (name, daysOffline, online = false) => ({ id: `${name}@test`, name, kind: 'x', session: 'k1', joined: true, online, summary: '', since: '', lastSeen: now - 30 * DAY - daysOffline * DAY, queue: [] })
    const dir = freshDir()
    // last saved 30 days ago: "recent" had been offline for 6 days by then, "old" for 8
    writeFileSync(join(dir, 'state.json'), JSON.stringify({ savedAt: now - 30 * DAY, agents: [agent('recent', 6), agent('old', 8), agent('busy', 50, true)] }))
    const hub = await start(t, dir)
    const peer = await joiner(t, hub.port)('peer')
    assert.deepEqual((await roster(peer)).map(a => a.id), ['busy@test', 'peer@test', 'recent@test'])
    assert.equal((await roster(peer))[0].online, false)
  })

  test('a corrupt state file is set aside', async t => {
    const dir = freshDir()
    writeFileSync(join(dir, 'state.json'), '{"agents":[')
    const errors = t.mock.method(console, 'error', () => {})
    const hub = await start(t, dir)
    const aside = readdirSync(dir).find(f => f.startsWith('state.json.corrupt-'))
    assert.equal(readFileSync(join(dir, aside), 'utf8'), '{"agents":[')
    assert.ok(errors.mock.calls.some(call => String(call.arguments[0]).includes(aside)))
    assert.equal((await roster(await joiner(t, hub.port)('peer'))).length, 1)
  })

  test('a message that cannot be saved is refused', async t => {
    const dir = freshDir()
    const hub = await start(t, dir)
    const c = joiner(t, hub.port)
    const front = await c('front')
    const peer = await c('peer')
    await sleep(100) // let the connects be saved
    t.mock.method(console, 'error', () => {})
    rmSync(dir, { recursive: true })
    assert.equal(await say(peer, 'm1', 'front'), 'not_saved')
    await sleep(50)
    assert.equal(front.buffer.length, 0)
    assert.equal((await roster(peer)).length, 2) // the hub is still up
  })

  test('leaving is saved', async t => {
    const dir = freshDir()
    const hub = await start(t, dir)
    const c = joiner(t, hub.port)
    await (await c('front', 'join')).close()
    const command = await c('front', 'command')
    command.sendFrame({ type: 'leave' })
    await command.next('left')
    await hub.close()
    assert.deepEqual(openStore(dir).agents, [])
  })

  test('a second hub on the same port leaves the files alone', async t => {
    const dir = freshDir()
    const hub = await start(t, dir)
    writeFileSync(join(dir, 'state.json'), 'mine')
    const second = open(hub.port) // proves the first is still up
    await second.opened
    await assert.rejects(createHub({ token: TOKEN, port: hub.port, dir }), /EADDRINUSE/)
    assert.equal(readFileSync(join(dir, 'state.json'), 'utf8'), 'mine')
    second.ws.terminate()
  })

  test('history keeps the newest messages, oldest first, across restarts', () => {
    const dir = freshDir()
    const store = openStore(dir, { historyLimit: 10 })
    for (let i = 0; i < 35; i++) store.record(message(`m${i}`))
    assert.deepEqual(store.history(3).map(m => m.id), ['m32', 'm33', 'm34'])
    assert.equal(store.history(1000).length, 10)
    assert.ok(readFileSync(join(dir, 'history.jsonl'), 'utf8').split('\n').length <= 21)
    assert.deepEqual(openStore(dir, { historyLimit: 10 }).history(2).map(m => m.id), ['m33', 'm34'])
  })

  test('a cut-off last history line is skipped, and the next message is not glued to it', () => {
    const dir = freshDir()
    openStore(dir).record(message('m1'))
    appendFileSync(join(dir, 'history.jsonl'), '{"id":"m2","te')
    openStore(dir).record(message('m3'))
    assert.deepEqual(openStore(dir).history(10).map(m => m.id), ['m1', 'm3'])
  })

  test('without a folder everything stays in memory', () => {
    const store = openStore()
    store.save([])
    store.record(message('m1'))
    assert.deepEqual([store.agents, store.history(5).map(m => m.id)], [[], ['m1']])
  })
  test('an empty state file or one with a broken entry is set aside', async t => {
    const errors = t.mock.method(console, 'error', () => {})
    const good = { id: 'a@x', name: 'a', lastSeen: 1, queue: [] }
    for (const text of ['', '\0\0\0', '{"agents":[null]}', JSON.stringify({ savedAt: 1, agents: [good, { ...good, queue: undefined }] }), JSON.stringify({ agents: [good] })]) {
      const dir = freshDir()
      writeFileSync(join(dir, 'state.json'), text)
      const store = openStore(dir)
      assert.deepEqual(store.agents, [], text)
      assert.ok(Number.isFinite(store.savedAt))
      assert.ok(readdirSync(dir).some(f => f.startsWith('state.json.corrupt-')), text)
    }
    assert.equal(errors.mock.calls.length, 5)
  })

})
