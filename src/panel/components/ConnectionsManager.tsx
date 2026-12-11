import { useEffect, useMemo, useState } from 'preact/hooks'
import { deduplicateHostsForDisplay } from '../../shared/host-display.ts'
import type {
  HostConnectionState,
  HostProfile,
  HostSftpState,
  PaneEndpoint,
  PaneId
} from '../../shared/types.ts'
import { t } from '../i18n/index.ts'
import { Icon } from './Icons.tsx'

export interface ConnectionsManagerProps {
  hosts: HostProfile[]
  hostStates: Record<string, HostSftpState>
  leftEndpoint: PaneEndpoint
  rightEndpoint: PaneEndpoint | null
  onClose: () => void
  onConnect: (hostId: string, forceReconnect?: boolean) => Promise<void>
  onDisconnect: (hostId: string) => Promise<void>
  onAssignToPane: (pane: PaneId, endpoint: PaneEndpoint) => Promise<void>
  onEditHost: (profile?: Partial<HostProfile>) => void
  onRefreshHosts: () => void
}

function getRealState(hostId: string, hostStates: Record<string, HostSftpState>): HostConnectionState {
  return hostStates[hostId]?.state || 'disconnected'
}

function stateDotClass(state: HostConnectionState): string {
  if (state === 'connected') return 'connected'
  if (state === 'connecting') return 'connecting'
  return 'disconnected'
}

function stateLabel(state: HostConnectionState): string {
  if (state === 'connected') return t('state.connected')
  if (state === 'connecting') return t('state.reconnecting')
  if (state === 'error') return t('state.connError')
  return t('state.disconnected')
}

export function ConnectionsManager(props: ConnectionsManagerProps) {
  const [search, setSearch] = useState('')

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') props.onClose()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [props])

  const uniqueHosts = useMemo(() => {
    const inUse = new Set<string>()
    if (props.leftEndpoint.kind === 'remote') inUse.add(props.leftEndpoint.hostId)
    if (props.rightEndpoint?.kind === 'remote') inUse.add(props.rightEndpoint.hostId)
    return deduplicateHostsForDisplay(props.hosts, props.hostStates, inUse)
  }, [props.hosts, props.hostStates, props.leftEndpoint, props.rightEndpoint])

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase()
    if (!q) return uniqueHosts
    return uniqueHosts.filter(
      (h) =>
        h.name.toLowerCase().includes(q) ||
        (h.hostname || '').toLowerCase().includes(q) ||
        (h.orcaVpnHost || '').toLowerCase().includes(q) ||
        h.sourceLabel.toLowerCase().includes(q)
    )
  }, [uniqueHosts, search])

  const groups = useMemo(() => {
    const active = filtered.filter((h) => {
      const st = getRealState(h.id, props.hostStates)
      return st === 'connected' || st === 'connecting'
    })
    const activeIds = new Set(active.map((h) => h.id))
    const orcaRemotes = filtered.filter((h) => !activeIds.has(h.id) && h.kind === 'orca-env')
    const sshHosts = filtered.filter(
      (h) => !activeIds.has(h.id) && (h.kind === 'orca-ssh' || h.kind === 'ssh-config')
    )
    const manual = filtered.filter((h) => !activeIds.has(h.id) && h.kind === 'manual')
    return { active, orcaRemotes, sshHosts, manual }
  }, [filtered, props.hostStates])

  const renderHostRow = (host: HostProfile) => {
    const live = props.hostStates[host.id]
    const state = getRealState(host.id, props.hostStates)
    const inLeft = props.leftEndpoint.kind === 'remote' && props.leftEndpoint.hostId === host.id
    const inRight = props.rightEndpoint?.kind === 'remote' && props.rightEndpoint.hostId === host.id
    const subInfo = host.orcaVpnHost || host.hostname || host.sshAlias || ''

    return (
      <div key={host.id} class={`conn-row ${inLeft || inRight ? 'in-use' : ''}`}>
        <div class="conn-row-main">
          <span class={`status-dot ${stateDotClass(state)}`} title={live?.error || stateLabel(state)} />
          <div class="conn-row-info">
            <div class="conn-row-title">
              <span class="conn-row-name">{host.name}</span>
              {inLeft && <span class="pill running">{t('side.leftShort')}</span>}
              {inRight && <span class="pill running">{t('side.rightShort')}</span>}
            </div>
            <div class="conn-row-sub">
              <span>{stateLabel(state)}</span>
              {subInfo && <span> · {subInfo}</span>}
            </div>
            {state === 'error' && live?.error && (
              <div class="conn-row-err" title={live.error}>
                {live.error}
              </div>
            )}
          </div>
        </div>

        <div class="conn-row-actions">
          {state === 'connected' ? (
            <>
              {!inRight && (
                <button
                  class="btn xs"
                  title={t('conn.openRight')}
                  onClick={() => void props.onAssignToPane('right', { kind: 'remote', hostId: host.id }).then(props.onClose)}
                >
                  {t('side.rightShort')}
                </button>
              )}
              {!inLeft && (
                <button
                  class="btn xs"
                  title={t('conn.openLeft')}
                  onClick={() => void props.onAssignToPane('left', { kind: 'remote', hostId: host.id }).then(props.onClose)}
                >
                  {t('side.leftShort')}
                </button>
              )}
              <button
                class="icon-btn"
                title={t('conn.reconnectTitle')}
                onClick={() => void props.onConnect(host.id, true)}
              >
                <Icon name="refresh" size={12} />
              </button>
              <button
                class="btn xs ghost"
                title={t('conn.disconnect')}
                onClick={() => void props.onDisconnect(host.id)}
              >
                {t('conn.disconnect')}
              </button>
            </>
          ) : state === 'connecting' ? (
            <span class="pill paused">{t('state.connectingShort')}</span>
          ) : (
            <button
              class="btn xs primary"
              onClick={() => void props.onConnect(host.id, false)}
            >
              {t('conn.connect')}
            </button>
          )}
          <button
            class="icon-btn"
            title={t('conn.editHostTitle')}
            onClick={() => props.onEditHost(host)}
          >
            <Icon name="settings" size={13} />
          </button>
        </div>
      </div>
    )
  }

  return (
    <div class="editor-overlay">
      <div class="editor-header">
        <div class="editor-title-wrap">
          <div class="editor-title">
            <Icon name="server" size={14} />
            <span>{t('conn.managerTitle')}</span>
          </div>
        </div>

        <div class="header-actions">
          <button class="icon-btn" title={t('conn.refreshTitle')} onClick={props.onRefreshHosts}>
            <Icon name="refresh" size={14} />
          </button>
          <button class="btn primary xs" onClick={() => props.onEditHost(undefined)}>
            <Icon name="plus" size={12} /> {t('conn.newConnection')}
          </button>
          <button class="icon-btn" title={t('common.closeEsc')} onClick={props.onClose}>
            <Icon name="close" size={14} />
          </button>
        </div>
      </div>

      <div class="editor-find-bar">
        <input
          class="search-input"
          style={{ height: '26px', paddingLeft: '8px' }}
          placeholder={t('conn.filterPlaceholder')}
          value={search}
          onInput={(e) => setSearch((e.target as HTMLInputElement).value)}
        />
        {search && (
          <button class="btn xs ghost" onClick={() => setSearch('')}>
            {t('common.clear')}
          </button>
        )}
      </div>

      <div class="conn-manager-body">
        {groups.active.length > 0 && (
          <div class="conn-group">
            <div class="conn-group-title">{t('conn.groupActive', { count: groups.active.length })}</div>
            {groups.active.map(renderHostRow)}
          </div>
        )}

        {groups.orcaRemotes.length > 0 && (
          <div class="conn-group">
            <div class="conn-group-title">{t('conn.groupOrca', { count: groups.orcaRemotes.length })}</div>
            {groups.orcaRemotes.map(renderHostRow)}
          </div>
        )}

        {groups.sshHosts.length > 0 && (
          <div class="conn-group">
            <div class="conn-group-title">{t('conn.groupSsh', { count: groups.sshHosts.length })}</div>
            {groups.sshHosts.map(renderHostRow)}
          </div>
        )}

        {groups.manual.length > 0 && (
          <div class="conn-group">
            <div class="conn-group-title">{t('conn.groupManual', { count: groups.manual.length })}</div>
            {groups.manual.map(renderHostRow)}
          </div>
        )}

        {filtered.length === 0 && (
          <div class="empty-state">
            <Icon name="server" size={24} />
            <h3>{t('conn.emptyTitle')}</h3>
            <p>{t('conn.emptyDesc')}</p>
          </div>
        )}
      </div>
    </div>
  )
}
