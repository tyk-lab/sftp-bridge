import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { assert, test } from 'orca/testing'
import { resolveRevealCommand, revealLocalPath, statLocalFileEntry } from '../src/worker/local-fs.ts'

test('resolveRevealCommand builds platform-specific open/select commands for files and directories', () => {
  assert.deepEqual(resolveRevealCommand('C:\\Downloads\\board_test_tools', 'directory', 'win32'), {
    command: 'explorer.exe',
    args: ['C:\\Downloads\\board_test_tools']
  })
  assert.deepEqual(resolveRevealCommand('C:\\Downloads\\report.txt', 'file', 'win32'), {
    command: 'explorer.exe',
    args: ['/select,C:\\Downloads\\report.txt']
  })
  assert.deepEqual(resolveRevealCommand('/Users/demo/tools', 'directory', 'darwin'), {
    command: 'open',
    args: ['/Users/demo/tools']
  })
  assert.deepEqual(resolveRevealCommand('/Users/demo/report.txt', 'file', 'darwin'), {
    command: 'open',
    args: ['-R', '/Users/demo/report.txt']
  })
  assert.deepEqual(resolveRevealCommand('/home/demo/tools', 'directory', 'linux'), {
    command: 'xdg-open',
    args: ['/home/demo/tools']
  })
  assert.deepEqual(resolveRevealCommand('/home/demo/report.txt', 'file', 'linux'), {
    command: 'xdg-open',
    args: ['/home/demo']
  })
})

test('revealLocalPath rejects empty or nonexistent paths', async () => {
  await assert.rejects(() => revealLocalPath('   '), /本地路径为空/)
  await assert.rejects(
    () => revealLocalPath('C:\\__nonexistent_sftp_bridge_dir_12345__\\missing\\file.txt'),
    /目标路径不存在/
  )
})

test('statLocalFileEntry returns FileEntry metadata for local files and directories', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'sftp-bridge-stat-test-'))
  const file = join(dir, 'hello.txt')
  try {
    await writeFile(file, 'hello world', 'utf8')
    const fileEntry = await statLocalFileEntry(file)
    assert.ok(fileEntry)
    assert.equal(fileEntry.name, 'hello.txt')
    assert.equal(fileEntry.isDirectory, false)
    assert.equal(fileEntry.size, 11)
    assert.equal(fileEntry.isEditableText, true)

    const dirEntry = await statLocalFileEntry(dir)
    assert.ok(dirEntry)
    assert.equal(dirEntry.isDirectory, true)
    assert.equal(dirEntry.size, 0)

    assert.equal(await statLocalFileEntry(join(dir, 'missing.txt')), null)
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})
