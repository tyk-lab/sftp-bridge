import { mkdir, mkdtemp, readFile, readdir, rename, rm, rmdir, stat, unlink, utimes, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { assert, test } from 'orca/testing'
import type { JsonValue, OrcaWorkerApi } from 'orca/worker'
import { setupCacheWorkspace } from '../src/worker/cache-workspace.ts'
import { EditCache, EDIT_CACHE_TTL_MS, type EditCacheOptions } from '../src/worker/edit-cache.ts'
import {
  cacheRelativePath,
  findCacheWorkspace,
  findLocalFileWorkspace,
  fromLocalVirtualPath,
  toLocalVirtualPath
} from '../src/worker/edit-cache-files.ts'

function cacheOptions(upload: EditCacheOptions['upload']): EditCacheOptions {
  const data = new Map<string, JsonValue>()
  return {
    storage: {
      keys: async () => [...data.keys()],
      get: async (key) => data.get(key) ?? null,
      set: async (key, value) => { data.set(key, value) },
      delete: async (key) => { data.delete(key) }
    },
    upload,
    reportSync: () => {},
    reportError: (error) => assert.fail(String(error)),
    debounceMs: 100,
    watchIntervalMs: 20
  }
}

async function waitFor(condition: () => boolean): Promise<void> {
  const deadline = Date.now() + 5000
  while (!condition() && Date.now() < deadline) await delay(20)
  assert.ok(condition(), '等待文件监听或 SFTP 回传超时')
}

test('edit cache maps SFTP paths safely and matches only a local folder workspace', () => {
  assert.equal(cacheRelativePath('server', '/etc/conf/settings.json'), 'server/etc/conf/settings.json')
  assert.equal(cacheRelativePath('ssh:lab', '/root/CON/A\\B.txt'), 'ssh~3alab/root/~43~4f~4e/~41~5c~42.txt')
  assert.notEqual(cacheRelativePath('id', '/App.txt'), cacheRelativePath('id', '/app.txt'))
  assert.notEqual(cacheRelativePath('id', '/a~3a.txt'), cacheRelativePath('id', '/a:.txt'))
  assert.throws(() => cacheRelativePath('id', '/etc/../../outside.txt'))
  assert.throws(() => cacheRelativePath('id', 'relative.txt'))
  const folder = { id: 'folder:cache', kind: 'folder', path: 'c:\\Users\\TYK\\ORCA\\sftp-edit-cache\\' }
  assert.equal(findCacheWorkspace('C:/Users/tyk/orca/sftp-edit-cache', [
    { ...folder, id: 'ssh', hostId: 'ssh:server' },
    { ...folder, id: 'git', kind: 'worktree', hostId: 'local' },
    { ...folder, hostId: null }
  ]), 'folder:cache')
})

test('native editor setup creates a custom cache folder, registers it once, and waits for workspace.list', async () => {
  const root = await mkdtemp(join(tmpdir(), 'sftp-edit-setup-test-'))
  const cache = join(root, '自定义 cache')
  let registrations = 0
  let queries = 0
  const workspace = { id: 'cache', kind: 'folder', path: cache, hostId: null }
  const host = {
    has: (method: string) => method === 'workspace.list',
    call: async () => ({ workspaces: ++queries >= 3 ? [workspace] : [] })
  } as unknown as OrcaWorkerApi['host']
  const register = async (path: string) => {
    assert.equal(path, cache)
    assert.equal((await stat(path)).isDirectory(), true)
    registrations++
  }
  try {
    assert.deepEqual(await setupCacheWorkspace(host, cache, register, async () => {}), { workspaceId: 'cache' })
    assert.equal(queries, 3)
    assert.deepEqual(await setupCacheWorkspace(host, cache, register, async () => {}), { workspaceId: 'cache' })
    assert.equal(registrations, 1)
  } finally {
    await rmdir(cache).catch((error: NodeJS.ErrnoException) => {
      if (error.code !== 'ENOENT') throw error
    })
    await rmdir(root)
  }
})

test('native editor setup reports the CLI error or missing workspace in Chinese', async () => {
  const root = await mkdtemp(join(tmpdir(), 'sftp-edit-setup-test-'))
  const host = {
    has: () => true,
    call: async () => ({ workspaces: [] })
  } as unknown as OrcaWorkerApi['host']
  const immediate = async () => {}
  try {
    await assert.rejects(() => setupCacheWorkspace(host, root, async () => {
      throw new Error('orca offline')
    }, immediate), /配置编辑缓存工作区失败：orca offline/)
    await assert.rejects(() => setupCacheWorkspace(host, root, immediate, immediate), /工作区列表尚未出现/)
  } finally {
    await rmdir(root)
  }
})

if (process.platform === 'win32') {
  test('native editor setup passes a custom path with spaces through an Orca .cmd launcher', async () => {
    const root = await mkdtemp(join(tmpdir(), 'sftp-edit-cli-test-'))
    const cache = join(root, '自定义 cache')
    const launcher = join(root, 'orca test.cmd')
    const marker = join(cache, 'registered')
    const previous = process.env.ORCA_CLI_COMMAND
    const workspace = { id: 'local:cache', kind: 'folder', path: cache, hostId: null }
    const host = {
      has: () => true,
      call: async () => ({
        workspaces: await stat(marker).then(() => [workspace], () => [])
      })
    } as unknown as OrcaWorkerApi['host']
    try {
      await writeFile(launcher, [
        '@echo off',
        'if not "%~1 %~2 %~3 %~5 %~6 %~7 %~8"=="repo add --path --kind folder --environment local" exit /b 1',
        'if not exist "%~4\\" exit /b 2',
        'echo registered>"%~4\\registered"',
        ''
      ].join('\r\n'), { flag: 'wx' })
      process.env.ORCA_CLI_COMMAND = launcher
      assert.deepEqual(await setupCacheWorkspace(host, cache), { workspaceId: 'local:cache' })
    } finally {
      if (previous === undefined) delete process.env.ORCA_CLI_COMMAND
      else process.env.ORCA_CLI_COMMAND = previous
      await unlink(marker).catch((error: NodeJS.ErrnoException) => {
        if (error.code !== 'ENOENT') throw error
      })
      await unlink(launcher)
      await rmdir(cache)
      await rmdir(root)
    }
  })
}

test('edit cache debounces atomic saves, retains failed uploads across restart, and retries by host', async () => {
  const root = await mkdtemp(join(tmpdir(), 'sftp-edit-cache-test-'))
  let failed = false
  let finishUpload: (() => void) | undefined
  const attempts: string[] = []
  const results: Array<string | undefined> = []
  const options = cacheOptions(async (_record, data) => {
    attempts.push(data.toString())
    if (data.toString() === 'newest' && !failed) {
      await new Promise<void>((resolve) => { finishUpload = resolve })
      failed = true
      throw new Error('SFTP write failed')
    }
  })
  options.reportSync = (_file, error) => { results.push(error) }
  let cache = new EditCache(options)
  const file = join(root, 'host', 'dir', 'note.txt')
  try {
    await cache.open(root, 'host', '/dir/note.txt', 1024, async () => Buffer.from('download'), async () => {})
    await delay(160)
    assert.deepEqual(attempts, [])
    await writeFile(`${file}.tmp`, 'first')
    await rename(`${file}.tmp`, file)
    await delay(30)
    await writeFile(file, 'newest')
    await waitFor(() => Boolean(finishUpload))
    assert.deepEqual(await cache.clean({ hostId: 'host' }), { removed: 0, kept: 1, errors: 0 })
    assert.deepEqual(attempts, ['newest'])
    finishUpload?.()
    await waitFor(() => results.length === 1)
    assert.deepEqual(results, ['SFTP write failed'])
    await cache.shutdown()

    cache = new EditCache(options)
    assert.deepEqual(await cache.clean(), { removed: 0, kept: 1, errors: 0 })
    assert.equal(await readFile(file, 'utf8'), 'newest')
    await cache.retryHost('other-host')
    await delay(160)
    assert.equal(attempts.length, 1)
    await cache.retryHost('host')
    await waitFor(() => results.length === 2)
    await writeFile(file, 'newest')
    await delay(160)
    assert.deepEqual(attempts, ['newest', 'newest'])
    assert.deepEqual(await cache.releaseClosedEditors(), { released: 1, kept: 0 })
    assert.deepEqual(await cache.clean(), { removed: 1, kept: 0, errors: 0 })
    assert.deepEqual(await readdir(root), [])
  } finally {
    finishUpload?.()
    await cache.shutdown()
    await rm(root, { recursive: true, force: true })
  }
})

test('edit cache TTL and disconnect preserve recent, dirty, active and unowned files as applicable', async () => {
  const root = await mkdtemp(join(tmpdir(), 'sftp-edit-cache-clean-'))
  const options = cacheOptions(async () => {})
  let cache = new EditCache(options)
  const open = (host: string, path: string) =>
    cache.open(root, host, path, 1024, async () => Buffer.from('download'), async () => {})
  try {
    await open('a', '/dir/old.txt')
    await open('a', '/dir/recent.txt')
    await open('b', '/dir/dirty.txt')
    await open('b', '/dir/stale.txt')
    await cache.releaseClosedEditors()
    await open('a', '/active.txt')
    await writeFile(join(root, 'b', 'dir', 'dirty.txt'), 'unsynced')
    await mkdir(join(root, 'unowned'))
    await writeFile(join(root, 'unowned', 'keep.txt'), 'user file')
    const old = new Date(Date.now() - EDIT_CACHE_TTL_MS - 60_000)
    const recent = new Date(Date.now() + EDIT_CACHE_TTL_MS)
    await utimes(join(root, 'a', 'dir', 'old.txt'), old, old)
    await utimes(join(root, 'a', 'dir', 'recent.txt'), recent, old)
    await utimes(join(root, 'b', 'dir', 'stale.txt'), old, old)

    const expiresAt = Date.now() + 60_000
    assert.deepEqual(await cache.clean({ expiresAt }), { removed: 2, kept: 3, errors: 0 })
    assert.deepEqual(await cache.clean({ hostId: 'a' }), { removed: 1, kept: 1, errors: 0 })
    assert.deepEqual(await readdir(join(root, 'a')), ['active.txt'])
    await cache.shutdown()

    cache = new EditCache(options)
    assert.deepEqual(await cache.clean(), { removed: 0, kept: 2, errors: 0 })
    assert.equal(await readFile(join(root, 'b', 'dir', 'dirty.txt'), 'utf8'), 'unsynced')
    assert.equal(await readFile(join(root, 'unowned', 'keep.txt'), 'utf8'), 'user file')
  } finally {
    await cache.shutdown()
    await rm(root, { recursive: true, force: true })
  }
})

test('findLocalFileWorkspace picks the deepest local workspace and local virtual paths round-trip', () => {
  const workspaces = [
    { id: 'remote', kind: 'folder', path: 'C:\\work', hostId: 'ssh:box' },
    { id: 'outer', kind: 'folder', path: 'C:\\work', hostId: 'local' },
    { id: 'inner', kind: 'worktree', path: 'C:\\work\\project', hostId: 'local' },
    { id: 'sibling', kind: 'folder', path: 'C:\\work2', hostId: null }
  ]
  assert.deepEqual(findLocalFileWorkspace('C:\\work\\project\\README.md', workspaces), {
    workspaceId: 'inner',
    relativePath: 'README.md'
  })
  assert.deepEqual(findLocalFileWorkspace('C:\\work\\configs\\app.toml', workspaces), {
    workspaceId: 'outer',
    relativePath: 'configs/app.toml'
  })
  assert.equal(findLocalFileWorkspace('C:\\other\\file.txt', workspaces), undefined)

  const winVirtual = toLocalVirtualPath('C:\\Users\\tyk\\README.md')
  assert.equal(winVirtual, '/win/C/Users/tyk/README.md')
  assert.equal(fromLocalVirtualPath(winVirtual), 'C:\\Users\\tyk\\README.md')
  assert.equal(fromLocalVirtualPath('/posix/home/tyk/README.md'), '/home/tyk/README.md')
})
