import { describe, test } from 'node:test'
import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { createHub } from '../hub.mjs'
import { installFiles, removeOldRegistration } from '../lib/setup.mjs'
import { connect, testEnv } from './helpers.mjs'

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..')
const CLI = join(ROOT, 'cli.mjs')
const SKILL_FILES = ['SKILL.md', join('agents', 'openai.yaml')]
const PLACES = [join('.claude', 'skills', 'agentlink'), join('.agents', 'skills', 'agentlink')]
const freshHome = () => mkdtempSync(join(tmpdir(), 'al-'))
const node = (args, env) => new Promise(resolve =>
  execFile(process.execPath, args, { env }, (err, stdout, stderr) => resolve({ code: err ? err.code : 0, stdout, stderr })))
const contents = dir => readdirSync(dir, { recursive: true, withFileTypes: true })
  .filter(e => e.isFile()).map(e => join(e.parentPath ?? e.path, e.name)).sort().map(f => [f, readFileSync(f, 'utf8')])

describe('setup', { concurrency: 5 }, () => {
  test('setup installs the same skill in both places', () => {
    const home = freshHome()
    installFiles({ home, cliPath: CLI })
    for (const place of PLACES) {
      for (const file of SKILL_FILES) {
        const installed = readFileSync(join(home, place, file), 'utf8')
        assert.equal(installed, readFileSync(join(ROOT, 'skill', file), 'utf8'))
        assert.ok(!installed.includes(ROOT) && !installed.includes(ROOT.replaceAll('\\', '/')))
      }
    }
  })

  test('run.mjs works from a path with spaces', async () => {
    const copy = join(freshHome(), 'a b')
    for (const f of ['cli.mjs', 'hub.mjs', 'package.json', 'lib', 'skill', 'node_modules']) cpSync(join(ROOT, f), join(copy, f), { recursive: true })
    const home = freshHome()
    installFiles({ home, cliPath: join(copy, 'cli.mjs') })
    const r = await node([join(home, '.agentlink', 'run.mjs'), 'help'], testEnv({ HOME: home }))
    assert.equal(r.code, 0, r.stderr)
    assert.match(r.stdout, /^usage:/)
  })

  test('installing twice changes nothing', () => {
    const home = freshHome()
    installFiles({ home, cliPath: CLI })
    const before = contents(home)
    installFiles({ home, cliPath: CLI })
    assert.deepEqual(contents(home), before)
  })

  test("setup leaves someone else's skill alone", () => {
    const home = freshHome()
    const mine = join(home, PLACES[1], 'SKILL.md')
    mkdirSync(dirname(mine), { recursive: true })
    writeFileSync(mine, 'my own agentlink skill')
    assert.throws(() => installFiles({ home, cliPath: CLI }), err => err.message.includes(mine))
    assert.equal(readFileSync(mine, 'utf8'), 'my own agentlink skill')
    assert.equal(existsSync(join(home, PLACES[0])), false, 'nothing may be half installed')
  })

  test('setup saves the settings, joins nobody, and shows the hub', async t => {
    const hub = await createHub({ token: 'tok', port: 0 })
    t.after(() => hub.close())
    const env = testEnv({ PATH: dirname(process.execPath), AGENTLINK_HOST: 'pc' })
    const r = await node([CLI, 'setup', '--hub', `127.0.0.1:${hub.port}`, '--token', 'tok'], env)
    assert.equal(r.code, 0, r.stderr)
    assert.match(r.stdout, /\/agentlink NAME/)
    assert.match(r.stdout, /"Bash\(node ~\/\.agentlink\/run\.mjs \*\)"/)
    assert.equal(JSON.parse(readFileSync(join(env.HOME, '.agentlink', 'config.json'), 'utf8')).token, 'tok')
    const peer = await connect(hub.port, { token: 'tok', name: 'peer' })
    peer.sendFrame({ type: 'list' })
    const { agents } = await peer.next('roster')
    assert.deepEqual(agents.filter(a => a.kind !== 'cli').map(a => a.id), ['peer@test'])
    await peer.close()

    const again = await node([CLI, 'setup'], env)
    assert.equal(again.code, 0, again.stderr)
  })

  test('setup without a token fails and invents none', async () => {
    const env = testEnv()
    const r = await node([CLI, 'setup', '--hub', '127.0.0.1:1'], env)
    assert.equal(r.code, 1)
    assert.match(r.stderr, /--token/)
    assert.deepEqual(readdirSync(env.HOME), [])
  })

  test('setup says so when the hub is unreachable', async () => {
    const env = testEnv({ PATH: dirname(process.execPath), AGENTLINK_CONNECT_TIMEOUT_MS: '500' })
    const r = await node([CLI, 'setup', '--hub', '127.0.0.1:1', '--token', 'tok'], env)
    assert.equal(r.code, 1)
    assert.match(r.stderr, /hub unreachable/)
  })

  test('removeOldRegistration removes only our own', async () => {
    const fake = (get, remove = { code: 0, stdout: '' }) => {
      const calls = []
      return { calls, run: async (cmd, args) => { calls.push([cmd, ...args].join(' ')); return args[1] === 'get' ? get : remove } }
    }
    const ours = { code: 0, stdout: 'agentlink:\n  Scope: User config\n  Command: node\n  Args: C:/x/agentlink/channel.mjs' }
    let f = fake(ours)
    assert.equal(await removeOldRegistration(f), 'removed')
    assert.deepEqual(f.calls, ['claude mcp get agentlink', 'claude mcp remove --scope user agentlink'])
    f = fake(ours, { code: 1, stdout: '' })
    assert.equal(await removeOldRegistration(f), 'failed')
    for (const get of [{ code: 1, stdout: '' }, { code: 0, stdout: 'Command: other-server' }, { code: 'ENOENT', stdout: '' }]) {
      f = fake(get)
      assert.equal(await removeOldRegistration(f), 'none')
      assert.equal(f.calls.length, 1)
    }
  })
})
