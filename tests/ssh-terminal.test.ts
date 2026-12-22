import { generateKeyPairSync } from 'node:crypto'
import { mkdtemp, rmdir, unlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { assert, hostError, mockHost, mountWorker, test } from 'orca/testing'
import '../src/protocol.ts'
import type { HostProfile } from '../src/shared/types.ts'
import {
  buildSshCommand,
  pickLocalWorkspaceId,
  quoteRemotePath,
  quoteShellArg,
  sshCommandInputForProfile
} from '../src/worker/ssh-terminal.ts'
import * as workerMod from '../dist/worker.mjs'

test('buildSshCommand adds port, user and host, and omits the default port', () => {
  assert.equal(buildSshCommand({ host: 'example.com', username: 'deploy', port: 22 }), 'ssh deploy@example.com')
  assert.equal(buildSshCommand({ host: 'example.com', username: 'deploy' }), 'ssh deploy@example.com')
  assert.equal(
    buildSshCommand({ host: '10.0.0.5', username: 'root', port: 2222 }),
    'ssh -p 2222 root@10.0.0.5'
  )
  assert.equal(buildSshCommand({ host: 'my-alias' }), 'ssh my-alias')
})

test('buildSshCommand quotes the private key path for PowerShell', () => {
  assert.equal(
    buildSshCommand({ host: 'h', username: 'u', port: 2200, identityFile: 'C:\\Users\\me\\.ssh\\id_ed25519' }),
    'ssh -p 2200 -i C:\\Users\\me\\.ssh\\id_ed25519 u@h'
  )
  assert.equal(
    buildSshCommand({ host: 'h', username: 'u', identityFile: "C:\\Users\\O'Brien $x\\my key" }),
    "ssh -i 'C:\\Users\\O''Brien $x\\my key' u@h"
  )
})

test('buildSshCommand enters the remote directory without PowerShell expanding $SHELL', () => {
  assert.equal(
    buildSshCommand({ host: 'h', username: 'u', remoteDir: '/var/www' }),
    "ssh -t u@h 'cd ''/var/www'' && exec $SHELL -l'"
  )
  assert.equal(
    buildSshCommand({ host: 'h', username: 'u', port: 2222, identityFile: '/k/id', remoteDir: "/srv/my app/it's $HOME `x`; rm -rf" }),
    "ssh -t -p 2222 -i /k/id u@h 'cd ''/srv/my app/it''\\''''s $HOME `x`; rm -rf'' && exec $SHELL -l'"
  )
  assert.equal(buildSshCommand({ host: 'h', remoteDir: '.' }), 'ssh h')
})

test('remote paths keep double quotes and typographic quotes out of the PowerShell parser', () => {
  assert.equal(quoteRemotePath('/a "b" c'), `'/a '$(printf '\\042')'b'$(printf '\\042')' c'`)
  assert.ok(!buildSshCommand({ host: 'h', remoteDir: '/a "b"' }).includes('"'))
  assert.equal(quoteShellArg('a\u2019b'), "'a\u2019\u2019b'")
  assert.equal(quoteShellArg('@splat'), "'@splat'")
  assert.equal(quoteShellArg("it's", 'posix'), `'it'\\''s'`)
  assert.equal(
    buildSshCommand({ host: 'h', remoteDir: "/it's" }, 'posix'),
    `ssh -t h 'cd '\\''/it'\\''\\'\\'''\\''s'\\'' && exec $SHELL -l'`
  )
})

test('buildSshCommand refuses values that could run something else', () => {
  assert.throws(() => buildSshCommand({ host: '-oProxyCommand=calc' }), /主机/)
  assert.throws(() => buildSshCommand({ host: 'h', username: '-l' }), /用户名/)
  assert.throws(() => buildSshCommand({ host: 'h', remoteDir: '/a\nwhoami' }), /控制字符/)
  assert.throws(() => buildSshCommand({ host: 'h', port: 70000 }), /端口/)
})

test('sshCommandInputForProfile follows the auth method of the connection', () => {
  const base: HostProfile = {
    id: 'manual:1',
    name: 'web',
    kind: 'manual',
    sourceLabel: 'Manual',
    hostname: 'web.example.com',
    port: 2222,
    username: 'deploy',
    identityFile: '~/.ssh/id_web',
    authMethod: 'key'
  }
  const key = sshCommandInputForProfile(base, '/srv', '/home/me')
  assert.equal(key.host, 'web.example.com')
  assert.equal(key.username, 'deploy')
  assert.equal(key.port, 2222)
  assert.ok(key.identityFile && /^[\\/]home[\\/]me[\\/]\.ssh[\\/]id_web$/.test(key.identityFile))
  assert.equal(key.remoteDir, '/srv')

  assert.equal(sshCommandInputForProfile({ ...base, authMethod: 'password' }).identityFile, undefined)
  assert.equal(sshCommandInputForProfile({ ...base, authMethod: 'openssh', sshAlias: 'web-alias' }).host, 'web-alias')
  const vpn = sshCommandInputForProfile({ ...base, username: undefined, orcaVpnHost: '100.64.0.9', sshAlias: 'x' })
  assert.equal(vpn.host, '100.64.0.9')
  assert.equal(vpn.username, 'root')
})

test('pickLocalWorkspaceId prefers the focused local workspace and falls back to a local one', () => {
  const list = [
    { id: 'remote', hostId: 'ssh:1' },
    { id: 'local-a', hostId: 'local' },
    { id: 'local-b', hostId: null }
  ]
  assert.equal(pickLocalWorkspaceId({ workspaceId: 'local-b' }, list), 'local-b')
  assert.equal(pickLocalWorkspaceId({ workspaceId: 'remote' }, list), 'local-a')
  assert.equal(pickLocalWorkspaceId(null, list), 'local-a')
  assert.equal(pickLocalWorkspaceId({ workspaceId: 'focused' }, null), 'focused')
  assert.equal(pickLocalWorkspaceId(null, [{ id: 'remote', hostId: 'ssh:1' }]), undefined)
  assert.equal(pickLocalWorkspaceId(null, null), undefined)
})

const workspaces = [
  { id: 'ws-remote', kind: 'folder', name: 'r', path: '/r', branch: null, hostId: 'ssh:1' },
  { id: 'ws-local', kind: 'folder', name: 'l', path: 'C:\\l', branch: null, hostId: 'local' }
]
const manualHost = {
  name: 'Prod',
  hostname: 'prod.example.com',
  port: 2222,
  username: 'deploy',
  authMethod: 'password' as const,
  password: 'synthetic-test-password'
}

async function consumePasswordTicket(command: string): Promise<string> {
  const url = command.match(/SFTP_ASKPASS_URL='?(http:\/\/127\.0\.0\.1:\d+\/password)/)?.[1]
  const token = command.match(/SFTP_ASKPASS_TOKEN='?([a-f0-9]{64})/)?.[1]
  assert.ok(url && token)
  const response = await fetch(url!, { headers: { Authorization: `Bearer ${token}` } })
  assert.equal(response.status, 200)
  return response.text()
}

test('terminal.openSsh creates and focuses a terminal in a local workspace', async () => {
  const host = mockHost({
    results: {
      'workspace.readContext': { workspaceId: 'ws-remote', branch: '', displayName: 'r', terminals: [] },
      'workspace.list': { workspaces, truncated: false },
      'statusBar.update': { ok: true },
      'terminal.create': { terminalId: 'term-1' },
      'terminal.focus': { focused: true }
    }
  })
  const worker = await mountWorker(workerMod, { host })
  try {
    const saved = await worker.request('hosts.save', manualHost)
    const res = await worker.request('terminal.openSsh', { hostId: saved.host.id, path: '/srv/my app' })
    assert.deepEqual(res, { kind: 'opened', terminalId: 'term-1', focused: true })
    const created = host.callsOf('terminal.create')[0] as { workspaceId: string; title: string; command: string }
    assert.equal(created.workspaceId, 'ws-local')
    assert.equal(created.title, 'SSH · Prod')
    assert.match(created.command, /ssh .* -t -p 2222 deploy@prod\.example\.com 'cd .*\/srv\/my app.* && exec \$SHELL -l'/)
    assert.ok(!created.command.includes(manualHost.password))
    assert.equal(await consumePasswordTicket(created.command), manualHost.password)
    assert.deepEqual(host.callsOf('terminal.focus'), [{ terminalId: 'term-1' }])
    assert.deepEqual(worker.refusals, [])
  } finally {
    await worker.deactivate()
  }
})

test('terminal.openSsh requests a missing password and remembers it through Orca secrets', async () => {
  const host = mockHost({
    results: {
      'workspace.list': { workspaces, truncated: false },
      'statusBar.update': { ok: true },
      'terminal.create': { terminalId: 'term-2' },
      'terminal.focus': { focused: true }
    }
  })
  const worker = await mountWorker(workerMod, { host })
  const password = 'first-login-test-only'
  try {
    const saved = await worker.request('hosts.save', { ...manualHost, password: undefined })
    const input = { hostId: saved.host.id, path: '/srv' }
    const key = `host-secret:${input.hostId}`
    assert.deepEqual(await worker.request('terminal.openSsh', input), { kind: 'passwordRequired' })
    assert.equal(host.callsOf('terminal.create').length, 0)

    const ephemeral = await worker.request('terminal.openSsh', {
      ...input, credentials: { password, remember: false }
    })
    assert.equal(ephemeral.kind, 'opened')
    assert.equal(host.data().secrets[key], undefined)
    const created = host.callsOf('terminal.create') as { command: string }[]
    assert.equal(await consumePasswordTicket(created[0].command), password)

    await worker.request('terminal.openSsh', { ...input, credentials: { password, remember: true } })
    assert.equal(host.data().secrets[key], password)
    assert.ok(!JSON.stringify(host.data().storage).includes(password))
    assert.equal(await consumePasswordTicket((host.callsOf('terminal.create')[1] as { command: string }).command),
      password)

    assert.equal((await worker.request('terminal.openSsh', input)).kind, 'opened')
    const reused = host.callsOf('terminal.create')[2] as { command: string }
    assert.ok(!reused.command.includes(password))
    assert.equal(await consumePasswordTicket(reused.command), password)
  } finally {
    await worker.deactivate()
  }
})

test('terminal.openSsh keeps direct SSH for a connection with a local private key', async () => {
  const host = mockHost({
    results: {
      'workspace.list': { workspaces, truncated: false },
      'statusBar.update': { ok: true },
      'terminal.create': { terminalId: 'key-term' },
      'terminal.focus': { focused: true }
    }
  })
  const worker = await mountWorker(workerMod, { host })
  const directory = await mkdtemp(join(tmpdir(), 'sftp-bridge-key-test-'))
  const identityFile = join(directory, 'id_ed25519')
  try {
    const { privateKey } = generateKeyPairSync('ed25519')
    await writeFile(identityFile, privateKey.export({ type: 'pkcs8', format: 'pem' }), {
      flag: 'wx', mode: 0o600
    })
    const saved = await worker.request('hosts.save', {
      ...manualHost, password: undefined, authMethod: 'key', identityFile
    })
    const result = await worker.request('terminal.openSsh', { hostId: saved.host.id })
    assert.deepEqual(result, { kind: 'opened', terminalId: 'key-term', focused: true })
    const created = host.callsOf('terminal.create')[0] as { command: string }
    assert.ok(created.command.startsWith('ssh -p 2222 -i '))
    assert.ok(!created.command.includes('SSH_ASKPASS'))
  } finally {
    await worker.deactivate()
    await unlink(identityFile)
    await rmdir(directory)
  }
})

test('terminal.openSsh reports a Chinese error without a local workspace or when create fails', async () => {
  const noWorkspace = mockHost({
    results: {
      'workspace.readContext': null,
      'workspace.list': { workspaces: [workspaces[0]], truncated: false },
      'statusBar.update': { ok: true }
    }
  })
  const first = await mountWorker(workerMod, { host: noWorkspace })
  try {
    const saved = await first.request('hosts.save', manualHost)
    await assert.rejects(() => first.request('terminal.openSsh', { hostId: saved.host.id }), /未找到可用的本地 Orca 工作区/)
    assert.equal(noWorkspace.callsOf('terminal.create').length, 0)
    await assert.rejects(() => first.request('terminal.openSsh', { hostId: 'manual:missing' }), /未找到该远程主机/)
  } finally {
    await first.deactivate()
  }

  const failing = mockHost({
    results: {
      'workspace.readContext': null,
      'workspace.list': { workspaces, truncated: false },
      'statusBar.update': { ok: true },
      'terminal.create': () => {
        throw hostError('action_failed', 'pty spawn failed')
      }
    }
  })
  const second = await mountWorker(workerMod, { host: failing })
  try {
    const saved = await second.request('hosts.save', manualHost)
    await assert.rejects(
      () => second.request('terminal.openSsh', { hostId: saved.host.id }),
      /打开 SSH 终端失败：.*pty spawn failed/
    )
  } finally {
    await second.deactivate()
  }
})

test('connection.disconnect closes only the disconnected host SSH terminals and tolerates already-closed ones', async () => {
  let seq = 0
  const host = mockHost({
    results: {
      'workspace.list': { workspaces, truncated: false },
      'statusBar.update': { ok: true },
      'terminal.create': () => ({ terminalId: `term-${++seq}` }),
      'terminal.focus': { focused: true },
      'terminal.close': (params: { terminalId: string }) => {
        if (params.terminalId === 'term-2') {
          throw hostError('action_failed', 'terminal already closed')
        }
        return { closed: true }
      }
    }
  })
  const worker = await mountWorker(workerMod, { host })
  try {
    const hostA = (await worker.request('hosts.save', { ...manualHost, name: 'Host A', hostname: '10.0.1.1' })).host
    const hostB = (await worker.request('hosts.save', { ...manualHost, name: 'Host B', hostname: '10.0.1.2' })).host

    assert.equal((await worker.request('terminal.openSsh', { hostId: hostA.id })).kind, 'opened')
    assert.equal((await worker.request('terminal.openSsh', { hostId: hostA.id })).kind, 'opened')
    assert.equal((await worker.request('terminal.openSsh', { hostId: hostB.id })).kind, 'opened')

    // Disconnect only hostA: term-1 and term-2 should be closed; term-3 (hostB) stays open.
    await worker.request('connection.disconnect', { hostId: hostA.id })
    assert.deepEqual(
      (host.callsOf('terminal.close') as { terminalId: string }[]).map((c) => c.terminalId).sort(),
      ['term-1', 'term-2']
    )

    // Disconnecting hostA again does not retry already-cleared terminal IDs.
    await worker.request('connection.disconnect', { hostId: hostA.id })
    assert.equal(host.callsOf('terminal.close').length, 2)

    // Disconnect all closes remaining hostB terminal.
    await worker.request('connection.disconnect', {})
    assert.deepEqual(
      (host.callsOf('terminal.close') as { terminalId: string }[]).map((c) => c.terminalId).sort(),
      ['term-1', 'term-2', 'term-3']
    )
  } finally {
    await worker.deactivate()
  }
})

test('hosts.delete closes SSH terminals opened for the deleted host', async () => {
  const host = mockHost({
    results: {
      'workspace.list': { workspaces, truncated: false },
      'statusBar.update': { ok: true },
      'terminal.create': { terminalId: 'term-del' },
      'terminal.focus': { focused: true },
      'terminal.close': { closed: true }
    }
  })
  const worker = await mountWorker(workerMod, { host })
  try {
    const saved = await worker.request('hosts.save', manualHost)
    assert.equal((await worker.request('terminal.openSsh', { hostId: saved.host.id })).kind, 'opened')

    await worker.request('hosts.delete', { hostId: saved.host.id })
    assert.deepEqual(host.callsOf('terminal.close'), [{ terminalId: 'term-del' }])
  } finally {
    await worker.deactivate()
  }
})
