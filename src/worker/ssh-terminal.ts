import { homedir } from 'node:os'
import { join } from 'node:path'
import type { OrcaWorkerApi } from 'orca/worker'
import type { HostProfile } from '../shared/types.ts'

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
    ? `'${value.replace(/['\u2018\u2019\u201a\u201b]/g, '$&$&')}'`
    : `'${value.replace(/'/g, `'\\''`)}'`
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

export function buildSshCommand(input: SshCommandInput, shell: TerminalShell = 'powershell'): string {
  const host = input.host.trim()
  const username = input.username?.trim()
  if (!host || /\s/.test(host) || host.startsWith('-')) throw new Error('SSH 主机地址无效，无法打开终端。')
  if (username && (/[\s@]/.test(username) || username.startsWith('-'))) {
    throw new Error('SSH 用户名无效，无法打开终端。')
  }
  assertSafe('SSH 主机地址', host)
  if (username) assertSafe('SSH 用户名', username)

  const args: string[] = []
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

export async function openSshTerminal(
  orca: Pick<OrcaWorkerApi, 'host' | 'log'>,
  profile: HostProfile,
  remoteDir?: string,
  shell: TerminalShell = process.platform === 'win32' ? 'powershell' : 'posix'
): Promise<{ terminalId: string; focused: boolean }> {
  const { host } = orca
  if (profile.needsSshBinding) {
    throw new Error(`远程服务器“${profile.name}”尚未绑定 SSH 用户，请先在连接管理中完成绑定。`)
  }
  if (!host.has('terminal.create')) {
    throw new Error('当前 Orca 版本不支持由插件打开终端，请升级 Orca 后重试。')
  }
  const command = buildSshCommand(sshCommandInputForProfile(profile, remoteDir), shell)

  const [context, list] = await Promise.all([
    host.call('workspace.readContext', {}).catch(() => null),
    host.call('workspace.list', {}).catch(() => null)
  ])
  const workspaceId = pickLocalWorkspaceId(context, list?.workspaces)
  if (!workspaceId) {
    throw new Error('未找到可用的本地 Orca 工作区，请先在 Orca 中打开一个本地项目或文件夹后重试。')
  }

  let terminalId: string
  try {
    ;({ terminalId } = await host.call('terminal.create', {
      workspaceId,
      title: `SSH · ${profile.name}`,
      command
    }))
  } catch (error) {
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
  return { terminalId, focused }
}
