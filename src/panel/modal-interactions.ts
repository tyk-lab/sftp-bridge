import type { AuthMethod, HostProfile } from '../shared/types.ts'

// New connections default to password auth; an existing profile keeps its own method.
export function defaultHostAuthMethod(initial?: Partial<HostProfile>): AuthMethod {
  return initial?.authMethod || (initial?.sshAlias ? 'openssh' : 'password')
}

// The connection form holds typed input, so a stray click on its backdrop must not discard it;
// it closes only through Cancel or a finished submit. Other dialogs keep click-outside dismissal.
export function modalBackdropProps(kind: 'host' | 'default', onClose: () => void) {
  return kind === 'host' ? { class: 'modal-backdrop' } : { class: 'modal-backdrop', onClick: onClose }
}

type EnterKeyEvent = Pick<KeyboardEvent,
  'key' | 'keyCode' | 'target' | 'defaultPrevented' | 'repeat' | 'isComposing' |
  'altKey' | 'ctrlKey' | 'metaKey' | 'shiftKey' | 'preventDefault'
>

/**
 * Runs onConfirm for a plain Enter press and returns true when it did.
 * `container` is the modal element when the listener lives outside it (e.g. on window).
 */
export function handleModalEnterKey(
  event: EnterKeyEvent,
  onConfirm: () => void,
  container?: { contains: (node: Node | null) => boolean } | null
): boolean {
  if (event.key !== 'Enter' || event.defaultPrevented || event.repeat) return false
  // IME composition: Enter commits the candidate text, it must not submit the dialog.
  if (event.isComposing || event.keyCode === 229) return false
  if (event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return false

  const target = event.target as (Partial<HTMLElement> & EventTarget) | null
  const tag = String(target?.tagName || '').toUpperCase()
  if (tag === 'TEXTAREA' || target?.isContentEditable) return false
  // A focused button of the modal (Cancel, Delete, ...) keeps its own Enter activation.
  const insideModal = !container || container.contains(target as Node | null)
  if (insideModal && (tag === 'BUTTON' || tag === 'A')) return false

  event.preventDefault()
  onConfirm()
  return true
}
