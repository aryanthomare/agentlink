import { test } from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, mkdtempSync, readFileSync, readdirSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { installService, unitFile } from '../lib/service.mjs'

const paths = { node: '/opt/a b/node', cli: '/srv/50% $x/cli.mjs' }
const freshHome = () => mkdtempSync(join(tmpdir(), 'al-'))
const fakeRun = (failing = () => false) => {
  const calls = []
  return { calls, run: async (cmd, args) => {
    const line = [cmd, ...args].join(' ')
    calls.push(line)
    return failing(line) ? { code: 1, stdout: '', stderr: 'no such luck' } : { code: 0, stdout: '', stderr: '' }
  } }
}

test('the unit file quotes paths and restarts the hub', () => {
  const lines = unitFile(paths).split('\n')
  for (const line of ['ExecStart="/opt/a b/node" "/srv/50%% $$x/cli.mjs" hub', 'Restart=always', 'RestartSec=2', 'WantedBy=default.target']) {
    assert.ok(lines.includes(line), line)
  }
})

test('install runs the right steps in order', async () => {
  const home = freshHome()
  const { calls, run } = fakeRun()
  const lines = await installService({ platform: 'linux', home, user: 'me', run, ...paths })
  assert.equal(readFileSync(join(home, '.config', 'systemd', 'user', 'agentlink-hub.service'), 'utf8'), unitFile(paths))
  assert.deepEqual(calls, [
    'systemctl --user daemon-reload',
    'systemctl --user enable agentlink-hub',
    'systemctl --user restart agentlink-hub',
    'loginctl enable-linger me',
  ])
  assert.doesNotMatch(lines.join('\n'), /sudo/)
})

test('if linger is refused, it says what to run', async () => {
  const { run } = fakeRun(line => line.startsWith('loginctl'))
  const lines = await installService({ platform: 'linux', home: freshHome(), user: 'me', run, ...paths })
  assert.match(lines.join('\n'), /sudo loginctl enable-linger me/)
})

test('a failing systemctl stops with its own message', async () => {
  const { calls, run } = fakeRun(line => line.includes('enable agentlink-hub'))
  await assert.rejects(installService({ platform: 'linux', home: freshHome(), user: 'me', run, ...paths }), /systemctl --user enable agentlink-hub.*no such luck/s)
  assert.equal(calls.length, 2)
})

test('not on Linux', async () => {
  const home = freshHome()
  const { calls, run } = fakeRun()
  for (const platform of ['win32', 'darwin']) {
    await assert.rejects(installService({ platform, home, user: 'me', run, ...paths }), { message: 'agentlink hub install needs Linux with systemd; use "agentlink hub" here' })
  }
  assert.deepEqual([calls, readdirSync(home), existsSync(join(home, '.config'))], [[], [], false])
})
