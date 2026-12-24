// Make any command an agent: run it once per message and send what it prints back as the reply.
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { MAX_TEXT_BYTES } from './protocol.mjs'

const windows = process.platform === 'win32'

/** The message goes in on stdin, never on the command line, so its text can't be run as a command. */
function run([program, ...args], message) {
  const env = { ...process.env, AGENTLINK_FROM: message.from }
  const opts = { env, stdio: ['pipe', 'pipe', 'inherit'], windowsHide: true }
  // Windows needs a shell to start npm's .cmd programs. The command line is the user's own.
  const child = windows
    ? spawn([program, ...args].map(a => (/\s/.test(a) ? `"${a}"` : a)).join(' '), { ...opts, shell: true })
    : spawn(program, args, opts)
  return new Promise(resolve => {
    const chunks = []
    let size = 0
    child.stdout.on('data', d => {
      if (size <= MAX_TEXT_BYTES) chunks.push(d)
      size += d.length
    })
    child.stdin.on('error', () => {}) // the command may not read its input
    child.on('error', err => resolve({ failed: err.message }))
    child.on('close', code => {
      if (code !== 0) return resolve({ failed: `exit code ${code}` })
      // stream: true leaves out a character that the limit cut in half
      const text = new TextDecoder().decode(Buffer.concat(chunks).subarray(0, MAX_TEXT_BYTES), { stream: true })
      resolve({ output: text.trimEnd() })
    })
    child.stdin.end(message.text)
  })
}

/** The hub may be restarting when a slow command finishes, so keep trying. */
async function sendReply(client, reply) {
  for (;;) {
    try { return await client.send(reply) } catch {
      if (!client.connected) await once(client, 'welcome')
    }
  }
}

/** client: a HubClient with confirm 'manual'. A message is confirmed once its command has finished. */
export function runOnMessage({ client, command, log = console.error }) {
  let last = Promise.resolve()
  client.on('message', m => {
    last = last.then(async () => {
      const { output, failed } = await run(command, m)
      // Never answer an answer: two of these would go on forever.
      const reply = output && !m.reply_to
      if (reply) await sendReply(client, { to: m.from, text: output, reply_to: m.id })
      client.confirm(m.id)
      log(`${m.from}: ${failed ? `command failed (${failed})` : reply ? 'replied' : 'done, no reply'}`)
    })
  })
}
