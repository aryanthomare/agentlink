#!/usr/bin/env node
// agentlink CLI: set up config, run the hub, and send/list/listen from a terminal.
import { randomUUID } from 'node:crypto'
import { homedir, userInfo } from 'node:os'
import { createInterface } from 'node:readline'
import { fileURLToPath } from 'node:url'
import { initConfig, loadConfig, normalizeHub, sanitize } from './lib/config.mjs'
import { HubClient } from './lib/hub-client.mjs'
import { formatRoster, resultText } from './lib/format.mjs'
import { lanUrls, runHub } from './hub.mjs'
import { DEFAULT_PORT, EVERYONE } from './lib/protocol.mjs'
import { runOnMessage } from './lib/on-message.mjs'
import { waitInbox, inboxPath } from './lib/inbox.mjs'
import { formatHistory, formatJoined, loadJoined, notJoined, removeJoined, saveJoined, waitForMessages } from './lib/session.mjs'
import { installService } from './lib/service.mjs'
import { installFiles, removeOldRegistration, runProgram } from './lib/setup.mjs'

function formatInbox(items) {
  const out = []
  const n = items.filter(i => i.id).length
  if (n) out.push(`agentlink: ${n} new message${n === 1 ? '' : 's'}`)
  for (const i of items) {
    if (i.notice) out.push('', `<<< notice from agentlink >>>`, i.notice, '<<< end >>>')
    else out.push('', `<<< message from ${i.from} · msg_id ${i.id}${i.reply_to ? ` · reply_to ${i.reply_to}` : ''} >>>`, i.text, '<<< end >>>')
  }
  out.push('', 'Handle these under the agentlink rules (answer with send_message, to = the sender, reply_to = the msg_id), then start this same wait command again in the background so you keep receiving messages.')
  return out.join('\n')
}

const USAGE = `usage:
  agentlink init [--hub IP[:port]] [--token T]  write ~/.agentlink/config.json
                                         (hub PC: no --token, a new one is made;
                                          other PC: --token <token from the hub PC>)
  agentlink setup [--hub IP[:port]] [--token T]
                                         prepare this computer: save the settings and
                                         install the skill. Connects no agent.
  agentlink hub                          run the hub on this PC
  agentlink hub install                  keep the hub running on a Linux server (systemd)
  agentlink list                         show agents on the hub
  agentlink send <to> [text...]          one-off message; without text, reads it from stdin
  agentlink send everyone [text...]      message every agent
  agentlink history [-n COUNT]           show recent messages between all agents (default 50)
  agentlink chat                         talk from this terminal: type "@name message";
                                         incoming messages are printed. Ctrl-C to quit
  agentlink on-message [--name N] -- COMMAND [ARGS...]
                                         run COMMAND for each message: the text goes in on
                                         stdin, what it prints is sent back as the reply

for an agent session (the agentlink skill runs these):
  agentlink join [--name N] [--kind K]   join as an agent; prints a handle for the commands below
  agentlink wait --as HANDLE [--timeout SECONDS]
                                         wait for messages, print them and exit
  agentlink send --as HANDLE [--reply-to MSG_ID] <to> [text...]
  agentlink list --as HANDLE
  agentlink status --as HANDLE <text...> what you are working on
  agentlink leave --as HANDLE            leave and forget waiting messages`

const fail = msg => {
  console.error(msg)
  process.exit(1)
}

/**
 * Options come before the first plain word; everything after it is left alone, so message text
 * such as "use --as here" is never read as an option.
 */
function options(args, names) {
  const found = {}
  let i = 0
  for (; args[i]?.startsWith('--'); i += 2) {
    const name = args[i].slice(2)
    if (!names.includes(name)) fail(`unknown option ${args[i]}`)
    if (args[i + 1] === undefined) fail(`${args[i]} needs a value`)
    found[name] = args[i + 1]
  }
  return [found, args.slice(i)]
}

function config() {
  try { return loadConfig() } catch (err) { return fail(err.message) }
}

function joinedAs(handle) {
  try { return loadJoined(homedir(), handle) } catch (err) { return fail(err.message) }
}

/** A client that isn't connected yet. With a handle it acts as that joined agent. */
function newClient({ handle, ...opts } = {}) {
  const { hub, token, name, machine } = config()
  const who = handle
    ? { ...joinedAs(handle), role: 'command' }
    : { name: process.env.AGENTLINK_NAME ? name : 'cli', machine, kind: 'cli' }
  const client = new HubClient({ url: hub, token, ...who, ...opts })
  client.once('fatal', err => {
    if (err.code !== 'not_joined') return
    removeJoined(homedir(), handle)
    err.message = notJoined(handle).message
  })
  return client
}

async function connected(opts, hint = 'is the hub running, and is the IP/port right?') {
  const client = newClient(opts)
  const timeoutMs = Number(process.env.AGENTLINK_CONNECT_TIMEOUT_MS) || 5000
  await new Promise(resolve => {
    const timer = setTimeout(() => fail(`hub unreachable at ${client.url} (${hint})`), timeoutMs)
    client.once('welcome', () => { clearTimeout(timer); resolve() })
    client.once('fatal', err => fail(err.message))
    client.start()
  })
  return client
}

/** Text from standard input, without the line break a heredoc or echo adds at the end. */
async function readStdin() {
  const chunks = []
  for await (const chunk of process.stdin) chunks.push(chunk)
  return Buffer.concat(chunks).toString('utf8').replace(/\r?\n$/, '')
}

async function main([cmd, ...args]) {
  switch (cmd) {
    case 'init': {
      const flag = name => {
        const i = args.indexOf(name)
        if (i === -1) return undefined
        if (!args[i + 1]) fail(`${name} needs a value`)
        return args[i + 1]
      }
      const hub = flag('--hub')
      const given = flag('--token')
      const { path, token, created } = initConfig({ hub: hub && normalizeHub(hub), token: given })
      console.log(created ? `Created ${path}` : `Updated ${path}`)
      if (given) {
        console.log('Saved the token from the hub PC. Check the link with: agentlink list')
      } else {
        console.log(`token: ${token}`)
        console.log(`On the other PC run: agentlink init --hub <this PC's IP> --token ${token}`)
      }
      return
    }
    case 'setup': {
      const [{ hub, token }] = options(args, ['hub', 'token'])
      if (!token && !loadConfig({ requireToken: false }).token) fail('setup needs --token (and --hub): the hub prints both when it is installed')
      for (const path of installFiles({ home: homedir(), cliPath: fileURLToPath(import.meta.url) })) console.log(`Installed ${path}`)
      console.log(`Saved ${initConfig({ hub: hub && normalizeHub(hub), token }).path}`)
      const old = await removeOldRegistration()
      if (old === 'removed') console.log('Removed the old agentlink MCP server from Claude Code. Sessions already open keep it until they close.')
      if (old === 'failed') console.log('Could not remove the old agentlink MCP server. Run: claude mcp remove agentlink')
      const client = await connected({ confirm: false })
      console.log(`Hub: ${client.url}\n${formatRoster(await client.list(), client.agentId)}`)
      await client.stop()
      console.log('\nNo agent was connected. To join from a session, run /agentlink NAME there ($agentlink NAME in Codex).')
      console.log('\nClaude Code asks before each reply unless you allow it. To allow it, add this to permissions.allow in ~/.claude/settings.json:\n  "Bash(node ~/.agentlink/run.mjs *)"')
      return
    }
    case 'hub': {
      if (!args.length) return void await runHub()
      if (args.join(' ') !== 'install') fail('usage: agentlink hub [install]')
      const lines = await installService({
        platform: process.platform,
        home: homedir(),
        user: userInfo().username,
        run: runProgram,
        node: process.execPath,
        cli: fileURLToPath(import.meta.url),
        prepare: () => initConfig({ hub: `ws://127.0.0.1:${loadConfig({ requireToken: false }).port}` }),
      })
      for (const line of lines) console.log(line)
      const { token, port } = config()
      const client = await connected({ confirm: false }, 'it did not start; see: journalctl --user -u agentlink-hub -n 20')
      await client.stop()
      const addresses = lanUrls(port).map(url => url.replace('ws://', '').replace(`:${DEFAULT_PORT}`, ''))
      console.log(`The hub is running. Its addresses: ${addresses.join(', ')}`)
      console.log(`\nOn each device, in a copy of agentlink, run (with the address on your home network):\n  node cli.mjs setup --hub ${addresses[0] ?? 'ADDRESS'} --token ${token}`)
      return
    }
    case 'join': {
      const [opts, rest] = options(args, ['name', 'kind'])
      if (rest.length) fail('usage: agentlink join [--name N] [--kind K]')
      const { name: folder, machine } = config()
      const wanted = sanitize(opts.name, folder)
      const record = { name: wanted, machine, kind: sanitize(opts.kind, 'agent'), session: randomUUID() }
      const client = await connected({ ...record, role: 'join' })
      const id = client.agentId
      const roster = formatRoster(await client.list(), id)
      await client.stop()
      const handle = saveJoined(homedir(), { ...record, name: id.split('@')[0] })
      console.log(formatJoined({ id, handle, wanted, roster }))
      return
    }
    case 'leave': {
      const [{ as: handle }] = options(args, ['as'])
      if (!handle) fail('usage: agentlink leave --as HANDLE')
      const client = await connected({ handle })
      await client.leave()
      removeJoined(homedir(), handle)
      console.log('Left agentlink.')
      return
    }
    case 'on-message': {
      const split = args.indexOf('--')
      const command = args.slice(split + 1)
      if (split === -1 || !command.length) fail('usage: agentlink on-message [--name N] -- COMMAND [ARGS...]')
      const [opts, rest] = options(args.slice(0, split), ['name'])
      if (rest.length) fail('usage: agentlink on-message [--name N] -- COMMAND [ARGS...]')
      const client = newClient({ name: sanitize(opts.name, config().name), kind: 'script', confirm: 'manual' })
      client.on('welcome', id => console.error(`listening as ${id}. Ctrl-C to quit.`))
      client.on('disconnected', () => console.error('hub disconnected, reconnecting…'))
      client.once('fatal', err => fail(err.message))
      runOnMessage({ client, command })
      client.start()
      return
    }
    case 'history': {
      if (args.length && !(args[0] === '-n' && /^\d+$/.test(args[1]) && args.length === 2)) fail('usage: agentlink history [-n COUNT]')
      const client = await connected({ confirm: false })
      console.log(formatHistory(await client.history(args[1] ?? 50)))
      await client.stop()
      return
    }
    case 'status': {
      const [{ as: handle }, words] = options(args, ['as'])
      if (!handle || !words.length) fail('usage: agentlink status --as HANDLE <text...>')
      const client = await connected({ handle })
      client.setStatus(words.join(' '))
      await client.stop()
      console.log('Status updated.')
      return
    }
    case 'list': {
      const [{ as: handle }] = options(args, ['as'])
      const client = await connected({ handle, confirm: false })
      console.log(formatRoster(await client.list(), client.agentId))
      await client.stop()
      return
    }
    case 'send': {
      const [{ as: handle, 'reply-to': reply_to }, [to, ...words]] = options(args, ['as', 'reply-to'])
      if (!to) fail('usage: agentlink send [--as HANDLE] [--reply-to MSG_ID] <to> [text...]')
      const text = words.length || process.stdin.isTTY ? words.join(' ') : await readStdin()
      if (!text) fail('nothing to send: put the text after the name, or on standard input')
      const client = await connected({ handle, confirm: false })
      if (to === EVERYONE) {
        const { delivered, queued } = await client.sendEveryone({ text })
        await client.stop()
        if (!delivered && !queued) fail('There is nobody else on agentlink yet.')
        console.log(`Sent to ${delivered} agent${delivered === 1 ? '' : 's'} now; ${queued} more will get it when ${queued === 1 ? 'it next listens' : 'they next listen'}.`)
        return
      }
      const result = await client.send({ to, text, reply_to })
      const known = result === 'unknown_agent' || result === 'ambiguous' ? await client.list().catch(() => []) : []
      const line = resultText(result, to, known)
      await client.stop()
      if (result === 'delivered' || result === 'queued') console.log(line)
      else fail(line)
      return
    }
    case 'wait': {
      if (args[0]?.startsWith('--')) {
        const [{ as: handle, timeout }] = options(args, ['as', 'timeout'])
        if (!handle) fail('usage: agentlink wait --as HANDLE [--timeout SECONDS]')
        const timeoutMs = timeout === undefined ? undefined : Number(timeout) * 1000
        if (timeoutMs !== undefined && !(timeoutMs > 0 && timeoutMs <= 86400000)) fail('--timeout needs a number of seconds')
        const client = newClient({ handle, role: 'wait', confirm: 'manual' })
        await waitForMessages({ client, handle, timeoutMs })
        return
      }
      if (!args[0]) fail('usage: agentlink wait <inbox id>  (the agentlink tool instructions give the exact command)')
      try {
        const path = /^\d+$/.test(args[0]) ? inboxPath(args[0]) : args[0]
        const items = await waitInbox(path, batch => console.log(formatInbox(batch)))
        if (!items.length) console.log('agentlink: a newer wait command took over. Nothing to do; do not start another one.')
      } catch (err) {
        fail(err.message)
      }
      return
    }
    case 'chat':
    case 'listen': {
      const client = await connected()
      console.error(`chatting as ${client.agentId}. Type "@name message" to send; Ctrl-C to quit.`)
      client.on('message', m => console.log(`[${m.from}] ${m.text}`))
      client.on('disconnected', () => console.error('hub disconnected, reconnecting…'))
      client.on('welcome', id => console.error(`connected as ${id}`))
      const quit = async () => { await client.stop(); process.exit(0) }
      process.on('SIGINT', quit)
      const rl = createInterface({ input: process.stdin })
      rl.on('line', async line => {
        if (!line.trim()) return
        const m = /^@?([^\s:]+):?\s+([\s\S]+)$/.exec(line.trim())
        if (!m) return console.error('type "@name message"')
        try {
          const result = await client.send({ to: m[1], text: m[2] })
          if (result !== 'delivered') {
            const known = result === 'unknown_agent' || result === 'ambiguous' ? await client.list().catch(() => []) : []
            console.error(resultText(result, m[1], known))
          }
        } catch (err) {
          console.error(err.message)
        }
      })
      return
    }
    default:
      console.log(USAGE)
      if (cmd && cmd !== 'help' && cmd !== '--help') process.exit(1)
  }
}

main(process.argv.slice(2)).catch(err => fail(err.message))
