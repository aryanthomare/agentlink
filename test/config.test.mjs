import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, mkdirSync, writeFileSync, statSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { execFileSync } from 'node:child_process'
import { loadConfig, initConfig } from '../lib/config.mjs'
import { testEnv } from './helpers.mjs'

const freshHome = () => mkdtempSync(join(tmpdir(), 'agentlink-home-'))
const writeFile = (home, obj) => {
  mkdirSync(join(home, '.agentlink'), { recursive: true })
  writeFileSync(join(home, '.agentlink', 'config.json'), JSON.stringify(obj))
}

test('child processes in tests get a temporary home', () => {
  const home = env => execFileSync(process.execPath, ['-p', 'os.homedir()'], { env, encoding: 'utf8' }).trim()
  assert.ok(home(testEnv()).startsWith(tmpdir()))
  const chosen = freshHome()
  assert.equal(home(testEnv({ HOME: chosen, X: '1' })), chosen)
  assert.equal(testEnv({ X: '1' }).X, '1')
})

test('defaults name to folder and machine to short hostname', () => {
  const home = freshHome()
  const c = loadConfig({ env: { AGENTLINK_TOKEN: 't' }, home, cwd: '/x/My App!', hostname: 'Aryans-MBP.local' })
  assert.equal(c.name, 'my-app')
  assert.equal(c.machine, 'aryans-mbp')
  assert.equal(c.hub, 'ws://127.0.0.1:7777')
  assert.equal(c.port, 7777)
})

test('env overrides file', () => {
  const home = freshHome()
  writeFile(home, { hub: 'ws://10.0.0.5:7777', token: 'filetok' })
  const c = loadConfig({ env: { AGENTLINK_HUB: 'ws://h:1', AGENTLINK_NAME: 'API' }, home, cwd: '/x/y', hostname: 'h' })
  assert.equal(c.hub, 'ws://h:1')
  assert.equal(c.token, 'filetok')
  assert.equal(c.name, 'api')
})

test('trims pasted token', () => {
  const home = freshHome()
  writeFile(home, { token: '  abc\n' })
  assert.equal(loadConfig({ env: {}, home, cwd: '/x/y', hostname: 'h' }).token, 'abc')
})

test('throws without token', () => {
  const home = freshHome()
  assert.throws(() => loadConfig({ env: {}, home, cwd: '/x/y', hostname: 'h' }), /AGENTLINK_TOKEN/)
  assert.equal(loadConfig({ env: {}, home, cwd: '/x/y', hostname: 'h', requireToken: false }).token, '')
})

test('initConfig creates once', () => {
  const home = freshHome()
  const first = initConfig({ home })
  assert.equal(first.created, true)
  assert.ok(first.token.length >= 32)
  if (process.platform !== 'win32') assert.equal(statSync(first.path).mode & 0o777, 0o600) // Windows has no such modes
  const second = initConfig({ home })
  assert.equal(second.created, false)
  assert.equal(second.token, first.token)
})

test('normalizes a bare hub address', () => {
  const home = freshHome()
  const hub = h => loadConfig({ env: { AGENTLINK_TOKEN: 't', AGENTLINK_HUB: h }, home, cwd: '/x/y', hostname: 'h' }).hub
  assert.equal(hub('192.168.1.5'), 'ws://192.168.1.5:7777')
  assert.equal(hub('192.168.1.5:8000'), 'ws://192.168.1.5:8000')
  assert.equal(hub('ws://h:1'), 'ws://h:1')
  assert.equal(hub(' ws://10.0.0.2:7777/ '), 'ws://10.0.0.2:7777/')
})

test('initConfig makes a token when the file has none', () => {
  const home = freshHome()
  writeFile(home, { hub: 'ws://h:1' })
  const { token } = initConfig({ home })
  assert.ok(token.length >= 32)
  assert.equal(loadConfig({ env: {}, home, cwd: '/x/y', hostname: 'h' }).token, token)
  assert.equal(loadConfig({ env: {}, home, cwd: '/x/y', hostname: 'h' }).hub, 'ws://h:1')
})
