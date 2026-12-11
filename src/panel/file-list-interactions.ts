import type { FileEntry, PaneId, Side } from '../shared/types.ts'
import type { ContextMenuCallbacks } from './components/ContextMenu.tsx'

export function openFileListEntry(
  paneId: PaneId,
  side: Side,
  entry: FileEntry,
  actions: Pick<ContextMenuCallbacks, 'onOpenFolder' | 'onEdit' | 'onPreviewImage' | 'onTransfer'>,
  canTransfer: boolean
) {
  if (entry.isDirectory) {
    actions.onOpenFolder(paneId, entry)
  } else if (side === 'remote') {
    actions.onEdit(paneId, entry, false)
  } else if (entry.isImage) {
    actions.onPreviewImage(paneId, entry)
  } else if (entry.isEditableText) {
    actions.onEdit(paneId, entry, false)
  } else if (canTransfer) {
    actions.onTransfer(paneId, [entry])
  }
}

type DeleteKeyEvent = Pick<KeyboardEvent,
  'key' | 'target' | 'currentTarget' | 'defaultPrevented' | 'repeat' | 'isComposing' |
  'altKey' | 'ctrlKey' | 'metaKey' | 'shiftKey' | 'preventDefault'
>

export function handleFileListDeleteKey(
  event: DeleteKeyEvent,
  entries: FileEntry[],
  onDelete?: (entries: FileEntry[]) => void
) {
  if (!onDelete || entries.length === 0 || event.key !== 'Delete') return
  // Only the focused list owns this shortcut. Ignore events from any nested control.
  if (!event.currentTarget || event.target !== event.currentTarget || event.defaultPrevented) return
  if (event.repeat || event.isComposing || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return

  event.preventDefault()
  onDelete(entries)
}
