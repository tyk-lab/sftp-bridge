import { execFile } from 'node:child_process'
import { generateKeyPairSync, randomBytes } from 'node:crypto'
import { access, mkdtemp, readFile, rmdir, unlink } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'
import { assert, test } from 'orca/testing'
import ssh2, { type Connection } from 'ssh2'
import { createAskpassTicket, startSshAskpass } from '../src/worker/ssh-askpass.ts'
import { buildSshCommand, quoteShellArg, withAskpass } from '../src/worker/ssh-terminal.ts'

const exec = promisify(execFile)
const request = (url: string, token: string, method = 'GET') =>
  fetch(url, { method, headers: { Authorization: `Bearer ${token}` } })

test('SSH askpass rejects invalid token or method, then accepts one GET and closes', async () => {
  const ticket = await createAskpassTicket('test secret')
  try {
    assert.equal(new URL(ticket.url).hostname, '127.0.0.1')
    assert.match(ticket.token, /^[0-9a-f]{64}$/)
    assert.equal((await request(ticket.url, '0'.repeat(64))).status, 403)
    assert.equal((await request(ticket.url, ticket.token, 'POST')).status, 403)
    const result = await request(ticket.url, ticket.token)
    assert.equal(result.status, 200)
    assert.equal(result.headers.get('cache-control'), 'no-store')
    assert.equal(await result.text(), 'test secret')
    await ticket.closed
    await assert.rejects(() => request(ticket.url, ticket.token))
  } finally {
    ticket.close()
  }
})

test('unused SSH askpass ticket closes at the deadline', async () => {
  const ticket = await createAskpassTicket('test secret', 40)
  // Keep the test process alive while waiting for the unref'ed production timer.
  const guard = new AbortController()
  try {
    const closed = await Promise.race([
      ticket.closed.then(() => true),
      delay(2000, false, { signal: guard.signal })
    ])
    assert.equal(closed, true)
    await assert.rejects(() => request(ticket.url, ticket.token))
  } finally {
    guard.abort()
    ticket.close()
  }
})

if (process.platform === 'win32') {
  test('Windows OpenSSH consumes the askpass ticket through PowerShell 5.1 and pwsh when installed', async () => {
    const password = `本地测试 ${randomBytes(16).toString('hex')} &!"'$`
    const key = generateKeyPairSync('rsa', { modulusLength: 2048 })
      .privateKey.export({ type: 'pkcs1', format: 'pem' })
    const clients = new Set<Connection>()
    let logins = 0
    const server = new ssh2.Server({ hostKeys: [key] }, (client) => {
      clients.add(client)
      client.on('close', () => clients.delete(client))
      client.on('error', () => client.end())
      client.on('authentication', (ctx) => {
        if (ctx.method !== 'password' || ctx.username !== 'tester' || ctx.password !== password) {
          ctx.reject(['password'])
          return
        }
        logins++
        ctx.accept()
      })
      client.on('ready', () => client.on('session', (accept) => {
        accept().on('exec', (acceptExec) => {
          const stream = acceptExec()
          stream.exit(0)
          stream.end('authenticated')
        })
      }))
    })
    await new Promise<void>((resolve, reject) => {
      server.once('error', reject)
      server.listen(0, '127.0.0.1', resolve)
    })
    try {
      const shells = ['powershell.exe']
      if (await exec('where.exe', ['pwsh.exe']).then(() => true, () => false)) shells.push('pwsh.exe')
      const address = server.address()
      if (!address || typeof address === 'string') throw new Error('SSH test server has no port')
      for (const shell of shells) {
        await verifyOpenSsh(shell, address.port, password)
      }
      assert.equal(logins, shells.length)
    } finally {
      for (const client of clients) client.end()
      await new Promise<void>((resolve, reject) => server.close((error) => error ? reject(error) : resolve()))
    }
  })
}

async function verifyOpenSsh(shell: string, port: number, password: string): Promise<void> {
  const helperPath = fileURLToPath(new URL('../assets/ssh-askpass.cmd', import.meta.url))
  const ticket = await startSshAskpass(password, helperPath)
  const directory = await mkdtemp(join(tmpdir(), 'sftp-bridge-known-hosts-'))
  const hostFile = join(directory, 'known_hosts')
  try {
    const helper = await readFile(ticket.file, 'utf8')
    assert.ok(!helper.includes(password))
    assert.ok(!helper.includes(ticket.token))
    const input = { host: '127.0.0.1', username: 'tester', port }
    const ssh = buildSshCommand(input, 'powershell', true)
      .replace(/^ssh /, `ssh -F none -o ${quoteShellArg(`UserKnownHostsFile=${hostFile}`)} `)
    const command = withAskpass(`${ssh} probe`, 'powershell', ticket)
    assert.ok(!command.includes(password))
    const cleanupCheck = 'if ($env:SFTP_ASKPASS_URL -or $env:SFTP_ASKPASS_TOKEN -or '
      + '$env:SSH_ASKPASS -or $env:SSH_ASKPASS_REQUIRE) { exit 97 }'
    const script = `${command}; $sshExit = $LASTEXITCODE; ${cleanupCheck}; exit $sshExit`
    const env = { ...process.env }
    for (const name of ['SFTP_ASKPASS_URL', 'SFTP_ASKPASS_TOKEN', 'SSH_ASKPASS', 'SSH_ASKPASS_REQUIRE']) {
      delete env[name]
    }
    const { stdout } = await exec(shell, ['-NoProfile', '-NonInteractive', '-Command', script], {
      timeout: 20_000, windowsHide: true, env
    }).catch((error: Error & { code?: string | number; stderr?: string }) => {
      throw new Error(`${shell} exited with ${error.code}: ${error.stderr || ''}`)
    })
    assert.equal(stdout.trim(), 'authenticated')
    await assert.rejects(() => request(ticket.url, ticket.token))
  } finally {
    ticket.close()
    await Promise.all([
      ticket.disposed,
      unlink(hostFile).catch((error: NodeJS.ErrnoException) => {
        if (error.code !== 'ENOENT') throw error
      })
    ])
    await rmdir(directory)
    await assert.rejects(() => access(directory), /ENOENT/)
  }
}
