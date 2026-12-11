import { assert, test } from 'orca/testing'
import { setLocale, t } from '../src/panel/i18n/index.ts'
import { defaultHostAuthMethod, handleModalEnterKey, modalBackdropProps } from '../src/panel/modal-interactions.ts'

function enterEvent(overrides: Record<string, unknown> = {}) {
  const state = { prevented: 0 }
  const event = {
    key: 'Enter', keyCode: 13, target: { tagName: 'INPUT' } as unknown as EventTarget, defaultPrevented: false,
    repeat: false, isComposing: false, altKey: false, ctrlKey: false, metaKey: false, shiftKey: false,
    preventDefault: () => { state.prevented++ },
    ...overrides
  }
  return { event, state }
}

test('new connections default to password auth while existing ones keep their method', () => {
  assert.equal(defaultHostAuthMethod(), 'password')
  assert.equal(defaultHostAuthMethod({}), 'password')
  assert.equal(defaultHostAuthMethod({ name: 'srv', hostname: '10.0.0.1' }), 'password')
  assert.equal(defaultHostAuthMethod({ sshAlias: 'prod' }), 'openssh')
  for (const authMethod of ['openssh', 'agent', 'key', 'password'] as const) {
    assert.equal(defaultHostAuthMethod({ id: 'h1', authMethod }), authMethod)
  }
})

test('the connection dialog backdrop has no click-to-close handler, other dialogs keep theirs', () => {
  const onClose = () => assert.fail('The backdrop must not close the connection dialog')
  const host = modalBackdropProps('host', onClose) as Record<string, unknown>
  assert.deepEqual(host, { class: 'modal-backdrop' })

  let closed = 0
  const other = modalBackdropProps('default', () => { closed++ }) as { class: string; onClick: () => void }
  assert.equal(other.class, 'modal-backdrop')
  other.onClick()
  assert.equal(closed, 1)
})

test('Enter confirms from inputs, selects and unfocused dialogs', () => {
  let confirmed = 0
  const onConfirm = () => { confirmed++ }
  const modal = { contains: (node: unknown) => (node as { inside?: boolean } | null)?.inside === true }

  for (const target of [{ tagName: 'INPUT' }, { tagName: 'SELECT' }, { tagName: 'DIV' }, null]) {
    const { event, state } = enterEvent({ target })
    assert.equal(handleModalEnterKey(event, onConfirm), true)
    assert.equal(state.prevented, 1)
  }
  // A button outside the dialog (e.g. the toolbar button that opened it) must not swallow Enter.
  const outside = enterEvent({ target: { tagName: 'BUTTON', inside: false } })
  assert.equal(handleModalEnterKey(outside.event, onConfirm, modal), true)
  assert.equal(outside.state.prevented, 1)
  assert.equal(confirmed, 5)
})

test('Enter is left alone during IME composition, in textareas and on focused dialog buttons', () => {
  const onConfirm = () => assert.fail('Enter should not confirm')
  const modal = { contains: () => true }
  const ignored: Record<string, unknown>[] = [
    { isComposing: true },
    { keyCode: 229 },
    { key: 'Process', keyCode: 229 },
    { key: 'a', keyCode: 65 },
    { repeat: true },
    { defaultPrevented: true },
    { shiftKey: true },
    { ctrlKey: true },
    { target: { tagName: 'TEXTAREA' } },
    { target: { tagName: 'DIV', isContentEditable: true } },
    { target: { tagName: 'BUTTON' } },
    { target: { tagName: 'A' } }
  ]
  for (const overrides of ignored) {
    const { event, state } = enterEvent(overrides)
    assert.equal(handleModalEnterKey(event, onConfirm), false)
    assert.equal(handleModalEnterKey(event, onConfirm, modal), false)
    assert.equal(state.prevented, 0)
  }
})

test('connection dialog placeholders are localized with a pt-BR fallback', () => {
  setLocale('zh-CN')
  assert.equal(t('host.hostPlaceholder'), '100.x.y.z 或 example.com')
  assert.equal(t('host.remoteDirPlaceholder'), '/root 或 /var/www')
  setLocale('pt-BR')
  assert.equal(t('host.hostPlaceholder'), '100.x.y.z ou dominio.com')
  assert.equal(t('host.remoteDirPlaceholder'), '/root ou /var/www')
  setLocale('zh-CN')
})
