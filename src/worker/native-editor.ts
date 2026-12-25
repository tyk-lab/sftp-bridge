import { mkdir, writeFile } from 'node:fs/promises'
import { resolve } from 'node:path'
import type { OrcaWorkerApi } from 'orca/worker'
import { EditCache, EDIT_CACHE_TTL_MS, UneditableRemoteFile } from './edit-cache.ts'
import {
  cacheDirectory,
  defaultEditCacheDirectory,
  findCacheWorkspace,
  findLocalFileWorkspace,
  fromLocalVirtualPath,
  LOCAL_EDIT_HOST_ID,
  toLocalVirtualPath
} from './edit-cache-files.ts'
import { readLocalBytes } from './local-fs.ts'
import { setupCacheWorkspace } from './cache-workspace.ts'
import type { RemoteTransport } from './transport-types.ts'
import type { NativeEditorResult } from '../shared/types.ts'

export class NativeEditor {
  readonly cache: EditCache
  private readonly cleanupTimer: ReturnType<typeof setInterval>
  private workspaceSetup?: Promise<{ workspaceId: string }>

  constructor(
    private readonly orca: OrcaWorkerApi,
    private readonly resolveTransport: (hostId: string) => Promise<RemoteTransport>
  ) {
    this.cache = new EditCache({
      storage: orca.storage,
      upload: async (file, data) => {
        if (file.hostId === LOCAL_EDIT_HOST_ID) {
          await writeFile(fromLocalVirtualPath(file.remotePath), data)
          return
        }
        const transport = await resolveTransport(file.hostId)
        await transport.writeText(file.remotePath, data.toString('utf8'))
      },
      reportSync: (file, error) => {
        const displayPath = file.hostId === LOCAL_EDIT_HOST_ID ? fromLocalVirtualPath(file.remotePath) : file.remotePath
        void orca.host.call('notifications.show', {
          title: error
            ? (file.hostId === LOCAL_EDIT_HOST_ID ? '本地文件保存失败，已保留缓存修改' : 'SFTP 编辑保存失败，已保留本地修改')
            : (file.hostId === LOCAL_EDIT_HOST_ID ? '本地文件已保存' : 'SFTP 编辑已保存到远端'),
          body: error ? `${displayPath}\n${error}` : displayPath
        }).catch((err) => this.reportError(err))
      },
      reportError: (error) => this.reportError(error)
    })
    void this.clean()
    this.cleanupTimer = setInterval(() => {
      void this.clean({ expiresAt: Date.now() - EDIT_CACHE_TTL_MS })
    }, 60 * 60 * 1000)
    this.cleanupTimer.unref()
  }

  private reportError(error: unknown): void {
    this.orca.log(`SFTP 编辑缓存：${error instanceof Error ? error.message : String(error)}`)
  }

  async clean(filter?: { hostId?: string; expiresAt?: number }): Promise<void> {
    await this.cache.clean(filter).catch((error) => this.reportError(error))
  }

  retryHost(hostId: string): void {
    void this.cache.retryHost(hostId).catch((error) => this.reportError(error))
  }

  private async cacheDirectory(): Promise<string> {
    const setting = await this.orca.settings.get('editCacheDirectory')
    return cacheDirectory(typeof setting === 'string' ? setting : '')
  }

  async setupCacheWorkspace(): Promise<{ workspaceId: string }> {
    this.workspaceSetup ??= this.cacheDirectory()
      .then((directory) => setupCacheWorkspace(this.orca.host, directory))
      .finally(() => { this.workspaceSetup = undefined })
    return this.workspaceSetup
  }

  async open(hostId: string, path: string, maxBytes: number): Promise<NativeEditorResult> {
    const { host } = this.orca
    let directory = defaultEditCacheDirectory
    let remoteError: { value: unknown } | undefined
    try {
      directory = await this.cacheDirectory()
      if (!host.has('editor.open') || !host.has('workspace.open') || !host.has('workspace.list')) {
        return { kind: 'fallback', reason: 'unavailable', directory }
      }
      const { workspaces } = await host.call('workspace.list', {})
      const workspaceId = findCacheWorkspace(directory, workspaces)
      if (!workspaceId) {
        await mkdir(directory, { recursive: true })
        return { kind: 'fallback', reason: 'workspaceMissing', directory }
      }
      const transport = await this.resolveTransport(hostId)
      const remotePath = path.startsWith('/') ? path : await transport.realpath(path)
      await this.cache.open(directory, hostId, remotePath, maxBytes, async () => {
        try {
          return await transport.readBytes(remotePath, maxBytes)
        } catch (error) {
          remoteError = { value: error }
          throw error
        }
      }, async (relativePath) => {
        await host.call('editor.open', { workspaceId, path: relativePath })
      })
      // Opening a tab and showing its workspace are separate host operations.
      try {
        await host.call('workspace.open', { workspaceId })
        return { kind: 'opened' }
      } catch (error) {
        this.reportError(error)
        return { kind: 'opened', showWorkspaceManually: true, directory }
      }
    } catch (error) {
      if (remoteError) throw remoteError.value
      if (error instanceof UneditableRemoteFile) throw error
      this.reportError(error)
      return { kind: 'fallback', reason: 'failed', directory }
    }
  }

  async openLocal(path: string, maxBytes: number): Promise<NativeEditorResult> {
    const { host } = this.orca
    let directory = defaultEditCacheDirectory
    let localError: { value: unknown } | undefined
    try {
      directory = await this.cacheDirectory()
      if (!host.has('editor.open') || !host.has('workspace.open') || !host.has('workspace.list')) {
        return { kind: 'fallback', reason: 'unavailable', directory }
      }
      const absPath = resolve(path)
      const { workspaces } = await host.call('workspace.list', {})

      // 优先直接在文件所属的现有本地 Orca 工作区中打开原文件，无需缓存复制
      const direct = findLocalFileWorkspace(absPath, workspaces)
      if (direct) {
        await host.call('editor.open', { workspaceId: direct.workspaceId, path: direct.relativePath })
        try {
          await host.call('workspace.open', { workspaceId: direct.workspaceId })
          return { kind: 'opened' }
        } catch (error) {
          this.reportError(error)
          return { kind: 'opened', showWorkspaceManually: true, directory: absPath }
        }
      }

      // 若文件不在任何已打开的本地工作区中，则借用 SFTP 编辑缓存工作区打开并自动回写原文件
      const workspaceId = findCacheWorkspace(directory, workspaces)
      if (!workspaceId) {
        await mkdir(directory, { recursive: true })
        return { kind: 'fallback', reason: 'workspaceMissing', directory }
      }
      const virtualPath = toLocalVirtualPath(absPath)
      await this.cache.open(directory, LOCAL_EDIT_HOST_ID, virtualPath, maxBytes, async () => {
        try {
          return await readLocalBytes(absPath, maxBytes)
        } catch (error) {
          localError = { value: error }
          throw error
        }
      }, async (relativePath) => {
        await host.call('editor.open', { workspaceId, path: relativePath })
      })
      try {
        await host.call('workspace.open', { workspaceId })
        return { kind: 'opened' }
      } catch (error) {
        this.reportError(error)
        return { kind: 'opened', showWorkspaceManually: true, directory }
      }
    } catch (error) {
      if (localError) throw localError.value
      if (error instanceof UneditableRemoteFile) throw error
      this.reportError(error)
      return { kind: 'fallback', reason: 'failed', directory }
    }
  }

  async shutdown(): Promise<void> {
    clearInterval(this.cleanupTimer)
    await this.cache.shutdown()
  }
}
