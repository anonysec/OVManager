// Copyright (c) 2026 anonysec
// SPDX-License-Identifier: MIT

import { useState, useEffect, useCallback } from 'react';
import { useTranslation } from 'react-i18next';
import { Link } from 'react-router-dom';
import { useLive } from '../../context/LiveContext';
import apiClient from '../../services/api';
import { PanelSkeleton } from '../../components/ui';
import ErrorState from '../../components/ui/ErrorState';
import { FiBell, FiShield } from 'react-icons/fi';
import { Card, Stat } from './shared';
import '../Settings.css';
import { groupSecurityEvents } from './groupSecurityEvents';
import type { GroupedSecurityEvent as GroupedEvent, SecurityEvent as SecEvent } from './groupSecurityEvents';

const SEVERITY_RANK: Record<string, number> = { failure: 0, warn: 1, policy: 2 };

interface PanelAuthEvent {
  ts?: number;
  time_local?: string;
  action?: string;
  target?: string;
  ip?: string;
  user_agent?: string;
  reason?: string;
}

interface SecNodeStat {
  node?: string;
  auth_failures?: number;
  auth_errors?: number;
  tls_failures?: number;
  tunnel_auth_failures?: number;
  policy_rejects?: number;
  warn_events?: number;
  live?: number | string;
  classified?: boolean;
}

interface SecSummary {
  events?: SecEvent[];
  auth_failures?: number;
  auth_errors?: number;
  tls_failures?: number;
  tunnel_auth_failures?: number;
  panel_auth_failures?: number;
  panel_auth_events?: PanelAuthEvent[];
  panel_auth_by_ip?: Array<{ ip?: string; count?: number }>;
  policy_rejects?: number;
  warn_events?: number;
  stale_markers?: number;
  unclassified_nodes?: string[];
  per_node?: SecNodeStat[];
  timezone?: string;
  hours?: number;
  ongoing_users?: string[];
}

const reasonLabel = (t: any, ev: SecEvent) => {
  const known: Record<string, string> = {
    disabled: t('secReasonDisabled', 'User disabled'),
    max_logins: t('secReasonMaxLogins', 'Max devices reached'),
    global_policy: t('secReasonGlobalPolicy', 'Blocked by panel policy'),
    global_check: t('secReasonGlobalCheck', 'Panel check failed'),
    fail_closed: t('secReasonFailClosed', 'Node state missing'),
    takeover_failed: t('secReasonTakeover', 'Old session not closed'),
    mgmt_degraded: t('secReasonMgmt', 'Management unavailable'),
    tls: t('secReasonTls', 'TLS handshake failed'),
    tls_auth: t('secReasonTlsAuth', 'Certificate rejected'),
    other: t('secReasonOther', 'Unclassified reject'),
  };
  return known[ev.action as string] || ev.reason || t('secReasonOther', 'Unclassified reject');
};

const panelReasonLabel = (t: any, reason?: string) => {
  if (reason === 'invalid credentials') return t('secInvalidCredentials', 'Invalid credentials');
  if (reason === 'invalid setup key') return t('secInvalidSetupKey', 'Invalid setup key');
  return reason || '—';
};

const EventRow = ({ ev, t }: { ev: GroupedEvent; t: any }) => {
  const when = ev.time_local || (ev.ts ? new Date(ev.ts * 1000).toLocaleString() : t('secTimeUnknown', 'time unknown'));
  const who = ev.user_known === false
    ? `${ev.user || ev.cn || '—'} (${t('secNoSuchUser', 'no such user')})`
    : (ev.user || ev.cn || ev.peer || '—');
  return (
    <div className={`sp-node-row sp-err-row sp-ev sp-ev--${ev.severity || 'warn'}`}>
      <span className="sp-node-name">{who}</span>
      <span className="sp-cell-sub">
        {[ev.node, when, ev.peer && ev.peer !== who ? ev.peer : ''].filter(Boolean).join(' · ')}
      </span>
      <span className="sp-ev-tags">
        {Number(ev.count) > 1 && <span className="sp-badge">{t('secRepeatCount', '{{count}}x', { count: ev.count })}</span>}
        {ev.ongoing && <span className="sp-badge sp-badge--ongoing">{t('secOngoing', 'ongoing')}</span>}
        <span className={`sp-badge${ev.severity === 'failure' ? ' danger' : ev.severity === 'warn' ? ' warn' : ''}`}>
          {reasonLabel(t, ev)}
        </span>
      </span>
    </div>
  );
};

const PanelAuthRow = ({ ev, t }: { ev: PanelAuthEvent; t: any }) => (
  <div className="sp-node-row sp-err-row sp-ev sp-ev--failure">
    <span className="sp-node-name">{ev.target || '—'}</span>
    <span className="sp-cell-sub">
      {[ev.time_local, ev.ip].filter(Boolean).join(' · ')}
    </span>
    <span className="sp-ev-tags">
      <span className="sp-badge danger">
        {ev.action === 'Auth.ClaimFailed' ? t('secPanelClaimFailed', 'Claim failed') : t('secPanelSignInFailed', 'Failed sign-in')}
      </span>
      {ev.reason && <span className="sp-badge">{panelReasonLabel(t, ev.reason)}</span>}
    </span>
  </div>
);

/* ═══════════════════════════════════════════════════════
   SECURITY — panel sign-ins, tunnel auth/TLS and policy
   ═══════════════════════════════════════════════════════ */
const SecuritySection = () => {
  const { t } = useTranslation();
  const { refreshTick } = useLive();
  const [hours, setHours] = useState(8);
  const [sec, setSec] = useState<SecSummary | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      setLoading(true);
      setError(null);
      const r = await apiClient.get(`/security/summary?hours=${hours}`);
      setSec(r.data?.data || null);
    } catch {
      setError(t('failedToLoad', 'Failed to load'));
    } finally {
      setLoading(false);
    }
  }, [hours, t]);

  useEffect(() => { load(); }, [load, refreshTick]);

  const events: SecEvent[] = Array.isArray(sec?.events) ? (sec?.events as SecEvent[]) : [];
  const grouped = groupSecurityEvents(events);
  const danger = grouped.filter((e) => e.severity === 'failure');
  const takeover = grouped.filter((e) => e.action === 'takeover_failed');
  const authDanger = danger.filter((e) => e.action !== 'takeover_failed');
  const rest = grouped.filter((e) => e.severity !== 'failure' && e.action !== 'takeover_failed')
    .sort((a, b) => (SEVERITY_RANK[a.severity as string] ?? 3) - (SEVERITY_RANK[b.severity as string] ?? 3));

  const tunnelAuthFailures = sec?.tunnel_auth_failures ?? Math.max(0, (sec?.auth_failures ?? sec?.auth_errors ?? 0) - (sec?.tls_failures ?? 0));
  const tlsFailures = sec?.tls_failures ?? 0;
  const panelAuthFailures = sec?.panel_auth_failures ?? (sec?.panel_auth_events?.length ?? 0);
  const panelAuth = (sec?.panel_auth_events || []).slice(0, 20);
  const panelByIP = (sec?.panel_auth_by_ip || []).filter((row) => row.ip);
  const policyRejects = sec?.policy_rejects || 0;
  const staleMarkers = sec?.stale_markers || 0;
  const noFailures = panelAuthFailures === 0 && tunnelAuthFailures === 0 && tlsFailures === 0;

  return (
    <div className="sp-cards">
      <Card title={t('securityCard', 'Connection Events')} icon={FiShield}>
        <div className="sec-toolbar">
          <div className="sp-hours-toggle" role="group" aria-label={t('securityWindow', 'Time window')}>
            {[4, 8, 12, 24, 48].map((h) => (
              <button key={h} type="button" className={`sp-hour-btn${hours === h ? ' active' : ''}`} aria-pressed={hours === h} onClick={() => setHours(h)}>
                {t('hoursSuffix', '{{h}}h', { h })}
              </button>
            ))}
          </div>
          <Link className="sp-link" to="/settings?tab=notifications&section=alerts">
            <FiBell size={14} aria-hidden="true" /> {t('secConfigureAlerts', 'Configure alerts')}
          </Link>
        </div>

        {error && <ErrorState title={t('error', 'Error')} message={error} onRetry={load} />}
        {loading && !error && <PanelSkeleton lines={3} label={t('loading', 'Loading…')} />}
        {!loading && !error && sec && (
          <div className="sp-stats-grid">
            <Stat label={t('secPanelAuth', 'Panel sign-in failures')} value={panelAuthFailures} tone={panelAuthFailures > 0 ? 'danger' : null} />
            <Stat label={t('secTunnelAuth', 'Tunnel auth failures')} value={tunnelAuthFailures} tone={tunnelAuthFailures > 0 ? 'danger' : null} />
            <Stat label={t('secTlsFailures', 'TLS failures')} value={tlsFailures} tone={tlsFailures > 0 ? 'warn' : null} />
            <Stat label={t('policyRejects', 'Blocked by policy')} value={policyRejects} tone={policyRejects > 0 ? 'warn' : null} />
            <Stat label={t('staleMarkers', 'Stale Markers')} value={staleMarkers} tone={staleMarkers > 5 ? 'warn' : null} />
          </div>
        )}

        {!loading && !error && sec && noFailures && (
          <p className="sp-hint sp-mt-12">
            {t('secNoFailures', 'No authentication or TLS failures in this window. Warnings and expected blocks below include policy decisions.')}
          </p>
        )}

        {!loading && !error && panelAuthFailures > 0 && (
          <section className="sp-mt-16">
            <p className="sp-label-xs sp-mb-6">{t('secPanelAuthTitle', 'Panel authentication')}</p>
            <p className="sp-hint sp-mb-12">{t('secPanelAuthDesc', 'Failed panel passwords and claim keys, newest first.')}</p>
            <div className="sp-node-list">
              {panelAuth.map((e, i) => <PanelAuthRow key={`${e.ts}-${e.target}-${i}`} ev={e} t={t} />)}
            </div>
            {panelByIP.length > 0 && (
              <div className="sp-mt-12">
                <p className="sp-label-xs sp-mb-6">{t('secTopIPs', 'Top source IPs')}</p>
                <div className="sp-chip-row">
                  {panelByIP.map((row) => (
                    <span key={row.ip} className="sp-chip">{row.ip} ×{row.count}</span>
                  ))}
                </div>
              </div>
            )}
          </section>
        )}

        {authDanger.length > 0 && (
          <div className="sp-mt-16">
            <p className="sp-label-xs sp-mb-6">{t('secDangerTitle', 'Tunnel authentication / TLS failures')}</p>
            <div className="sp-node-list">
              {authDanger.slice(0, 20).map((e) => <EventRow key={`${e.action}-${e.user}-${e.node}`} ev={e} t={t} />)}
            </div>
          </div>
        )}

        {takeover.length > 0 && (
          <div className="sp-mt-16">
            <p className="sp-label-xs sp-mb-6">{t('secTakeoverTitle', 'Session takeover')}</p>
            <div className="sp-node-list">
              {takeover.slice(0, 20).map((e) => <EventRow key={`${e.action}-${e.user}-${e.node}`} ev={e} t={t} />)}
            </div>
          </div>
        )}

        {rest.length > 0 && (
          <div className="sp-mt-16">
            <p className="sp-label-xs sp-mb-6">{t('secBlockedTitle', 'Warnings and expected blocks')}</p>
            <div className="sp-node-list">
              {rest.slice(0, 20).map((e) => <EventRow key={`${e.action}-${e.user}-${e.node}`} ev={e} t={t} />)}
            </div>
          </div>
        )}

        {Array.isArray(sec?.per_node) && sec!.per_node!.length > 0 && (
          <div className="sp-mt-16">
            <p className="sp-label-xs sp-mb-6">{t('secPerNodeTitle', 'Per node')}</p>
            <div className="sp-node-list">
              {sec!.per_node!.map((n) => (
                <div key={n.node} className="sp-node-row">
                  <span className="sp-node-name">{n.node}</span>
                  <span className={`sp-badge${(n.tunnel_auth_failures ?? n.auth_failures ?? n.auth_errors ?? 0) > 0 ? ' danger' : ''}`}>
                    {n.tunnel_auth_failures ?? n.auth_failures ?? n.auth_errors ?? 0} {t('secFail', 'fail')}
                  </span>
                  <span className={`sp-badge${(n.tls_failures ?? 0) > 0 ? ' warn' : ''}`}>
                    {n.tls_failures ?? 0} TLS
                  </span>
                  <span className="sp-badge">{n.policy_rejects || 0} {t('secBlocked', 'blocked')}</span>
                  <span className="sp-badge">{n.live} {t('secLive', 'live')}</span>
                  {n.classified === false && <span className="sp-badge warn">{t('secEstimated', 'estimated')}</span>}
                </div>
              ))}
            </div>
          </div>
        )}

        {Array.isArray(sec?.unclassified_nodes) && sec!.unclassified_nodes!.length > 0 && (
          <p className="sp-hint sp-mt-12">
            {t('secUnclassifiedNodes', 'Reason split is estimated for {{nodes}} (older node version). Update the node for exact per-event reasons.', { nodes: sec!.unclassified_nodes!.join(', ') })}
          </p>
        )}

        {Array.isArray(sec?.ongoing_users) && sec!.ongoing_users!.length > 0 && (
          <div className="sp-mt-12">
            <p className="sp-label-xs sp-mb-6">{t('secStillTrying', 'Still retrying (last hour)')}</p>
            <div className="sp-chip-row">
              {sec!.ongoing_users!.map((u) => <span key={u} className="sp-chip">{u}</span>)}
            </div>
          </div>
        )}

        {(sec?.timezone || sec?.hours) && (
          <p className="sp-hint sp-mt-12">
            {t('securityWindow', 'Window: last {{hours}}h · {{timezone}}', { hours: sec?.hours ?? hours, timezone: sec?.timezone || 'UTC' })}
          </p>
        )}

        {!loading && !error && events.length === 0 && panelAuthFailures === 0 && (
          <p className="sp-hint sp-mt-12">{t('secNoEvents', 'No connection events in this window.')}</p>
        )}
      </Card>
    </div>
  );
};

export default SecuritySection;
