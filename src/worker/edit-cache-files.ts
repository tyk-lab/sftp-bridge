import { createHash } from 'node:crypto'
import { constants } from 'node:fs'
import { lstat, mkdir, open, rmdir } from 'node:fs/promises'
import { homedir } from 'node:os'
import { dirname, isAbsolute, join, parse, posix, resolve, win32 } from 'node:path'

export const defaultEditCacheDirectory = join(homedir(), 'orca', 'sftp-edit-cache')

export function normalizeWorkspacePath(path: string): string {
  if (win32.isAbsolute(path) && (/^[a-z]:/i.test(path) || /^[/\\]{2}/.test(path))) {
    return win32.normalize(path).replace(/\\/g, '/').replace(/\/$/, '').toLowerCase()
  }
  return posix.normalize(path).replace(/\/$/, '') || '/'
}

export function findCacheWorkspace(
  directory: string,
  workspaces: ReadonlyArray<{ id: string; kind: string; path: string; hostId: string | null }>
): string | undefined {
  const target = normalizeWorkspacePath(directory)
  return workspaces.find((workspace) =>
    workspace.kind === 'folder' && (workspace.hostId === 'local' || workspace.hostId === null)
    && normalizeWorkspacePath(workspace.path) === target
  )?.id
}

export function findLocalFileWorkspace(
  filePath: string,
  workspaces: ReadonlyArray<{ id: string; kind: string; path: string; hostId: string | null }>
): { workspaceId: string; relativePath: string } | undefined {
  const absFile = resolve(filePath)
  const normFile = normalizeWorkspacePath(absFile)
  let best: { workspaceId: string; normRoot: string; rootPath: string } | undefined

  for (const ws of workspaces) {
    if (ws.hostId !== 'local' && ws.hostId !== null) continue
    if (!ws.path) continue
    const normRoot = normalizeWorkspacePath(ws.path)
    const prefix = normRoot === '/' ? '/' : `${normRoot}/`
    if (!normFile.startsWith(prefix)) continue
    if (!best || normRoot.length > best.normRoot.length) {
      best = { workspaceId: ws.id, normRoot, rootPath: ws.path }
    }
  }
  if (!best) return undefined

  const normalizedAbs = absFile.replace(/\\/g, '/')
  const normalizedRoot = resolve(best.rootPath).replace(/\\/g, '/').replace(/\/$/, '')
  const relativePath = normalizedAbs.slice(normalizedRoot.length + 1)
  if (!relativePath || relativePath.startsWith('/') || relativePath.split('/').includes('..')) {
    return undefined
  }
  return { workspaceId: best.workspaceId, relativePath }
}

export const LOCAL_EDIT_HOST_ID = '__local__'

export function toLocalVirtualPath(filePath: string): string {
  const abs = resolve(filePath)
  const winMatch = /^([A-Za-z]):[\\/](.*)$/.exec(abs)
  if (winMatch) {
    const drive = winMatch[1].toUpperCase()
    const rest = winMatch[2].replace(/\\/g, '/').replace(/^\/+/, '')
    return `/win/${drive}/${rest}`
  }
  const posixPath = abs.replace(/\\/g, '/').replace(/^\/+/, '')
  return `/posix/${posixPath}`
}

export function fromLocalVirtualPath(virtualPath: string): string {
  const winMatch = /^\/win\/([A-Za-z])\/(.+)$/.exec(virtualPath)
  if (winMatch) {
    return `${winMatch[1]}:\\${winMatch[2].replace(/\//g, '\\')}`
  }
  const posixMatch = /^\/posix\/(.+)$/.exec(virtualPath)
  if (posixMatch) {
    return `/${posixMatch[1]}`
  }
  throw new Error(`无效的本地编辑虚拟路径：${virtualPath}`)
}

export function digest(data: Uint8Array | string): string {
  return createHash('sha256').update(data).digest('hex')
}

function encodeSegment(name: string): string {
  // Escape case and unsafe bytes so different SFTP names stay distinct on Windows.
  const reserved = /^(con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)|^\.git$/i.test(name)
  const bytes = Buffer.from(name, 'utf8')
  const encoded = Array.from(bytes, (byte, index) => {
    const char = String.fromCharCode(byte)
    const safe = /[a-z0-9_.-]/.test(char) && !(char === '.' && index === bytes.length - 1)
    return safe && !(reserved && index === 0) ? char : `~${byte.toString(16).padStart(2, '0')}`
  }).join('')
  if (encoded.length <= 240) return encoded
  const extension = posix.extname(encoded).slice(0, 24)
  return `~-${digest(name)}${extension}`
}

export function cacheRelativePath(hostId: string, remotePath: string): string {
  const segments = remotePath.slice(1).split('/')
  if (!hostId || !remotePath.startsWith('/') || /\0/.test(hostId + remotePath)
      || segments.some((part) => !part || part === '.' || part === '..')) {
    throw new Error('无效的远端编辑缓存路径。')
  }
  return [hostId, ...segments].map(encodeSegment).join('/')
}

export function cacheDirectory(setting: string): string {
  const directory = setting.trim() || defaultEditCacheDirectory
  if (!isAbsolute(directory)) throw new Error('本地编辑缓存目录须使用绝对路径。')
  const root = resolve(directory)
  if (root === parse(root).root) throw new Error('本地编辑缓存需要专用目录。')
  return root
}

export function isMissing(error: unknown): boolean {
  return (error as NodeJS.ErrnoException | undefined)?.code === 'ENOENT'
}

// A user-supplied cache directory can contain unrelated files or junctions.
export async function cacheFilePath(root: string, relativePath: string, create = false): Promise<string> {
  let directory = root
  if (create) await mkdir(root, { recursive: true })
  const segments = relativePath.split('/')
  const name = segments.pop()!
  for (const segment of [...segments, null]) {
    const info = await lstat(directory)
    if (!info.isDirectory() || info.isSymbolicLink()) throw new Error('缓存路径包含非普通目录。')
    if (segment === null) break
    directory = join(directory, segment)
    if (create) {
      await mkdir(directory).catch((error: NodeJS.ErrnoException) => {
        if (error.code !== 'EEXIST') throw error
      })
    }
  }
  return join(directory, name)
}

export async function readCacheFile(root: string, relativePath: string, maxBytes: number) {
  const path = await cacheFilePath(root, relativePath)
  const before = await lstat(path)
  if (!before.isFile() || before.nlink !== 1) throw new Error('缓存文件不是普通文件。')
  const handle = await open(path, constants.O_RDONLY | (constants.O_NOFOLLOW || 0))
  try {
    const info = await handle.stat()
    if (info.ino !== before.ino || info.dev !== before.dev || info.nlink !== 1) {
      throw new Error('缓存文件已被替换。')
    }
    if (info.size > maxBytes) throw new Error('缓存文件超过编辑大小上限。')
    // Read no more than the size limit even if a writer extends the file after stat.
    const buffer = Buffer.allocUnsafe(maxBytes + 1)
    let length = 0
    while (length < buffer.length) {
      const { bytesRead } = await handle.read(buffer, length, buffer.length - length, length)
      if (!bytesRead) break
      length += bytesRead
    }
    if (length > maxBytes) throw new Error('缓存文件超过编辑大小上限。')
    const after = await handle.stat()
    if (after.mtimeMs !== info.mtimeMs || after.ctimeMs !== info.ctimeMs || after.size !== length) {
      throw new Error('缓存文件在读取时发生了变化。')
    }
    return { path, info, data: buffer.subarray(0, length) }
  } finally {
    await handle.close()
  }
}

export async function pruneCacheDirectories(root: string, file: string): Promise<void> {
  for (let directory = dirname(file); directory !== root; directory = dirname(directory)) {
    try {
      await rmdir(directory)
    } catch (error) {
      if (isMissing(error)) continue
      if ((error as NodeJS.ErrnoException).code === 'ENOTEMPTY') break
      throw error
    }
  }
}
