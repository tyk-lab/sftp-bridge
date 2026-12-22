import { execFile } from 'node:child_process'
import { stat } from 'node:fs/promises'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'
import type { OrcaWorkerApi } from 'orca/worker'
import type { HostProfile, SshTerminalCredentials, SshTerminalResult } from '../shared/types.ts'
import { assertAskpassPassword, startSshAskpass } from './ssh-askpass.ts'

export const hostSecretKey = (hostId: string) => `host-secret:${hostId}`
export const terminalPasswordKey = (hostId: string) => `terminal-password:${hostId}`

export type TerminalShell = 'powershell' | 'posix'

export interface SshCommandInput {
  host: string
  username?: string
  port?: number
  identityFile?: string
  remoteDir?: string
}

// The command is typed into a terminal, so a line break or control byte would run as a separate command.
const UNSAFE_CHARS = /[\u0000-\u001f\u007f\u0085\u2028\u2029]/

const BARE_ARG: Record<TerminalShell, RegExp> = {
  powershell: /^[A-Za-z0-9_./\\:+=-][A-Za-z0-9_./\\:@+=-]*$/,
  posix: /^[A-Za-z0-9_./:+=-][A-Za-z0-9_./:@+=-]*$/
}

export function quoteShellArg(value: string, shell: TerminalShell = 'powershell'): string {
  if (BARE_ARG[shell].test(value)) return value
  // PowerShell also closes a single-quoted string at typographic quotes (U+2018..U+201B).
  return shell === 'powershell'
    ? powerShellString(value)
    : `'${value.replace(/'/g, `'\\''`)}'`
}

function powerShellString(value: string): string {
  return `'${value.replace(/['\u2018\u2019\u201a\u201b]/g, '$&$&')}'`
}

// Quoting for the remote POSIX shell. A literal `"` is spelled with printf because older
// PowerShell versions drop embedded double quotes when passing arguments to ssh.exe.
export function quoteRemotePath(path: string): string {
  return path
    .split('"')
    .map((part) => `'${part.replace(/'/g, `'\\''`)}'`)
    .join(`$(printf '\\042')`)
}

function assertSafe(label: string, value: string): void {
  if (UNSAFE_CHARS.test(value)) throw new Error(`${label}包含换行或控制字符，无法在终端中安全打开。`)
}

export function buildSshCommand(
  input: SshCommandInput, shell: TerminalShell = 'powershell', usePassword = false
): string {
  const host = input.host.trim()
  const username = input.username?.trim()
  if (!host || /\s/.test(host) || host.startsWith('-')) throw new Error('SSH 主机地址无效，无法打开终端。')
  if (username && (/[\s@]/.test(username) || username.startsWith('-'))) {
    throw new Error('SSH 用户名无效，无法打开终端。')
  }
  assertSafe('SSH 主机地址', host)
  if (username) assertSafe('SSH 用户名', username)

  const args: string[] = []
  if (usePassword) {
    // Passwords belong only to the destination. Disable jump hosts and other authentication prompts.
    args.push(
      '-o', 'PreferredAuthentications=password',
      '-o', 'NumberOfPasswordPrompts=1',
      '-o', 'StrictHostKeyChecking=accept-new',
      '-o', 'BatchMode=no',
      '-o', 'ProxyJump=none',
      '-o', 'ProxyCommand=none'
    )
  }
  const remoteDir = input.remoteDir && input.remoteDir !== '.' ? input.remoteDir : undefined
  if (remoteDir) {
    assertSafe('远端目录路径', remoteDir)
    args.push('-t')
  }
  if (input.port !== undefined && input.port !== 22) {
    if (!Number.isInteger(input.port) || input.port < 1 || input.port > 65535) {
      throw new Error('SSH 端口无效，无法打开终端。')
    }
    args.push('-p', String(input.port))
  }
  if (input.identityFile) {
    assertSafe('私钥路径', input.identityFile)
    args.push('-i', input.identityFile)
  }
  args.push(username ? `${username}@${host}` : host)
  if (remoteDir) {
    const target = remoteDir.startsWith('-') ? `./${remoteDir}` : remoteDir
    args.push(`cd ${quoteRemotePath(target)} && exec $SHELL -l`)
  }
  return ['ssh', ...args.map((arg) => quoteShellArg(arg, shell))].join(' ')
}

function expandHome(path: string, home: string): string {
  if (path === '~') return home
  return /^~[/\\]/.test(path) ? join(home, path.slice(2)) : path
}

export function sshCommandInputForProfile(
  profile: HostProfile,
  remoteDir?: string,
  home: string = homedir()
): SshCommandInput {
  const passwordAuth = profile.authMethod === 'password'
  // Same order the SFTP transport dials: live VPN address, then the ssh config alias or hostname.
  const host =
    profile.orcaVpnHost ||
    (passwordAuth ? profile.hostname || profile.sshAlias : profile.sshAlias || profile.hostname) ||
    profile.name
  return {
    host,
    username: profile.username || (profile.orcaVpnHost ? 'root' : undefined),
    port: profile.port,
    identityFile: !passwordAuth && profile.identityFile ? expandHome(profile.identityFile, home) : undefined,
    remoteDir
  }
}

const exec = promisify(execFile)
const probeOptions = { timeout: 2500, windowsHide: true }

async function hasSshKeyOrAgent(input: SshCommandInput): Promise<boolean> {
  const args = ['-G']
  if (input.username) args.push('-l', input.username)
  if (input.port) args.push('-p', String(input.port))
  if (input.identityFile) args.push('-i', input.identityFile)
  const config: string[] = await exec('ssh', [...args, '--', input.host.trim()], probeOptions)
    .then(({ stdout }) => stdout.split(/\r?\n/))
    .catch(() => [])
  if (config.includes('pubkeyauthentication no') || config.includes('pubkeyauthentication false')) return false
  const identityFiles = config.filter((line) => line.startsWith('identityfile '))
    .map((line) => line.slice('identityfile '.length))
  if (input.identityFile) identityFiles.push(input.identityFile)
  const existing = await Promise.all(identityFiles.map((file) =>
    stat(expandHome(file, homedir())).then((info) => info.isFile()).catch(() => false)
  ))
  if (existing.includes(true)) return true

  const agent = config.find((line) => line.startsWith('identityagent '))?.slice('identityagent '.length)
  if (agent === 'none') return false
  const socket = agent && agent !== 'SSH_AUTH_SOCK' ? expandHome(agent, homedir()) : process.env.SSH_AUTH_SOCK
  // Windows OpenSSH can use the default ssh-agent service without SSH_AUTH_SOCK.
  if (!socket && process.platform !== 'win32') return false
  const env = socket ? { ...process.env, SSH_AUTH_SOCK: socket } : process.env
  return exec('ssh-add', ['-l'], { ...probeOptions, env }).then(() => true, () => false)
}

export function withAskpass(
  command: string, shell: TerminalShell, ticket: { file: string; url: string; token: string }
): string {
  assertSafe('SSH 密码助手路径', ticket.file)
  const env = {
    SSH_ASKPASS: ticket.file,
    SSH_ASKPASS_REQUIRE: 'force',
    SFTP_ASKPASS_URL: ticket.url,
    SFTP_ASKPASS_TOKEN: ticket.token
  }
  const entries = Object.entries(env)
  if (shell === 'posix') {
    const settings = entries.map(([name, value]) => quoteShellArg(`${name}=${value}`, shell))
    return ['env', ...settings, command].join(' ')
  }
  const save = entries.map(([name]) => `$${name}=$env:${name}`).join('; ')
  const set = entries.map(([name, value]) => `$env:${name}=${powerShellString(value)}`).join('; ')
  const restore = entries.map(([name]) => `$env:${name}=$${name}`).join('; ')
  return `& { ${save}; try { ${set}; ${command} } finally { ${restore} } }`
}

export function pickLocalWorkspaceId(
  context: { workspaceId?: string } | null | undefined,
  workspaces: ReadonlyArray<{ id: string; hostId: string | null }> | null | undefined
): string | undefined {
  const focusedId = context?.workspaceId
  if (!workspaces) return focusedId
  const isLocal = (workspace: { hostId: string | null }) => !workspace.hostId || workspace.hostId === 'local'
  const focused = focusedId ? workspaces.find((workspace) => workspace.id === focusedId) : undefined
  if (focusedId && (!focused || isLocal(focused))) return focusedId
  return workspaces.find(isLocal)?.id
}

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

async function readTerminalPassword(
  orca: Pick<OrcaWorkerApi, 'secrets'>,
  profile: HostProfile,
  credentials?: SshTerminalCredentials
): Promise<string | undefined> {
  const passwordAuth = profile.authMethod === 'password'
  const key = passwordAuth ? hostSecretKey(profile.id) : terminalPasswordKey(profile.id)
  if (credentials) {
    assertAskpassPassword(credentials.password)
    if (credentials.remember) {
      try {
        await orca.secrets.set(key, credentials.password)
      } catch {
        throw new Error('无法在 Orca 中加密保存 SSH 密码。请检查系统密钥库，或取消勾选记住密码后重试。')
      }
      if (passwordAuth) profile.hasSecret = true
    }
    return credentials.password
  }
  try {
    return await orca.secrets.get(key) || undefined
  } catch {
    throw new Error('无法从 Orca 读取 SSH 密码，请检查插件密钥权限和系统密钥库。')
  }
}

export async function openSshTerminal(
  orca: Pick<OrcaWorkerApi, 'host' | 'log' | 'secrets'>,
  profile: HostProfile,
  { path, credentials, signal }: { path?: string; credentials?: SshTerminalCredentials; signal: AbortSignal }
): Promise<SshTerminalResult> {
  const { host } = orca
  if (profile.needsSshBinding) {
    throw new Error(`远程服务器“${profile.name}”尚未绑定 SSH 用户，请先在连接管理中完成绑定。`)
  }
  if (!host.has('terminal.create')) {
    throw new Error('当前 Orca 版本不支持由插件打开终端，请升级 Orca 后重试。')
  }
  const shell = process.platform === 'win32' ? 'powershell' : 'posix'
  const input = sshCommandInputForProfile(profile, path)
  let command = buildSshCommand(input, shell)

  const [context, list] = await Promise.all([
    host.call('workspace.readContext', {}).catch(() => null),
    host.call('workspace.list', {}).catch(() => null)
  ])
  const workspaceId = pickLocalWorkspaceId(context, list?.workspaces)
  if (!workspaceId) {
    throw new Error('未找到可用的本地 Orca 工作区，请先在 Orca 中打开一个本地项目或文件夹后重试。')
  }

  let askpass: Awaited<ReturnType<typeof startSshAskpass>> | undefined
  if (credentials || profile.authMethod === 'password' || !await hasSshKeyOrAgent(input)) {
    const password = await readTerminalPassword(orca, profile, credentials)
    if (!password) return { kind: 'passwordRequired' }
    const windowsHelper = shell === 'powershell'
      ? fileURLToPath(new URL('../assets/ssh-askpass.cmd', import.meta.url))
      : undefined
    askpass = await startSshAskpass(password, windowsHelper)
  }
  if (askpass) {
    const close = askpass.close
    signal.addEventListener('abort', close, { once: true })
    void askpass.disposed
      .catch((error) => orca.log(`清理 SSH 密码助手失败：${errorText(error)}`))
      .finally(() => signal.removeEventListener('abort', close))
    try {
      signal.throwIfAborted()
      command = withAskpass(buildSshCommand({ ...input, identityFile: undefined }, shell, true), shell, askpass)
    } catch (error) {
      close()
      throw error
    }
  }
  let terminalId: string
  try {
    ;({ terminalId } = await host.call('terminal.create', {
      workspaceId,
      title: `SSH · ${profile.name}`,
      command
    }, { signal }))
  } catch (error) {
    askpass?.close()
    const code = (error as { code?: string } | null)?.code
    const hint =
      code === 'capability_denied' || code === 'consent_required'
        ? '请在 Orca 插件设置中为 SFTP Bridge 授予终端权限后重试。'
        : ''
    throw new Error(`打开 SSH 终端失败：${errorText(error)}${hint ? `（${hint}）` : ''}`)
  }

  let focused = false
  if (host.has('terminal.focus')) {
    try {
      ;({ focused } = await host.call('terminal.focus', { terminalId }))
    } catch (error) {
      orca.log(`SSH 终端已创建，但聚焦失败：${errorText(error)}`)
    }
  }
  return { kind: 'opened', terminalId, focused }
}

export interface SshTerminalTracker {
  track(hostId: string, terminalId: string): void
  close(orca: Pick<OrcaWorkerApi, 'host' | 'log'>, hostId?: string): Promise<number>
}

export function createSshTerminalTracker(): SshTerminalTracker {
  const byHost = new Map<string, Set<string>>()

  return {
    track(hostId: string, terminalId: string) {
      let ids = byHost.get(hostId)
      if (!ids) {
        ids = new Set()
        byHost.set(hostId, ids)
      }
      ids.add(terminalId)
    },

    async close(orca: Pick<OrcaWorkerApi, 'host' | 'log'>, hostId?: string): Promise<number> {
      const terminalIds: string[] = []
      if (hostId) {
        const ids = byHost.get(hostId)
        if (ids) {
          terminalIds.push(...ids)
          byHost.delete(hostId)
        }
      } else {
        for (const ids of byHost.values()) {
          terminalIds.push(...ids)
        }
        byHost.clear()
      }

      if (terminalIds.length === 0 || !orca.host.has('terminal.close')) {
        return 0
      }

      let closed = 0
      await Promise.all(
        terminalIds.map(async (terminalId) => {
          try {
            await orca.host.call('terminal.close', { terminalId })
            closed++
          } catch (error) {
            // 终端可能已被用户手动关闭，记录日志但不阻断断开流程
            orca.log(`关闭 SSH 终端 ${terminalId} 失败：${errorText(error)}`)
          }
        })
      )
      return closed
    }
  }
}
