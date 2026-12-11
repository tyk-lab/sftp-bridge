import { useRef, useState } from 'preact/hooks'
import type { SshTerminalCredentials } from '../../shared/types.ts'
import { t } from '../i18n/index.ts'

export function SshPasswordModal({ host, onSubmit, onClose }: {
  host: string
  onSubmit: (credentials: SshTerminalCredentials) => Promise<void>
  onClose: () => void
}) {
  const passwordInput = useRef<HTMLInputElement>(null)
  const [remember, setRemember] = useState(true)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string>()

  return (
    <div class="modal-backdrop">
      <form
        class="modal-card"
        role="dialog"
        aria-modal="true"
        aria-labelledby="ssh-password-title"
        onSubmit={async (event) => {
          event.preventDefault()
          const password = passwordInput.current?.value
          if (busy || !password) return
          setBusy(true)
          setError(undefined)
          try {
            await onSubmit({ password, remember })
            onClose()
          } catch (error) {
            setError(error instanceof Error ? error.message : String(error))
          } finally {
            setBusy(false)
          }
        }}
      >
        <h3 id="ssh-password-title">{t('terminal.passwordTitle', { host })}</h3>
        <label class="field">
          {t('terminal.password')}
          <input ref={passwordInput} type="password" required autoFocus autoComplete="off" disabled={busy} />
        </label>
        <label class="checkbox-row">
          <input type="checkbox" checked={remember} disabled={busy}
            onChange={(event) => setRemember(event.currentTarget.checked)} />
          {t('terminal.rememberPassword')}
        </label>
        {error && <div class="banner-error" role="alert">{error}</div>}
        <div class="modal-actions">
          <button class="btn" type="button" disabled={busy} onClick={onClose}>{t('common.cancel')}</button>
          <button class="btn primary" type="submit" disabled={busy}>
            {t(busy ? 'terminal.opening' : 'terminal.open')}
          </button>
        </div>
      </form>
    </div>
  )
}
