import { isUtf8 } from 'node:buffer'
import { unwatchFile, watchFile, type Stats, type StatWatcher } from 'node:fs'
import { lstat, unlink, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import type { OrcaWorkerApi } from 'orca/worker'
import { looksBinary } from '../shared/file-utils.ts'
import {
  cacheFilePath,
  cacheRelativePath,
  digest,
  isMissing,
  normalizeWorkspacePath,
  pruneCacheDirectories,
  readCacheFile
} from './edit-cache-files.ts'

export const EDIT_CACHE_TTL_MS = 24 * 60 * 60 * 1000
const METADATA_PREFIX = 'sftp.editCache.v1.'

type CacheRecord = {
  root: string
  hostId: string
  remotePath: string
  syncedHash: string
  active: boolean
  uploadPending: boolean
  touchedAt: number
  maxBytes: number
}

type CacheEntry = {
  record: CacheRecord
  relativePath: string
  openVersion: number
  busy?: Promise<unknown>
  stopWatching?: () => void
  debounce?: ReturnType<typeof setTimeout>
}

type CacheCleanup = { removed: number; kept: number; errors: number }

export interface EditCacheOptions {
  storage: Pick<OrcaWorkerApi['storage'], 'keys' | 'get' | 'set' | 'delete'>
  upload: (file: CacheRecord, data: Buffer) => Promise<void>
  reportSync: (file: CacheRecord, error?: string) => void
  reportError: (error: unknown) => void
  debounceMs?: number
  watchIntervalMs?: number
}

function cacheKey(root: string, relativePath: string): string {
  return METADATA_PREFIX + digest(`${normalizeWorkspacePath(root)}\0${relativePath}`)
}

function decodeRecord(raw: unknown): CacheRecord | undefined {
  const record = raw as Partial<CacheRecord> | null
  if (record && typeof record.root === 'string' && typeof record.hostId === 'string'
      && typeof record.remotePath === 'string' && /^[a-f0-9]{64}$/.test(record.syncedHash ?? '')
      && typeof record.active === 'boolean' && typeof record.uploadPending === 'boolean'
      && Number.isFinite(record.touchedAt)
      && Number.isInteger(record.maxBytes) && record.maxBytes! > 0 && record.maxBytes! <= 4 * 1024 * 1024) {
    return record as CacheRecord
  }
  return undefined
}

export function isEditableBytes(data: Buffer): boolean {
  return !looksBinary(data) && isUtf8(data)
}

export class EditCache {
  private readonly entries = new Map<string, CacheEntry>()
  private readonly ready: Promise<void>
  private closed = false

  constructor(private readonly options: EditCacheOptions) {
    this.ready = this.restore()
    void this.ready.catch(options.reportError)
  }

  private async restore(): Promise<void> {
    const { storage } = this.options
    for (const key of await storage.keys()) {
      if (!key.startsWith(METADATA_PREFIX)) continue
      const record = decodeRecord(await storage.get(key))
      if (!record) continue
      const relativePath = cacheRelativePath(record.hostId, record.remotePath)
      if (cacheKey(record.root, relativePath) !== key) continue
      const entry: CacheEntry = { record, relativePath, openVersion: 0 }
      this.entries.set(key, entry)
      if (record.active && !this.closed) this.watch(entry)
    }
  }

  private async save(key: string, entry: CacheEntry, record: CacheRecord): Promise<void> {
    await this.options.storage.set(key, record)
    entry.record = record
  }

  private run<T>(entry: CacheEntry, action: () => Promise<T>): Promise<T> {
    const pending = (entry.busy ?? Promise.resolve()).then(action, action)
    entry.busy = pending
    const release = () => {
      if (entry.busy === pending) entry.busy = undefined
    }
    void pending.then(release, release)
    return pending
  }

  async open(
    root: string,
    hostId: string,
    remotePath: string,
    maxBytes: number,
    fetch: () => Promise<Buffer>,
    openInEditor: (relativePath: string) => Promise<void>
  ): Promise<void> {
    await this.ready
    if (this.closed) throw new Error('本地编辑缓存已关闭。')
    const relativePath = cacheRelativePath(hostId, remotePath)
    const key = cacheKey(root, relativePath)
    let entry = this.entries.get(key)
    if (!entry) {
      entry = {
        record: {
          root, hostId, remotePath, maxBytes, active: false,
          uploadPending: false, syncedHash: '', touchedAt: 0
        },
        relativePath,
        openVersion: 0
      }
      this.entries.set(key, entry)
    }
    const file = entry
    file.openVersion++
    await this.run(file, async () => {
      if (this.closed) throw new Error('本地编辑缓存已关闭。')
      let previous
      try {
        previous = await readCacheFile(file.record.root, relativePath, file.record.maxBytes)
      } catch (error) {
        if (!isMissing(error) || file.record.active) throw error
      }
      if (previous && !file.record.syncedHash) throw new Error('缓存目录内已有同名文件。')
      const pending = file.record.uploadPending || (previous && digest(previous.data) !== file.record.syncedHash)
      if (!file.record.active && !pending) {
        const data = await fetch()
        if (data.length > maxBytes || !isEditableBytes(data)) throw new UneditableRemoteFile()
        const path = await cacheFilePath(file.record.root, relativePath, true)
        if (previous && digest(data) !== file.record.syncedHash) {
          await this.unlinkUnchanged(previous)
        }
        if (!previous || digest(data) !== file.record.syncedHash) {
          await writeFile(path, data, { flag: 'wx', mode: 0o600 })
        }
        await this.save(key, file, { ...file.record, maxBytes, syncedHash: digest(data), touchedAt: Date.now() })
      }
      const wasActive = file.record.active
      await this.save(key, file, { ...file.record, active: true, touchedAt: Date.now() })
      this.watch(file)
      try {
        await openInEditor(relativePath)
        this.schedule(key, file)
      } catch (error) {
        if (!wasActive) {
          await this.save(key, file, { ...file.record, active: false })
          this.stopWatching(file)
        }
        throw error
      }
    }).finally(() => {
      if (!file.busy && !file.record.syncedHash) this.entries.delete(key)
    })
  }

  private watch(entry: CacheEntry): void {
    if (entry.stopWatching || this.closed) return
    const { root } = entry.record
    const path = join(root, entry.relativePath)
    const key = cacheKey(root, entry.relativePath)
    const changed = (current: Stats, previous: Stats) => {
      // Ignore access-time updates from our own reads as well as transient rename gaps.
      if (current.nlink && (current.ino !== previous.ino || current.size !== previous.size
          || current.mtimeMs !== previous.mtimeMs || current.ctimeMs !== previous.ctimeMs)) {
        this.schedule(key, entry)
      }
    }
    const watcher: StatWatcher = watchFile(path, {
      persistent: false,
      interval: this.options.watchIntervalMs ?? 500
    }, changed)
    watcher.on('error', this.options.reportError)
    entry.stopWatching = () => {
      unwatchFile(path, changed)
      watcher.off('error', this.options.reportError)
    }
  }

  private schedule(key: string, entry: CacheEntry): void {
    if (this.closed || !entry.record.active) return
    clearTimeout(entry.debounce)
    entry.debounce = setTimeout(() => {
      entry.debounce = undefined
      void this.run(entry, () => this.sync(key, entry)).catch(this.options.reportError)
    }, this.options.debounceMs ?? 450)
    entry.debounce.unref?.()
  }

  private async sync(key: string, entry: CacheEntry): Promise<boolean> {
    if (this.closed || !entry.record.active) return false
    try {
      const { data } = await readCacheFile(entry.record.root, entry.relativePath, entry.record.maxBytes)
      const hash = digest(data)
      if (hash !== entry.record.syncedHash || entry.record.uploadPending) {
        if (!isEditableBytes(data)) throw new Error('文件内容必须是 UTF-8 文本。')
        if (!entry.record.uploadPending) {
          await this.save(key, entry, { ...entry.record, uploadPending: true })
        }
        await this.options.upload(entry.record, data)
        await this.save(key, entry, {
          ...entry.record, syncedHash: hash, uploadPending: false, touchedAt: Date.now()
        })
        this.options.reportSync(entry.record)
      }
      return true
    } catch (error) {
      this.options.reportSync(entry.record, error instanceof Error ? error.message : String(error))
      return false
    }
  }

  async retryHost(hostId: string): Promise<void> {
    await this.ready
    for (const [key, entry] of this.entries) {
      if (entry.record.hostId === hostId) this.schedule(key, entry)
    }
  }

  async releaseClosedEditors(): Promise<{ released: number; kept: number }> {
    await this.ready
    const result = { released: 0, kept: 0 }
    const active = [...this.entries].filter(([, entry]) => entry.record.active)
      .map(([key, entry]) => ({ key, entry, openVersion: entry.openVersion }))
    for (const { key, entry, openVersion } of active) {
      if (this.closed) break
      await this.run(entry, async () => {
        if (!entry.record.active || entry.openVersion !== openVersion) return
        if (!(await this.sync(key, entry))) {
          result.kept++
          return
        }
        if (entry.openVersion !== openVersion) return
        await this.save(key, entry, { ...entry.record, active: false, touchedAt: Date.now() })
        this.stopWatching(entry)
        result.released++
      })
    }
    return result
  }

  private stopWatching(entry: CacheEntry): void {
    clearTimeout(entry.debounce)
    entry.stopWatching?.()
    entry.stopWatching = undefined
  }

  async clean({ hostId, expiresAt }: { hostId?: string; expiresAt?: number } = {}): Promise<CacheCleanup> {
    await this.ready
    const result: CacheCleanup = { removed: 0, kept: 0, errors: 0 }
    for (const [key, entry] of this.entries) {
      if (this.closed) break
      if (hostId !== undefined && entry.record.hostId !== hostId) continue
      if (entry.busy || entry.record.active || entry.record.uploadPending || !entry.record.syncedHash) {
        result.kept++
        continue
      }
      try {
        const removed = await this.run(entry, () => this.cleanEntry(key, entry, expiresAt))
        if (!entry.busy && !entry.record.syncedHash) this.entries.delete(key)
        if (removed) result.removed++
        else result.kept++
      } catch (error) {
        result.errors++
        this.options.reportError(error)
      }
    }
    return result
  }

  private async cleanEntry(key: string, entry: CacheEntry, expiresAt?: number): Promise<boolean> {
    const { root, touchedAt, syncedHash, maxBytes } = entry.record
    const path = join(root, entry.relativePath)
    let removed = false
    try {
      const info = await lstat(await cacheFilePath(root, entry.relativePath))
      if (expiresAt !== undefined && Math.max(touchedAt, info.atimeMs, info.mtimeMs) >= expiresAt) {
        return false
      }
      const snapshot = await readCacheFile(root, entry.relativePath, maxBytes)
      if (digest(snapshot.data) !== syncedHash) return false
      await this.unlinkUnchanged(snapshot)
      removed = true
    } catch (error) {
      if (!isMissing(error)) throw error
    }
    await pruneCacheDirectories(root, path)
    await this.options.storage.delete(key)
    // An open can queue while cleanup is awaiting I/O. Let it reuse this entry.
    entry.record = { ...entry.record, syncedHash: '' }
    return removed
  }

  private async unlinkUnchanged({ path, info }: Awaited<ReturnType<typeof readCacheFile>>): Promise<void> {
    const current = await lstat(path)
    if (current.ino !== info.ino || current.dev !== info.dev || current.nlink !== 1
        || current.mtimeMs !== info.mtimeMs || current.ctimeMs !== info.ctimeMs) {
      throw new Error('缓存文件在检查后发生了变化。')
    }
    await unlink(path)
  }

  async shutdown(): Promise<void> {
    this.closed = true
    await this.ready.catch(() => undefined)
    for (const entry of this.entries.values()) this.stopWatching(entry)
    await Promise.allSettled(Array.from(this.entries.values(), ({ busy }) => busy))
  }
}

export class UneditableRemoteFile extends Error {
  constructor() {
    super('仅可在 Orca 中编辑大小符合限制的 UTF-8 文本文件。')
  }
}
