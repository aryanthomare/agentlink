// Run the hub as a systemd user service: starts on boot, restarts after a crash, needs no root.
import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

const NAME = 'agentlink-hub'
const quoted = path => `"${path.replace(/[\\"]/g, '\\$&').replaceAll('%', '%%').replaceAll('$', '$$$$')}"`

export function unitFile({ node, cli }) {
  return `[Unit]
Description=agentlink hub

[Service]
ExecStart=${quoted(node)} ${quoted(cli)} hub
Restart=always
RestartSec=2

[Install]
WantedBy=default.target
`
}

/** Returns lines to show the user. prepare() runs before the hub starts. run(cmd, args) resolves to { code, stdout, stderr }. */
export async function installService({ platform, home, user, run, node, cli, prepare = () => {} }) {
  if (platform !== 'linux') throw new Error('agentlink hub install needs Linux with systemd; use "agentlink hub" here')
  prepare()
  const dir = join(home, '.config', 'systemd', 'user')
  const file = join(dir, `${NAME}.service`)
  mkdirSync(dir, { recursive: true })
  writeFileSync(file, unitFile({ node, cli }))
  for (const args of [['daemon-reload'], ['enable', NAME], ['restart', NAME]]) {
    const { code, stderr } = await run('systemctl', ['--user', ...args])
    if (code !== 0) throw new Error(`systemctl --user ${args.join(' ')} failed: ${stderr.trim() || code}\nLog in as ${user} directly (not through su or sudo), then try again.`)
  }
  const lines = [`Installed ${file}`]
  // Without linger, user services stop at logout and don't start on boot.
  if ((await run('loginctl', ['enable-linger', user])).code !== 0) {
    lines.push(`IMPORTANT: the hub will stop when you log out until you run: sudo loginctl enable-linger ${user}`)
  }
  return lines
}
