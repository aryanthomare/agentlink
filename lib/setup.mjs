// Prepare this computer: install the skill and a launcher for it. Connects no agent.
import { execFile } from 'node:child_process'
import { copyFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const SKILL = join(dirname(fileURLToPath(import.meta.url)), '..', 'skill')
const MARKER = '<!-- installed by agentlink setup -->'

/** Returns the paths written. */
export function installFiles({ home, cliPath }) {
  const places = ['.claude', '.agents'].map(p => join(home, p, 'skills', 'agentlink')) // Claude Code + OpenCode, Codex
  for (const place of places) {
    const file = join(place, 'SKILL.md')
    if (existsSync(file) && !readFileSync(file, 'utf8').includes(MARKER)) {
      throw new Error(`${file} is not agentlink's own skill. Move it away, then run setup again.`)
    }
  }
  // The skill calls this launcher, so the skill itself holds no path that differs between computers.
  const launcher = join(home, '.agentlink', 'run.mjs')
  mkdirSync(dirname(launcher), { recursive: true })
  writeFileSync(launcher, `import ${JSON.stringify(pathToFileURL(cliPath).href)}\n`)
  for (const place of places) {
    mkdirSync(join(place, 'agents'), { recursive: true })
    for (const file of ['SKILL.md', join('agents', 'openai.yaml')]) copyFileSync(join(SKILL, file), join(place, file))
  }
  return [launcher, ...places]
}

/** Run a program and collect its output; never throws. Windows needs a shell to start npm's .cmd programs. */
export const runProgram = (cmd, args) => new Promise(resolve =>
  execFile(cmd, args, { encoding: 'utf8', shell: process.platform === 'win32', windowsHide: true }, (err, stdout, stderr) =>
    resolve({ code: err ? err.code ?? 1 : 0, stdout, stderr })))

/** Older versions connected every Claude Code session through an MCP server. */
export async function removeOldRegistration({ run = runProgram } = {}) {
  const found = await run('claude', ['mcp', 'get', 'agentlink'])
  if (found.code !== 0 || !found.stdout.includes('channel.mjs')) return 'none'
  return (await run('claude', ['mcp', 'remove', '--scope', 'user', 'agentlink'])).code === 0 ? 'removed' : 'failed'
}
