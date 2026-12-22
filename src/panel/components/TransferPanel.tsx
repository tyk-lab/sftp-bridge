import { formatBytes, formatEta, formatSpeed } from '../../shared/file-utils.ts'
import { t } from '../i18n/index.ts'
import type { TransferItem, TransferPriority, TransferSnapshot } from '../../shared/types.ts'
import { Icon } from './Icons.tsx'

export interface TransferPanelProps {
  snapshot: TransferSnapshot
  onAction: (
    action: 'pause' | 'resume' | 'cancel' | 'retry' | 'remove' | 'pauseAll' | 'resumeAll' | 'clearCompleted',
    transferId?: string
  ) => void
  onSetPriority: (transferId: string, priority: TransferPriority) => void
  onReorder: (transferId: string, move: 'top' | 'up' | 'down' | 'bottom') => void
  onOpenLocalPath?: (item: TransferItem) => void
}

function statusLabel(status: TransferItem['status']): string {
  switch (status) {
    case 'running':
      return t('tx.running')
    case 'queued':
      return t('tx.queued')
    case 'paused':
      return t('tx.paused')
    case 'completed':
      return t('tx.completed')
    case 'error':
      return t('tx.error')
    case 'cancelled':
      return t('tx.cancelled')
  }
}

export function TransferPanel({ snapshot, onAction, onSetPriority, onReorder, onOpenLocalPath }: TransferPanelProps) {
  const hasRunningOrQueued = snapshot.activeCount + snapshot.queuedCount > 0
  const hasPaused = snapshot.pausedCount > 0
  const hasCompleted = snapshot.items.some((i) => i.status === 'completed' || i.status === 'cancelled')

  return (
    <div class="transfer-panel">
      <div class="transfer-toolbar">
        <div class="transfer-toolbar-row">
          <div class="transfer-stats">
            <span>
              <strong>{snapshot.activeCount}</strong> {t('tx.statsActiveLabel')}
            </span>
            <span>·</span>
            <span>
              <strong>{snapshot.queuedCount}</strong> {t('tx.statsQueuedLabel')}
            </span>
            {snapshot.pausedCount > 0 && (
              <>
                <span>·</span>
                <span>
                  <strong>{snapshot.pausedCount}</strong> {t('tx.statsPausedLabel')}
                </span>
              </>
            )}
          </div>
        </div>

        <div class="tx-btn-group">
          <button
            class="btn xs"
            disabled={!hasRunningOrQueued}
            onClick={() => onAction('pauseAll')}
            title={t('tx.pauseAllTitle')}
          >
            <Icon name="pause" size={11} /> {t('tx.pause')}
          </button>
          <button
            class="btn xs"
            disabled={!hasPaused}
            onClick={() => onAction('resumeAll')}
            title={t('tx.resumeAllTitle')}
          >
            <Icon name="play" size={11} /> {t('tx.resume')}
          </button>
          <button
            class="btn xs ghost"
            disabled={!hasCompleted}
            onClick={() => onAction('clearCompleted')}
            title={t('tx.clearTitle')}
          >
            {t('tx.clear')}
          </button>
        </div>
      </div>

      {snapshot.items.length === 0 ? (
        <div class="empty-state">
          <Icon name="sync" size={24} />
          <h3>{t('tx.emptyTitle')}</h3>
          <p>
            {t('tx.emptyDesc')}
          </p>
        </div>
      ) : (
        <div class="transfer-list">
          {snapshot.items.map((item) => {
            const pct =
              item.status === 'completed'
                ? 100
                : item.totalBytes > 0
                  ? Math.min(100, Math.round((item.bytesTransferred / item.totalBytes) * 100))
                  : 0
            const isQueueable = item.status === 'queued' || item.status === 'paused'
            const canPause = item.status === 'running' || item.status === 'queued'
            const canResume = item.status === 'paused' || item.status === 'error' || item.status === 'cancelled'
            const canStop = item.status === 'running' || item.status === 'queued' || item.status === 'paused'

            return (
              <div key={item.id} class="tx-card">
                <div class="tx-top">
                  <div class="tx-name-wrap">
                    <span
                      class={`tx-dir ${item.direction}`}
                      title={
                        item.direction === 'remote-to-remote'
                          ? t('tx.dirR2R')
                          : item.direction === 'upload'
                            ? t('tx.dirUpload')
                            : t('tx.dirDownload')
                      }
                    >
                      {item.direction === 'remote-to-remote' ? '⇄' : item.direction === 'upload' ? '↑' : '↓'}
                    </span>
                    <span class="tx-name" title={item.name}>
                      {item.name}
                    </span>
                  </div>
                  <span class={`pill ${item.status}`}>{statusLabel(item.status)}</span>
                </div>

                <div class="tx-paths" title={`${item.sourcePath} → ${item.targetPath}`}>
                  {item.direction === 'remote-to-remote'
                    ? `${item.sourceHostName || t('tx.remoteA')}:${item.sourcePath} → ${item.targetHostName || t('tx.remoteB')}:${item.targetPath}`
                    : `${item.hostName} · ${item.sourcePath} → ${item.targetPath}`}
                </div>

                <div class="tx-progress-track">
                  <div class={`tx-progress-fill ${item.status}`} style={{ width: `${pct}%` }} />
                </div>

                <div class="tx-meta">
                  <span>
                    {pct}% · {formatBytes(item.bytesTransferred)}
                    {item.totalBytes > 0 ? ` / ${formatBytes(item.totalBytes)}` : ''}
                    {item.isDirectory && item.filesTotal > 0
                      ? ` (${t('tx.filesProgress', { done: item.filesCompleted, total: item.filesTotal })})`
                      : ''}
                  </span>
                  <span>
                    {item.status === 'running'
                      ? `${formatSpeed(item.speedBps)} · ${t('tx.eta', { eta: formatEta(item.etaSeconds) })}`
                      : item.status === 'paused'
                        ? t('tx.pausedResumeNote')
                        : ''}
                  </span>
                </div>

                {item.error && (
                  <div style={{ color: 'var(--danger)', fontSize: '11px', wordBreak: 'break-word' }}>
                    {item.error}
                  </div>
                )}

                <div class="tx-controls">
                  <div class="tx-btn-group">
                    {canPause && (
                      <button
                        class="btn xs"
                        title={t('tx.pauseTitle')}
                        onClick={() => onAction('pause', item.id)}
                      >
                        <Icon name="pause" size={11} /> {t('tx.pause')}
                      </button>
                    )}
                    {canResume && (
                      <button
                        class="btn xs primary"
                        title={t('tx.resumeTitle')}
                        onClick={() => onAction('resume', item.id)}
                      >
                        <Icon name="play" size={11} /> {item.status === 'error' ? t('tx.retry') : t('tx.start')}
                      </button>
                    )}
                    {canStop && (
                      <button
                        class="btn xs"
                        title={t('tx.stopTitle')}
                        onClick={() => onAction('cancel', item.id)}
                      >
                        <Icon name="stop" size={11} /> {t('tx.stop')}
                      </button>
                    )}
                    {!canStop && item.direction === 'download' && item.status === 'completed' && onOpenLocalPath && (
                      <button
                        class="btn xs"
                        title={t('tx.openFolderTitle')}
                        onClick={() => onOpenLocalPath(item)}
                      >
                        <Icon name="folder" size={11} /> {t('tx.openFolder')}
                      </button>
                    )}
                    {!canStop && (
                      <button
                        class="icon-btn"
                        title={t('tx.removeTitle')}
                        onClick={() => onAction('remove', item.id)}
                      >
                        <Icon name="trash" size={12} />
                      </button>
                    )}
                  </div>

                  {isQueueable && (
                    <div class="tx-btn-group">
                      <select
                        class="priority-select"
                        title={t('tx.priorityTitle')}
                        value={item.priority}
                        onChange={(e) =>
                          onSetPriority(item.id, (e.target as HTMLSelectElement).value as TransferPriority)
                        }
                      >
                        <option value="high">{t('tx.prioHigh')}</option>
                        <option value="normal">{t('tx.prioNormal')}</option>
                        <option value="low">{t('tx.prioLow')}</option>
                      </select>
                      <button
                        class="icon-btn"
                        title={t('tx.moveTop')}
                        onClick={() => onReorder(item.id, 'top')}
                      >
                        <Icon name="chevrons-up" size={12} />
                      </button>
                      <button
                        class="icon-btn"
                        title={t('tx.moveUp')}
                        onClick={() => onReorder(item.id, 'up')}
                      >
                        <Icon name="arrow-up" size={12} />
                      </button>
                      <button
                        class="icon-btn"
                        title={t('tx.moveDown')}
                        onClick={() => onReorder(item.id, 'down')}
                      >
                        <Icon name="arrow-down" size={12} />
                      </button>
                    </div>
                  )}
                </div>
              </div>
            )
          })}
        </div>
      )}
    </div>
  )
}
