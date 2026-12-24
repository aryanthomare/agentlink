import { describe, test } from 'node:test'
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { cpSync, mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { basename, dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { createHub } from '../hub.mjs'
import { connect, sleep, testEnv } from './helpers.mjs'

const CLI = join(dirname(fileURLToPath(import.meta.url)), '..', 'cli.mjs')
const READ = "let s = ''; process.stdin.on('data', d => { s += d }).on('end', () => {"

/** Run `on-message` with a script as its command; returns a connected peer. */
async function helper(t, body, { command } = {}) {
  const hub = await createHub({ token: 'tok', port: 0 })
  const dir = mkdtempSync(join(tmpdir(), 'al on message ')) // spaces on purpose
  const script = join(dir, 'script.cjs')
  writeFileSync(script, `${READ} ${body} })`)
  const env = testEnv({ AGENTLINK_TOKEN: 'tok', AGENTLINK_HUB: `ws://127.0.0.1:${hub.port}`, AGENTLINK_HOST: 'pc' })
  const child = spawn(process.execPath, [CLI, 'on-message', '--name', 'helper', '--', ...(command?.(dir, script) ?? [process.execPath, script])], { env })
  let stderr = ''
  child.stderr.on('data', d => { stderr += d })
  const peer = await connect(hub.port, { token: 'tok', name: 'peer' })
  t.after(async () => { child.kill(); peer.ws.terminate(); await hub.close() })
  for (let i = 0; ; i++) {
    peer.sendFrame({ type: 'list' })
    if ((await peer.next('roster')).agents.some(a => a.id === 'helper@pc' && a.online)) break
    if (i > 100) throw new Error(`helper never came online: ${stderr}`)
    await sleep(50)
  }
  peer.port = hub.port
  peer.log = () => stderr
  peer.say = async (id, text, reply_to) => {
    peer.sendFrame({ type: 'send', id, to: 'helper', text, ...(reply_to ? { reply_to } : {}) })
    await peer.next('ack')
  }
  return peer
}

describe('on-message', { concurrency: 5 }, () => {
  test('text goes in on stdin and output comes back as the reply', async t => {
    const peer = await helper(t, "console.log(process.env.AGENTLINK_FROM + ' said ' + s)")
    await peer.say('m1', 'hi\nthere é')
    const reply = await peer.next('message', 8000)
    assert.deepEqual([reply.from, reply.reply_to, reply.text], ['helper@pc', 'm1', 'peer@test said hi\nthere é'])
  })

  test('message text is never run', async t => {
    const peer = await helper(t, 'process.stdout.write(process.argv.length + s)')
    const nasty = '"; echo pwned & echo pwned | %PATH% $(echo pwned) `echo pwned`'
    await peer.say('m1', nasty)
    assert.equal((await peer.next('message', 8000)).text, `2${nasty}`)
  })

  test('replies are never answered', async t => {
    const peer = await helper(t, 'console.log(s)')
    await peer.say('m1', 'a reply', 'x1')
    await peer.say('m2', 'a question')
    assert.equal((await peer.next('message', 8000)).reply_to, 'm2')
    await sleep(200)
    assert.equal(peer.buffer.length, 0)
  })

  test('no reply when the command fails or prints nothing, and the next message is still handled', async t => {
    const peer = await helper(t, "if (s === 'fail') { console.log('partial'); process.exitCode = 3 } else if (s === 'ok') console.log('fine')")
    for (const [id, text] of [['m1', 'fail'], ['m2', 'silent'], ['m3', 'ok']]) await peer.say(id, text)
    const reply = await peer.next('message', 8000)
    assert.deepEqual([reply.reply_to, reply.text], ['m3', 'fine'])
  })

  test('messages run one at a time, in order', async t => {
    const peer = await helper(t, "const t0 = Date.now(); setTimeout(() => console.log(s, t0, Date.now()), s === 'one' ? 400 : 0)")
    for (const text of ['one', 'two', 'three']) await peer.say(text, text)
    const runs = []
    for (let i = 0; i < 3; i++) runs.push((await peer.next('message', 8000)).text.split(' '))
    assert.deepEqual(runs.map(r => r[0]), ['one', 'two', 'three'])
    assert.ok(Number(runs[0][2]) <= Number(runs[1][1]) && Number(runs[1][2]) <= Number(runs[2][1]))
  })

  test('output over the limit is cut without splitting a character', async t => {
    const peer = await helper(t, "process.stdout.write('é'.repeat(20000) + 'x')")
    await peer.say('m1', 'go')
    assert.equal((await peer.next('message', 8000)).text, 'é'.repeat(16384))
  })

  test('output that is not text still fits the limit', async t => {
    const peer = await helper(t, 'process.stdout.write(Buffer.alloc(20000, 0xff))')
    await peer.say('m1', 'go')
    assert.equal((await peer.next('message', 8000)).text, '\uFFFD'.repeat(10922))
  })

  test('the log says when a reply could not be sent', async t => {
    const peer = await helper(t, "setTimeout(() => console.log('late'), 600)")
    const asker = await connect(peer.port, { token: 'tok', name: 'asker' })
    asker.sendFrame({ type: 'send', id: 'm1', to: 'helper', text: 'hi' })
    await asker.next('ack')
    asker.sendFrame({ type: 'leave' })
    await asker.closed
    for (let i = 0; i < 100 && !peer.log().includes('asker@test:'); i++) await sleep(50)
    assert.match(peer.log(), /asker@test: reply not sent: No agent named/)
    assert.doesNotMatch(peer.log(), /asker@test: replied/)
  })

  test('a command path with spaces works', async t => {
    // a copy of node inside a folder with spaces; a .cmd file on Windows, as npm installs programs
    const peer = await helper(t, 'console.log(s, process.argv[2])', { command: (dir, script) => {
      if (process.platform === 'win32') {
        const cmd = join(dir, 'my tool.cmd')
        writeFileSync(cmd, `@"${process.execPath}" "${script}" %*\r\n`)
        return [cmd, 'two words']
      }
      const node = join(dir, basename(process.execPath))
      cpSync(process.execPath, node)
      return [node, script, 'two words']
    } })
    await peer.say('m1', 'hi')
    assert.equal((await peer.next('message', 8000)).text, 'hi two words')
  })
})

test('on-message without a command prints usage', async () => {
  const child = spawn(process.execPath, [CLI, 'on-message', '--name', 'x'], { env: testEnv({ AGENTLINK_TOKEN: 't' }) })
  let err = ''
  child.stderr.on('data', d => { err += d })
  const code = await new Promise(resolve => child.on('close', resolve))
  assert.equal(code, 1)
  assert.match(err, /usage: agentlink on-message/)
})
