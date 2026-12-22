import { useEffect, useRef, useState } from 'preact/hooks'
import { t } from '../i18n/index.ts'
import { defaultHostAuthMethod, handleModalEnterKey, modalBackdropProps } from '../modal-interactions.ts'
import { formatBytes, formatTimestamp } from '../../shared/file-utils.ts'
import type {
  ArchiveFormat,
  AuthMethod,
  ConflictDiffResult,
  FileEntry,
  HostProfile,
  PaneId,
  SaveHostInput,
  Side,
  TransferConflict,
  TransferDirection,
  TransferPriority
} from '../../shared/types.ts'

export type ModalState =
  | null
  | { kind: 'host'; initial?: Partial<HostProfile>; attachToPane?: PaneId }
  | { kind: 'mkdir'; paneId: PaneId; side: Side }
  | { kind: 'newFile'; paneId: PaneId; side: Side }
  | { kind: 'rename'; paneId: PaneId; side: Side; entry: FileEntry }
  | { kind: 'chmod'; paneId: PaneId; side: Side; entry: FileEntry }
  | { kind: 'compress'; paneId: PaneId; side: Side; entries: FileEntry[]; defaultFormat: ArchiveFormat }
  | { kind: 'delete'; paneId: PaneId; side: Side; entries: FileEntry[] }
  | {
      kind: 'conflict'
      fromPane: PaneId
      direction: TransferDirection
      sourceLabel: string
      targetLabel: string
      entries: FileEntry[]
      conflicts: TransferConflict[]
      priority: TransferPriority
      targetDirOverride?: string
      uploadTargetPane?: PaneId
    }

export function HostModal({
  initial,
  onSave,
  onDelete,
  onClose
}: {
  initial?: Partial<HostProfile>
  onSave: (input: SaveHostInput) => Promise<void>
  onDelete?: (hostId: string) => Promise<void>
  onClose: () => void
}) {
  const isOrcaEnvBinding = Boolean(initial?.orcaEnvironmentId)
  const [name, setName] = useState(initial?.name || '')
  const [hostname, setHostname] = useState(initial?.hostname || '')
  const [port, setPort] = useState(String(initial?.port || 22))
  const [username, setUsername] = useState(initial?.username || 'root')
  const [authMethod, setAuthMethod] = useState<AuthMethod>(defaultHostAuthMethod(initial))
  const [sshAlias, setSshAlias] = useState(initial?.sshAlias || '')
  const [identityFile, setIdentityFile] = useState(initial?.identityFile || '~/.ssh/id_ed25519')
  const [secret, setSecret] = useState('')
  const [defaultRemotePath, setDefaultRemotePath] = useState(initial?.defaultRemotePath || '')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const submit = async (e: Event) => {
    e.preventDefault()
    if (authMethod !== 'openssh' && !hostname.trim()) {
      setError(t('host.errHostname'))
      return
    }
    if (authMethod === 'openssh' && !sshAlias.trim() && !hostname.trim()) {
      setError(t('host.errAlias'))
      return
    }
    setBusy(true)
    setError(null)
    try {
      await onSave({
        id: initial?.id,
        name: name.trim() || hostname.trim() || sshAlias.trim(),
        hostname: hostname.trim() || sshAlias.trim(),
        port: Number.parseInt(port, 10) || 22,
        username: username.trim() || 'root',
        authMethod,
        sshAlias: authMethod === 'openssh' ? sshAlias.trim() || hostname.trim() : undefined,
        identityFile: authMethod === 'key' ? identityFile.trim() : undefined,
        password: authMethod === 'password' ? secret || undefined : undefined,
        passphrase: authMethod === 'key' ? secret || undefined : undefined,
        orcaEnvironmentId: initial?.orcaEnvironmentId,
        defaultRemotePath: defaultRemotePath.trim() || undefined
      })
      onClose()
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err))
    } finally {
      setBusy(false)
    }
  }

  return (
    <div {...modalBackdropProps('host', onClose)}>
      <form
        class="modal-card"
        onClick={(e) => e.stopPropagation()}
        onSubmit={(e) => void submit(e)}
        onKeyDown={(e) => !busy && handleModalEnterKey(e, () => void submit(e))}
      >
        <h3>{isOrcaEnvBinding ? t('host.linkTitle', { name: initial?.name || '' }) : initial?.id ? t('host.editTitle') : t('host.newTitle')}</h3>
        {isOrcaEnvBinding && (
          <p class="modal-desc">
            {t('host.orcaBindingDesc', { endpoint: initial?.hostname || 'endpoint' })}
          </p>
        )}

        <div class="field">
          <label>{t('host.displayName')}</label>
          <input value={name} placeholder={t('host.namePlaceholder')} onInput={(e) => setName((e.target as HTMLInputElement).value)} />
        </div>

        <div class="field">
          <label>{t('host.auth')}</label>
          <select value={authMethod} onChange={(e) => setAuthMethod((e.target as HTMLSelectElement).value as AuthMethod)}>
            <option value="openssh">{t('host.authOpenssh')}</option>
            <option value="agent">{t('host.authAgent')}</option>
            <option value="key">{t('host.authKey')}</option>
            <option value="password">{t('host.authPassword')}</option>
          </select>
        </div>

        {authMethod === 'openssh' ? (
          <div class="field">
            <label>{t('host.aliasLabel')}</label>
            <input
              value={sshAlias}
              placeholder={t('host.aliasPlaceholder')}
              onInput={(e) => setSshAlias((e.target as HTMLInputElement).value)}
            />
          </div>
        ) : (
          <>
            <div class="field-row">
              <div class="field">
                <label>{t('host.hostLabel')}</label>
                <input
                  value={hostname}
                  placeholder={t('host.hostPlaceholder')}
                  onInput={(e) => setHostname((e.target as HTMLInputElement).value)}
                />
              </div>
              <div class="field">
                <label>{t('host.port')}</label>
                <input value={port} type="number" onInput={(e) => setPort((e.target as HTMLInputElement).value)} />
              </div>
            </div>

            <div class="field">
              <label>{t('host.username')}</label>
              <input value={username} placeholder="root" onInput={(e) => setUsername((e.target as HTMLInputElement).value)} />
            </div>
          </>
        )}

        {authMethod === 'key' && (
          <>
            <div class="field">
              <label>{t('host.keyPath')}</label>
              <input
                value={identityFile}
                placeholder="~/.ssh/id_ed25519"
                onInput={(e) => setIdentityFile((e.target as HTMLInputElement).value)}
              />
            </div>
            <div class="field">
              <label>{t('host.passphrase')}</label>
              <input
                type="password"
                value={secret}
                placeholder={initial?.hasSecret ? t('host.keepCurrent') : t('host.optional')}
                onInput={(e) => setSecret((e.target as HTMLInputElement).value)}
              />
            </div>
          </>
        )}

        {authMethod === 'password' && (
          <div class="field">
            <label>{t('host.passwordLabel')}</label>
            <input
              type="password"
              value={secret}
              placeholder={initial?.hasSecret ? t('host.keepCurrent') : t('host.enterPassword')}
              onInput={(e) => setSecret((e.target as HTMLInputElement).value)}
            />
          </div>
        )}

        <div class="field">
          <label>{t('host.remoteDir')}</label>
          <input
            value={defaultRemotePath}
            placeholder={t('host.remoteDirPlaceholder')}
            onInput={(e) => setDefaultRemotePath((e.target as HTMLInputElement).value)}
          />
        </div>

        {error && <div style={{ color: 'var(--danger)', fontSize: '11.5px' }}>{error}</div>}

        <div class="modal-actions">
          {initial?.id && initial.kind === 'manual' && onDelete && (
            <button
              type="button"
              class="btn danger"
              style={{ marginRight: 'auto' }}
              disabled={busy}
              onClick={() => void onDelete(initial.id!).then(onClose)}
            >
              {t('host.delete')}
            </button>
          )}
          <button type="button" class="btn ghost" onClick={onClose}>
            {t('common.cancel')}
          </button>
          <button type="submit" class="btn primary" disabled={busy}>
            {busy ? t('host.saving') : t('host.saveAndConnect')}
          </button>
        </div>
      </form>
    </div>
  )
}

export function PromptModal({
  title,
  description,
  label,
  initialValue,
  placeholder,
  confirmLabel,
  selectMode,
  onConfirm,
  onClose
}: {
  title: string
  description?: string
  label: string
  initialValue?: string
  placeholder?: string
  confirmLabel: string
  selectMode?: 'all' | 'filename'
  onConfirm: (value: string) => Promise<void>
  onClose: () => void
}) {
  const [value, setValue] = useState(initialValue || '')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const inputRef = useRef<HTMLInputElement>(null)

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !busy) {
        e.preventDefault()
        onClose()
      }
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [busy, onClose])

  useEffect(() => {
    const input = inputRef.current
    if (!input) return
    input.focus()
    if (!selectMode || !input.value) return
    if (selectMode === 'filename') {
      const dotIdx = input.value.lastIndexOf('.')
      // 点开头隐藏文件（如 .env）无主干名，选中全名；普通文件选中扩展名前部分
      input.setSelectionRange(0, dotIdx > 0 ? dotIdx : input.value.length)
    } else {
      input.select()
    }
  }, [selectMode])

  const submit = async (e: Event) => {
    e.preventDefault()
    if (!value.trim()) {
      setError(t('modal.errRequired'))
      return
    }
    setBusy(true)
    setError(null)
    try {
      await onConfirm(value.trim())
      onClose()
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err))
    } finally {
      setBusy(false)
    }
  }

  return (
    <div {...modalBackdropProps('default', onClose)}>
      <form
        class="modal-card"
        onClick={(e) => e.stopPropagation()}
        onSubmit={(e) => void submit(e)}
        onKeyDown={(e) => !busy && handleModalEnterKey(e, () => void submit(e))}
      >
        <h3>{title}</h3>
        {description && <p class="modal-desc">{description}</p>}
        <div class="field">
          <label>{label}</label>
          <input
            ref={inputRef}
            value={value}
            placeholder={placeholder}
            autoFocus
            onInput={(e) => setValue((e.target as HTMLInputElement).value)}
          />
        </div>
        {error && <div style={{ color: 'var(--danger)', fontSize: '11.5px' }}>{error}</div>}
        <div class="modal-actions">
          <button type="button" class="btn ghost" onClick={onClose}>
            {t('common.cancel')}
          </button>
          <button type="submit" class="btn primary" disabled={busy}>
            {busy ? t('modal.processing') : confirmLabel}
          </button>
        </div>
      </form>
    </div>
  )
}

export function CompressModal({
  side,
  entries,
  defaultFormat,
  onConfirm,
  onClose
}: {
  side: Side
  entries: FileEntry[]
  defaultFormat: ArchiveFormat
  onConfirm: (archiveName: string, format: ArchiveFormat) => Promise<void>
  onClose: () => void
}) {
  const baseName = entries.length === 1 ? entries[0].name : `archive-${new Date().toISOString().slice(0, 10)}`
  const [format, setFormat] = useState<ArchiveFormat>(defaultFormat)
  const [archiveName, setArchiveName] = useState(baseName)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const submit = async (e: Event) => {
    e.preventDefault()
    if (!archiveName.trim()) {
      setError(t('compress.errName'))
      return
    }
    setBusy(true)
    setError(null)
    try {
      await onConfirm(archiveName.trim(), format)
      onClose()
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err))
    } finally {
      setBusy(false)
    }
  }

  return (
    <div {...modalBackdropProps('default', onClose)}>
      <form
        class="modal-card"
        onClick={(e) => e.stopPropagation()}
        onSubmit={(e) => void submit(e)}
        onKeyDown={(e) => !busy && handleModalEnterKey(e, () => void submit(e))}
      >
        <h3>{side === 'remote' ? t('compress.titleRemote') : t('compress.titleLocal')}</h3>
        <p class="modal-desc">
          {entries.length === 1
            ? t('compress.selectedItem', { name: entries[0].name })
            : side === 'remote'
              ? t('compress.multiRemote', { count: entries.length })
              : t('compress.multiLocal', { count: entries.length })}
        </p>

        <div class="field">
          <label>{t('compress.format')}</label>
          <select value={format} onChange={(e) => setFormat((e.target as HTMLSelectElement).value as ArchiveFormat)}>
            <option value="zip">ZIP (.zip)</option>
            <option value="tar.gz">TAR GZIP (.tar.gz)</option>
          </select>
        </div>

        <div class="field">
          <label>{t('compress.outputName')}</label>
          <input
            value={archiveName}
            autoFocus
            onInput={(e) => setArchiveName((e.target as HTMLInputElement).value)}
          />
        </div>

        {error && <div style={{ color: 'var(--danger)', fontSize: '11.5px' }}>{error}</div>}

        <div class="modal-actions">
          <button type="button" class="btn ghost" onClick={onClose}>
            {t('common.cancel')}
          </button>
          <button type="submit" class="btn primary" disabled={busy}>
            {busy ? t('compress.compressing') : t('compress.confirm', { format })}
          </button>
        </div>
      </form>
    </div>
  )
}

export function ConfirmDeleteModal({
  side,
  entries,
  onConfirm,
  onClose
}: {
  side: Side
  entries: FileEntry[]
  onConfirm: () => Promise<void>
  onClose: () => void
}) {
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const handleConfirm = async () => {
    setBusy(true)
    setError(null)
    try {
      await onConfirm()
      onClose()
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err))
    } finally {
      setBusy(false)
    }
  }

  const cardRef = useRef<HTMLDivElement>(null)
  const confirmRef = useRef(() => {})
  confirmRef.current = () => {
    if (!busy) void handleConfirm()
  }
  useEffect(() => {
    // Focus usually stays on the file list behind the dialog, so listen on window.
    const onKey = (e: KeyboardEvent) => {
      if (handleModalEnterKey(e, () => confirmRef.current(), cardRef.current)) e.stopPropagation()
    }
    window.addEventListener('keydown', onKey, true)
    return () => window.removeEventListener('keydown', onKey, true)
  }, [])

  return (
    <div {...modalBackdropProps('default', onClose)}>
      <div ref={cardRef} class="modal-card" onClick={(e) => e.stopPropagation()}>
        <h3>{t('delete.title', { side: side === 'remote' ? t('common.remote') : t('common.local') })}</h3>
        <p class="modal-desc">
          {entries.length === 1
            ? entries[0].isDirectory
              ? t('delete.confirmSingleDir', { name: entries[0].name })
              : t('delete.confirmSingle', { name: entries[0].name })
            : t('delete.confirmMulti', { count: entries.length })}
        </p>
        {error && <div style={{ color: 'var(--danger)', fontSize: '11.5px' }}>{error}</div>}
        <div class="modal-actions">
          <button class="btn ghost" onClick={onClose}>
            {t('common.cancel')}
          </button>
          <button class="btn danger" disabled={busy} onClick={() => void handleConfirm()}>
            {busy ? t('delete.deleting') : t('delete.confirmPermanent')}
          </button>
        </div>
      </div>
    </div>
  )
}

export function ConflictModal({
  direction,
  sourceLabel,
  targetLabel,
  totalCount,
  conflicts,
  onRequestDiff,
  onOverwrite,
  onRename,
  onSkip,
  onClose
}: {
  direction: TransferDirection
  sourceLabel?: string
  targetLabel?: string
  totalCount: number
  conflicts: TransferConflict[]
  onRequestDiff: (conflict: TransferConflict) => Promise<ConflictDiffResult>
  onOverwrite: (backupBeforeOverwrite: boolean) => Promise<void>
  onRename: (customNames: Record<string, string>) => Promise<void>
  onSkip: () => Promise<void>
  onClose: () => void
}) {
  const single = conflicts.length === 1 ? conflicts[0] : null
  const [customName, setCustomName] = useState(single ? single.suggestedName : '')
  const [backupBak, setBackupBak] = useState(true)
  const [diffByPath, setDiffByPath] = useState<Record<string, ConflictDiffResult>>({})
  const [diffLoading, setDiffLoading] = useState<string | null>(null)
  const [openDiffPath, setOpenDiffPath] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const destTitle =
    direction === 'upload'
      ? targetLabel || t('conflict.remoteServer')
      : direction === 'download'
        ? t('conflict.localDir')
        : targetLabel || t('conflict.destServer')
  const srcTag = sourceLabel || (direction === 'upload' ? t('common.local') : t('common.remote'))
  const dstTag =
    targetLabel ||
    (direction === 'upload'
      ? t('common.remote')
      : direction === 'download'
        ? t('common.local')
        : t('conflict.dest'))
  const nonConflictingCount = Math.max(0, totalCount - conflicts.length)

  const runAction = async (fn: () => Promise<void>) => {
    setBusy(true)
    setError(null)
    try {
      await fn()
      onClose()
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err))
    } finally {
      setBusy(false)
    }
  }

  const toggleDiff = async (conflict: TransferConflict) => {
    if (openDiffPath === conflict.sourcePath) {
      setOpenDiffPath(null)
      return
    }
    if (diffByPath[conflict.sourcePath]) {
      setOpenDiffPath(conflict.sourcePath)
      return
    }
    setDiffLoading(conflict.sourcePath)
    setError(null)
    try {
      const res = await onRequestDiff(conflict)
      setDiffByPath((prev) => ({ ...prev, [conflict.sourcePath]: res }))
      setOpenDiffPath(conflict.sourcePath)
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err))
    } finally {
      setDiffLoading(null)
    }
  }

  const activeDiff = openDiffPath ? diffByPath[openDiffPath] : null

  return (
    <div {...modalBackdropProps('default', onClose)}>
      <div
        class="modal-card conflict-modal-card"
        style={{ maxWidth: activeDiff ? '580px' : '440px' }}
        onClick={(e) => e.stopPropagation()}
      >
        <div class="conflict-modal-head">
          <h3>
            {t('conflict.titlePrefix')}
            <span class="conflict-dest-name">{destTitle}</span>
            {t('conflict.titleSuffix')}
          </h3>
          <p class="modal-desc">
            {single
              ? t('conflict.singleDesc', { name: single.name })
              : t('conflict.multiDesc', { count: conflicts.length, dst: dstTag })}
          </p>
        </div>

        <div class="conflict-box">
          {conflicts.map((c) => (
            <div key={c.sourcePath} class="conflict-item">
              <div class="conflict-item-top">
                <strong class="conflict-item-name" title={c.name}>{c.name}</strong>
                {!c.isDirectory && !c.targetIsDirectory && (
                  <button
                    type="button"
                    class={`btn xs ${openDiffPath === c.sourcePath ? 'primary' : ''}`}
                    disabled={diffLoading === c.sourcePath}
                    onClick={() => void toggleDiff(c)}
                  >
                    {diffLoading === c.sourcePath
                      ? t('conflict.comparing')
                      : openDiffPath === c.sourcePath
                        ? t('conflict.hideDiff')
                        : t('conflict.viewDiff')}
                  </button>
                )}
              </div>

              <div class="conflict-rows">
                <div class="conflict-side-row">
                  <span class="conflict-role">{t('conflict.source')}</span>
                  <div class="conflict-side-detail">
                    <div class="conflict-side-line">
                      <span class="conflict-host-name">{srcTag}</span>
                      <span class="conflict-sep">·</span>
                      <span class="conflict-side-path" title={c.sourcePath}>{c.sourcePath}</span>
                    </div>
                    <div class="conflict-side-stats">
                      {c.isDirectory ? t('common.folder') : formatBytes(c.sourceSize)}
                      {c.sourceMtimeMs ? ` · ${formatTimestamp(c.sourceMtimeMs)}` : ''}
                    </div>
                  </div>
                </div>

                <div class="conflict-side-row target">
                  <span class="conflict-role target">{t('conflict.target')}</span>
                  <div class="conflict-side-detail">
                    <div class="conflict-side-line">
                      <span class="conflict-host-name target">{dstTag}</span>
                      <span class="conflict-sep">·</span>
                      <span class="conflict-side-path" title={c.targetPath}>{c.targetPath}</span>
                    </div>
                    <div class="conflict-side-stats">
                      {c.targetIsDirectory ? t('common.folder') : formatBytes(c.targetSize)}
                      {c.targetMtimeMs ? ` · ${formatTimestamp(c.targetMtimeMs)}` : ''}
                    </div>
                  </div>
                </div>
              </div>
            </div>
          ))}
        </div>

        {activeDiff && (
          <div class="diff-box">
            <div class="diff-header">
              <span class="diff-hosts-legend">
                <span class="diff-host-label target">{t('conflict.legendTarget', { dst: dstTag })}</span>
                <span class="conflict-sep">→</span>
                <span class="diff-host-label source">{t('conflict.legendSource', { src: srcTag })}</span>
              </span>
              {!activeDiff.binary && !activeDiff.tooLarge && activeDiff.lines.length > 0 && (
                <span>
                  <span class="diff-stat-add">+{activeDiff.added}</span>{' '}
                  <span class="diff-stat-rem">-{activeDiff.removed}</span>
                  {activeDiff.truncated ? t('conflict.truncated') : ''}
                </span>
              )}
            </div>
            {activeDiff.binary ? (
              <div class="diff-empty">
                {t('conflict.binaryFile', {
                  src: srcTag,
                  sourceSize: formatBytes(activeDiff.sourceSize),
                  dst: dstTag,
                  targetSize: formatBytes(activeDiff.targetSize)
                })}
              </div>
            ) : activeDiff.tooLarge ? (
              <div class="diff-empty">
                {t('conflict.tooLarge', {
                  src: srcTag,
                  sourceSize: formatBytes(activeDiff.sourceSize),
                  dst: dstTag,
                  targetSize: formatBytes(activeDiff.targetSize)
                })}
              </div>
            ) : activeDiff.lines.length === 0 ? (
              <div class="diff-empty">
                {t('conflict.identical', { src: srcTag, dst: dstTag })}
              </div>
            ) : (
              <div class="diff-lines">
                {activeDiff.lines.map((line, i) => (
                  <div key={i} class={`diff-line ${line.kind}`}>
                    <span class="diff-sign">
                      {line.kind === 'add' ? '+' : line.kind === 'remove' ? '-' : ' '}
                    </span>
                    <span class="diff-text">{line.text || ' '}</span>
                  </div>
                ))}
              </div>
            )}
          </div>
        )}

        {single && (
          <div class="field">
            <label>{t('conflict.saveAsLabel')}</label>
            <input
              value={customName}
              onInput={(e) => setCustomName((e.target as HTMLInputElement).value)}
            />
          </div>
        )}

        <label class="checkbox-row">
          <input
            type="checkbox"
            checked={backupBak}
            onChange={(e) => setBackupBak((e.target as HTMLInputElement).checked)}
          />
          <span>{t('conflict.backupCheckbox', { dst: dstTag })}</span>
        </label>

        {error && <div style={{ color: 'var(--danger)', fontSize: '11.5px' }}>{error}</div>}

        <div class="modal-actions">
          <button class="btn ghost" style={{ marginRight: 'auto' }} disabled={busy} onClick={onClose}>
            {t('common.cancel')}
          </button>
          {nonConflictingCount > 0 && (
            <button class="btn" disabled={busy} onClick={() => void runAction(onSkip)}>
              {t('conflict.skip', { count: nonConflictingCount })}
            </button>
          )}
          <button
            class="btn danger"
            disabled={busy}
            title={t('conflict.overwriteTitle', { dst: dstTag })}
            onClick={() => void runAction(() => onOverwrite(backupBak))}
          >
            {backupBak ? t('conflict.overwriteBak') : t('conflict.overwrite')}
          </button>
          <button
            class="btn primary"
            disabled={busy || (Boolean(single) && !customName.trim())}
            onClick={() =>
              void runAction(async () => {
                const map: Record<string, string> = {}
                if (single) {
                  map[single.sourcePath] = customName.trim()
                } else {
                  for (const c of conflicts) map[c.sourcePath] = c.suggestedName
                }
                await onRename(map)
              })
            }
          >
            {single ? t('conflict.rename') : t('conflict.renameAll')}
          </button>
        </div>
      </div>
    </div>
  )
}
