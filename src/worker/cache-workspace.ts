import { execFile } from 'node:child_process'
import { mkdirSync } from 'node:fs'
import { extname } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { promisify } from 'node:util'
import type { OrcaWorkerApi } from 'orca/worker'
import { findCacheWorkspace } from './edit-cache-files.ts'

const exec = promisify(execFile)

async function registerFolder(directory: string): Promise<void> {
  const windows = process.platform === 'win32'
  const launcher = process.env.ORCA_CLI_COMMAND || (windows ? 'orca.exe' : 'orca')
  const args = ['repo', 'add', '--path', directory, '--kind', 'folder', '--environment', 'local']
  const options = { timeout: 8000, windowsHide: true }
  const extension = extname(launcher).toLowerCase()
  if (!windows || (extension !== '.cmd' && extension !== '.bat')) {
    try {
      await exec(launcher, args, options)
      return
    } catch (error) {
      if (!windows || (error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
    }
  }

  // Batch wrappers reparse their arguments. Guard cmd syntax and keep native exe as the first choice.
  const batch = /\.(cmd|bat)$/i.test(launcher) ? launcher : 'orca.cmd'
  if (/["%&|<>^!\r\n]/.test(batch + directory)) {
    throw new Error('当前 Orca 批处理启动器无法处理此路径，请使用原生 orca.exe。')
  }
  await exec(process.env.ComSpec || 'cmd.exe', [
    '/d', '/v:off', '/s', '/c',
    `""${batch}" repo add --path "${directory}" --kind folder --environment local"`
  ], { ...options, windowsVerbatimArguments: true })
}

export async function setupCacheWorkspace(
  host: OrcaWorkerApi['host'],
  directory: string,
  register = registerFolder,
  wait: (ms: number) => Promise<void> = delay
): Promise<{ workspaceId: string }> {
  if (!host.has('workspace.list')) throw new Error('当前 Orca 版本不支持查询工作区。')
  const lookup = async () => findCacheWorkspace(directory, (await host.call('workspace.list', {})).workspaces)
  try {
    mkdirSync(directory, { recursive: true })
    const existing = await lookup()
    if (existing) return { workspaceId: existing }
    await register(directory)
    for (let attempt = 0; attempt < 20; attempt++) {
      const workspaceId = await lookup()
      if (workspaceId) return { workspaceId }
      await wait(250)
    }
    throw new Error('已调用 Orca，但工作区列表尚未出现该缓存目录，请确认 Orca 中的项目状态后重试。')
  } catch (error) {
    const detail = error as Error & { stderr?: string; code?: string; killed?: boolean }
    const reason = detail.killed ? 'Orca CLI 注册超时。'
      : detail.code === 'ENOENT' ? '找不到 Orca CLI 或缓存目录。'
      : detail.stderr?.trim() || detail.message || String(error)
    throw new Error(`配置编辑缓存工作区失败：${reason}`)
  }
}
