import { test } from 'node:test'
import assert from 'node:assert/strict'
import { findAgent } from '../lib/agent-process.mjs'

const procs = rows => new Map(rows.map(([pid, ppid, name]) => [pid, { ppid, name }]))

test('looks past shells to the agent', () => {
  for (const shell of ['bash', '-zsh', 'sh', 'cmd', 'powershell', 'pwsh', 'fish', 'dash']) {
    assert.equal(findAgent(procs([[9, 8, 'node'], [8, 7, shell], [7, 6, 'bash'], [6, 1, 'claude']]), 9), 6, shell)
  }
  assert.equal(findAgent(procs([[9, 6, 'node'], [6, 1, 'opencode']]), 9), 6)
})

test('gives up when the chain is broken, circular or unknown', () => {
  assert.equal(findAgent(procs([[9, 8, 'node'], [8, 7, 'bash']]), 9), null)
  assert.equal(findAgent(procs([[9, 8, 'node'], [8, 7, 'bash'], [7, 8, 'bash']]), 9), null)
  assert.equal(findAgent(procs([]), 9), null)
})
