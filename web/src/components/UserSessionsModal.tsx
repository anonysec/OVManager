import { useTranslation } from 'react-i18next';
import Modal from './Modal';
import { Button } from './ui';
import './UserSessionsModal.css';

type UserSessionsModalProps = {
  isOpen: boolean;
  user: any;
  data: any;
  loading: boolean;
  disconnecting?: boolean;
  error: string | null;
  onClose: () => void;
  onRefresh: () => void;
  onDisconnect: () => void;
};

const UserSessionsModal = ({ isOpen, user, data, loading, disconnecting = false, error, onClose, onRefresh, onDisconnect }: UserSessionsModalProps) => {
  const { t } = useTranslation();
  const nodes = Array.isArray(data?.nodes) ? data.nodes : [];
  const unavailableNodeCount = Math.max(
    0,
    Number(data?.unavailable_nodes) || 0,
    nodes.filter((node: any) => node?.reachable === false).length,
  );
  const totalNodeCount = Math.max(unavailableNodeCount, Number(data?.total_nodes) || 0, nodes.length);
  const hasPartialDiagnostics = Boolean(data?.partial) || unavailableNodeCount > 0;
  const hasRegistryPayload = Array.isArray(data?.global_registry);
  const registry = hasRegistryPayload ? data.global_registry : [];
  const registryUnavailable = Boolean(data?.global_registry_error) || !hasRegistryPayload;
  const nodeRows = nodes.map((node: any) => {
    const commonNames = [...new Set((Array.isArray(node.live_sessions) ? node.live_sessions : [])
      .map((session: any) => String(session?.username ?? session?.common_name ?? '').trim())
      .filter(Boolean))];
    const unavailable = node.reachable === false;
    return {
      ...node,
      common_name: commonNames.join(', ') || (unavailable ? t('unavailable', 'Unavailable') : '—'),
      live_count: unavailable ? null : node.live_count ?? 0,
      auth_events: unavailable ? null : node.auth_events ?? node.auth_errors ?? 0,
    };
  });
  const fmt = (value: any) => value == null ? '—' : Number(value || 0).toLocaleString();

  const policy = (data?.policy || []).join(', ');
  const recommendation = String(data?.recommendation || '').trim();
  const showRecommendation = Boolean(recommendation)
    && !(hasPartialDiagnostics && /diagnostic/i.test(recommendation));
  const active = Number(data?.active_connections ?? data?.totals?.live_count ?? 0);
  const maxLogins = Number(data?.max_logins ?? 0);
  const max = data?.max_logins === 0 ? '∞' : (data?.max_logins ?? '—');
  const pending = maxLogins > 0 && active > maxLogins ? active - maxLogins : 0;

  return (
    <Modal isOpen={isOpen} onClose={onClose} title={`${t('sessionsTitle', 'User sessions')} — ${user?.name || ''}`} size="large">
      {error && <div className="us-error" role="alert">{error}</div>}
      {loading ? (
        <p className="us-empty">{t('loading', 'Loading...')}</p>
      ) : (
        <>
          <div className="us-summary">
            <div className="us-fact">
              <span className="us-label">{t('activeMax', 'Active / Max')}</span>
              <strong>{pending > 0 ? `${maxLogins}/${maxLogins}` : `${active}/${max}`}</strong>
              {pending > 0 && (
                <small className="us-pending" title={t('limitPendingHint', '{{count}} extra session(s) are still registered by the node (failed or expired connections). They are released automatically; new connections are admitted up to the limit.', { count: pending })}>
                  {t('limitPendingCount', '+{{count}} pending', { count: pending })}
                </small>
              )}
            </div>
            <div className="us-fact">
              <span className="us-label">{t('mode', 'Mode')}</span>
              <strong>{data?.mode || '—'}</strong>
            </div>
            <div className="us-fact">
              <span className="us-label">{t('policy', 'Policy')}</span>
              <strong>{policy || '—'}</strong>
            </div>
            <div className="us-fact">
              <span className="us-label">{t('registry', 'Registry')}</span>
              <strong>{registryUnavailable ? t('unavailable', 'Unavailable') : fmt(registry.length)}</strong>
            </div>
          </div>

          {hasPartialDiagnostics && (
            <p className="us-alert" role="status">
              {unavailableNodeCount > 0
                ? t('nodeDiagnosticsPartial', '{{unavailable}} of {{total}} nodes could not provide diagnostics; counts include reachable nodes only.', {
                  unavailable: unavailableNodeCount,
                  total: totalNodeCount,
                })
                : t('nodeDiagnosticsIncomplete', 'Node diagnostics are incomplete; counts may be partial.')}
            </p>
          )}
          {showRecommendation && <p className="us-note">{recommendation}</p>}

          <section className="us-section">
            <div className="us-section-head">
              <h3>{t('node', 'Node')} sessions</h3>
              <span className="us-count">{nodeRows.length}</span>
            </div>
            {nodeRows.length ? (
              <div className="us-rows">
                {nodeRows.map((n: any, i: number) => (
                  <div className="us-node" key={`${n.node}-${i}`}>
                    <span className="us-node-name">{n.node}</span>
                    <span className="us-node-user" title={n.common_name}>{n.common_name}</span>
                    <span className="us-node-stat">
                      <b>{fmt(n.live_count)}</b>
                      <small>{t('liveSessions', 'Live')}</small>
                    </span>
                    <span className="us-node-stat">
                      <b>{fmt(n.auth_events)}</b>
                      <small>{t('authErrors', 'Auth events')}</small>
                    </span>
                  </div>
                ))}
              </div>
            ) : (
              <p className="us-empty">{t('noNodeSessions', 'No node sessions.')}</p>
            )}
          </section>

          <section className="us-section">
            <div className="us-section-head">
              <h3>{t('registry', 'Global registry')}</h3>
              {!registryUnavailable && <span className="us-count">{registry.length}</span>}
            </div>
            {registryUnavailable ? (
              <p className="us-empty">{t('registryUnavailable', 'The panel does not currently collect global registry data.')}</p>
            ) : registry.length ? (
              <div className="us-rows">
                {registry.map((r: any, i: number) => (
                  <div className="us-registry-row" key={`${r.common_name}-${r.updated_at || r.created_at_utc}-${i}`}>
                    <span className="us-registry-name">{r.common_name}</span>
                    <span className="us-registry-node">{r.node_name || r.node || '—'}</span>
                    <span className="us-registry-time">
                      {r.updated_at ? new Date(r.updated_at * 1000).toLocaleString() : (r.created_at_utc ? new Date(r.created_at_utc).toLocaleString() : '—')}
                    </span>
                  </div>
                ))}
              </div>
            ) : (
              <p className="us-empty">{t('noRegistryEntries', 'No registry entries.')}</p>
            )}
          </section>
        </>
      )}

      <div className="us-actions">
        <Button variant="ghost" onClick={onRefresh} disabled={loading || disconnecting}>{t('refresh', 'Refresh')}</Button>
        <Button variant="danger" onClick={onDisconnect} disabled={loading || disconnecting || active === 0}>{t('disconnect', 'Disconnect sessions')}</Button>
      </div>
    </Modal>
  );
};

export default UserSessionsModal;
