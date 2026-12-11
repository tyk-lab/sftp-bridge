import { mkdir, mkdtemp, readFile, readdir, rename, rm, utimes, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { assert, test } from 'orca/testing'
import type { JsonValue } from 'orca/worker'
import { EditCache, EDIT_CACHE_TTL_MS, type EditCacheOptions } from '../src/worker/edit-cache.ts'
import { cacheRelativePath, findCacheWorkspace } from '../src/worker/edit-cache-files.ts'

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
