import { assert, test } from 'orca/testing'
import {
  handleFileListDeleteKey,
  handleFileListRenameKey,
  openFileListEntry
} from '../src/panel/file-list-interactions.ts'
import type { FileEntry } from '../src/shared/types.ts'

const binary: FileEntry = {
  name: 'archive.bin',
  path: '/work/archive.bin',
  isDirectory: false,
  isSymlink: false,
  size: 2 * 1024 * 1024,
  mtimeMs: 0,
  mode: 0o100644,
  permissions: '-rw-r--r--',
  isHidden: false,
  isArchive: false,
  archiveType: null,
  isEditableText: false
}
const folder = { ...binary, name: 'docs', path: '/work/docs', isDirectory: true }
const image = { ...binary, name: 'photo.png', path: '/work/photo.png', isImage: true }
const text = { ...binary, name: 'notes.txt', path: '/work/notes.txt', isEditableText: true }

test('double-click sends all remote files to the normal editor and still enters directories', () => {
  const calls: unknown[][] = []
  const actions = {
    onOpenFolder: (...args: unknown[]) => { calls.push(['folder', ...args]) },
    onEdit: (...args: unknown[]) => { calls.push(['editor', ...args]) },
    onPreviewImage: (...args: unknown[]) => { calls.push(['preview', ...args]) },
    onTransfer: (...args: unknown[]) => { calls.push(['transfer', ...args]) }
  }

  for (const entry of [text, binary, image, folder]) {
    openFileListEntry('right', 'remote', entry, actions, true)
  }
  openFileListEntry('left', 'local', image, actions, true)
  openFileListEntry('left', 'local', binary, actions, true)

  assert.deepEqual(calls, [
    ['editor', 'right', text, false],
    ['editor', 'right', binary, false],
    ['editor', 'right', image, false],
    ['folder', 'right', folder],
    ['preview', 'left', image],
    ['editor', 'left', binary, false]
  ])
})

test('Delete on the focused list requests confirmation for the exact single or mixed selection', () => {
  const fileList = new EventTarget()
  const requested: FileEntry[][] = []
  let prevented = 0
  const event = {
    key: 'Delete', target: fileList, currentTarget: fileList, defaultPrevented: false,
    repeat: false, isComposing: false, altKey: false, ctrlKey: false, metaKey: false,
    shiftKey: false, preventDefault: () => { prevented++ }
  }
  const onDelete = (entries: FileEntry[]) => { requested.push(entries) }

  handleFileListDeleteKey(event, [binary], onDelete)
  handleFileListDeleteKey(event, [binary, folder], onDelete)

  assert.deepEqual(requested, [[binary], [binary, folder]])
  assert.equal(prevented, 2)
})

test('Delete is ignored for other targets, blocked shortcuts, and empty selections', () => {
  const fileList = new EventTarget()
  const event = {
    key: 'Delete', target: fileList, currentTarget: fileList, defaultPrevented: false,
    repeat: false, isComposing: false, altKey: false, ctrlKey: false, metaKey: false,
    shiftKey: false, preventDefault: () => assert.fail('The event should remain available to its target')
  }
  const onDelete = () => assert.fail('Delete confirmation should not open')

  handleFileListDeleteKey({ ...event, target: new EventTarget() }, [binary], onDelete)
  handleFileListDeleteKey({ ...event, key: 'Backspace' }, [binary], onDelete)
  handleFileListDeleteKey({ ...event, defaultPrevented: true }, [binary], onDelete)
  handleFileListDeleteKey({ ...event, repeat: true }, [binary], onDelete)
  handleFileListDeleteKey({ ...event, isComposing: true }, [binary], onDelete)
  handleFileListDeleteKey({ ...event, ctrlKey: true }, [binary], onDelete)
  handleFileListDeleteKey(event, [], onDelete)
  handleFileListDeleteKey(event, [binary])
})

test('F2 on the focused list triggers rename for a single selection only', () => {
  const fileList = new EventTarget()
  const renamed: FileEntry[] = []
  let prevented = 0
  const event = {
    key: 'F2', target: fileList, currentTarget: fileList, defaultPrevented: false,
    repeat: false, isComposing: false, altKey: false, ctrlKey: false, metaKey: false,
    shiftKey: false, preventDefault: () => { prevented++ }
  }
  const onRename = (entry: FileEntry) => { renamed.push(entry) }

  handleFileListRenameKey(event, [binary], onRename)
  handleFileListRenameKey(event, [folder], onRename)

  assert.deepEqual(renamed, [binary, folder])
  assert.equal(prevented, 2)
})

test('F2 is ignored for empty/multi selections, other targets, and modifier keys', () => {
  const fileList = new EventTarget()
  const event = {
    key: 'F2', target: fileList, currentTarget: fileList, defaultPrevented: false,
    repeat: false, isComposing: false, altKey: false, ctrlKey: false, metaKey: false,
    shiftKey: false, preventDefault: () => assert.fail('The event should remain available to its target')
  }
  const onRename = () => assert.fail('Rename should not open')

  handleFileListRenameKey(event, [], onRename)
  handleFileListRenameKey(event, [binary, folder], onRename)
  handleFileListRenameKey({ ...event, target: new EventTarget() }, [binary], onRename)
  handleFileListRenameKey({ ...event, key: 'Enter' }, [binary], onRename)
  handleFileListRenameKey({ ...event, defaultPrevented: true }, [binary], onRename)
  handleFileListRenameKey({ ...event, repeat: true }, [binary], onRename)
  handleFileListRenameKey({ ...event, isComposing: true }, [binary], onRename)
  handleFileListRenameKey({ ...event, ctrlKey: true }, [binary], onRename)
  handleFileListRenameKey(event, [binary])
})
