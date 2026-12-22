// Copyright (c) 2026 anonysec
// SPDX-License-Identifier: MIT

import { useState, useEffect, useMemo, useCallback, useRef } from 'react';
import { useNavigate } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import apiClient from '../services/api';
import { asList } from '../utils/apiData';
import { FiActivity, FiServer, FiUsers, FiBarChart2, FiPlus, FiCpu, FiDatabase, FiHardDrive, FiClock, FiWifi, FiAlertTriangle, FiRefreshCw } from 'react-icons/fi';
import { formatBytes } from '../utils/format';
import { daysUntil } from '../utils/time';
import { DATA_REFRESH_SEC, deriveNotifications } from '../utils/notifPrefs';
import { createQueuedRefresh } from '../utils/queuedRefresh';
import { settle } from '../hooks/settle';
import { useLive } from '../context/LiveContext';
import { Button, Card, ErrorState, PageHeader } from '../components/ui';
import KpiCard from '../components/dashboard/KpiCard';
import AlertStrip from '../components/dashboard/AlertStrip';
import TopUsers from '../components/dashboard/TopUsers';
import StreamChart from '../components/dashboard/StreamChart';
import './Dashboard.css';

/* KPI space is tight; minutes only matter below a day. */
const formatUptimeKpi = (seconds: number | string | null | undefined) => {
  const n = Number(seconds);
  if (!Number.isFinite(n) || n < 0) return '—';
  const d = Math.floor(n / 86400);
  const h = Math.floor((n % 86400) / 3600);
  const m = Math.floor((n % 3600) / 60);
  if (d > 0) return `${d}d ${h}h`;
  if (h > 0) return `${h}h ${m}m`;
  return `${m}m`;
};

const sumPositiveDeltas = (values: number[]) => {
  const list = (values || []).map(Number).filter(Number.isFinite);
  if (list.length < 2) return null;
  let sum = 0;
  for (let i = 1; i < list.length; i += 1) {
    const delta = list[i] - list[i - 1];
    if (delta > 0) sum += delta;
  }
  return sum;
};

const ServerStats = () => {
  const navigate = useNavigate();
  const { t } = useTranslation();
  const [stats, setStats] = useState<any>(null);
  const [users, setUsers] = useState<any[] | null>(null);
  const [nodes, setNodes] = useState<any[] | null>(null);
  const [nodeStatus, setNodeStatus] = useState<any>({});
  const [serverNotifs, setServerNotifs] = useState<any[]>([]);
  const [topUsers, setTopUsers] = useState<any[] | null>(null);
  const [trafficSeries, setTrafficSeries] = useState<{ conns: number[]; bytes: number[] }>({ conns: [], bytes: [] });
  const [probesDone, setProbesDone] = useState(false);
  const [loading, setLoading] = useState(true);

  const [errors, setErrors] = useState<any>({});

  const probeGen = useRef(0);
  const usersRequestGen = useRef(0);
  const nodesRequestGen = useRef(0);
  const metricsRequestGen = useRef(0);

  const loadDataWork = useCallback(async (background = false) => {
    if (!background) setLoading(true);
    const usersRequest = ++usersRequestGen.current;
    const nodesRequest = ++nodesRequestGen.current;
    const metricsRequest = ++metricsRequestGen.current;

    const res: any = await settle({
      stats: apiClient.get('/server/info', { silent: true }),
      nodes: apiClient.get('/nodes/', { silent: true }),
      metrics: apiClient.get('/metrics/history?hours=24', { silent: true }),
      users: apiClient.get('/users/', { silent: true }),
      notifs: apiClient.get('/notifications/', { silent: true }),
      topUsers: apiClient.get('/users/traffic/top', { silent: true }),
    });

    const nextErrors: any = {};

    if (res.stats?.ok) setStats(res.stats.data.data?.data || res.stats.data.data || null);
    else if (res.stats) nextErrors.stats = res.stats.error;

    const usersCurrent = usersRequest === usersRequestGen.current;
    if (usersCurrent && res.users.ok) setUsers(asList(res.users.data, 'users'));
    else if (usersCurrent) nextErrors.users = res.users.error;

    const nodesCurrent = nodesRequest === nodesRequestGen.current;
    let nodesData: any[] = [];
    if (nodesCurrent && res.nodes?.ok) {
      nodesData = asList(res.nodes.data, 'nodes');
      setNodes(nodesData);
    } else if (nodesCurrent && res.nodes) nextErrors.nodes = res.nodes.error;

    const metricsCurrent = metricsRequest === metricsRequestGen.current;
    if (metricsCurrent && res.metrics?.ok) {
      const series = res.metrics.data.data?.data?.traffic || res.metrics.data.data?.traffic || [];
      setTrafficSeries({
        conns: series.map((p: any) => Number(p.active_connections || 0)),
        bytes: series.map((p: any) => Number(p.total_used || 0)),
      });
    } else if (metricsCurrent && res.metrics) nextErrors.metrics = res.metrics.error;

    if (res.notifs?.ok) {
      const items = res.notifs.data.data?.data ?? res.notifs.data.data ?? [];
      setServerNotifs(Array.isArray(items) ? items : []);
    } else if (res.notifs) nextErrors.notifs = res.notifs.error;

    if (res.topUsers?.ok) {
      const items = res.topUsers.data.data?.data ?? res.topUsers.data.data ?? [];
      setTopUsers(Array.isArray(items) ? items : []);
    } else {
      nextErrors.topUsers = res.topUsers?.error;
      setTopUsers(null);
    }

    const errorKeys = ['stats', 'users', 'nodes', 'metrics', 'notifs', 'topUsers'];
    setErrors((previous: any) => {
      const next = { ...previous };
      errorKeys.forEach((key) => {
        if ((key === 'users' && !usersCurrent) || (key === 'nodes' && !nodesCurrent) || (key === 'metrics' && !metricsCurrent)) return;
        if (nextErrors[key]) next[key] = nextErrors[key];
        else delete next[key];
      });
      return next;
    });
    setLoading(false);

    try {
      if (!nodesCurrent || !res.nodes?.ok) return;
      const gen = ++probeGen.current;
      const results = await Promise.all(nodesData.map(async (n: any) => {
        if (!n.status) return [n.id, { status: 'inactive', session_diagnostics: {}, node_info: {}, latency_ms: 0, reachable: false }];
        try {
          const r = await apiClient.get(`/nodes/${n.id}/status`, { timeout: 4000, silent: true });
          return [n.id, r.data?.data || {}];
        } catch { return [n.id, { status: 'unreachable', session_diagnostics: undefined, node_info: undefined, latency_ms: 0, reachable: false }]; }
      }));
      if (gen !== probeGen.current || nodesRequest !== nodesRequestGen.current) return;
      setNodeStatus(Object.fromEntries(results));
      setProbesDone(true);
    } catch (e) { console.warn('server stats load failed', e); /* keep previous */ }
  }, []);
  const loadDataQueueRef = useRef<((background?: boolean) => Promise<void>) | null>(null);
  const loadDataWorkRef = useRef<typeof loadDataWork | null>(null);
  const loadData = useCallback((background = false) => {
    if (loadDataWorkRef.current !== loadDataWork) {
      loadDataWorkRef.current = loadDataWork;
      loadDataQueueRef.current = createQueuedRefresh(loadDataWork);
    }
    return loadDataQueueRef.current?.(background) ?? Promise.resolve();
  }, [loadDataWork]);

  const loadUsersEventWork = useCallback(async (includeSecondaryData = true) => {
    const request = ++usersRequestGen.current;
    const metricsRequest = ++metricsRequestGen.current;
    const res: any = await settle({
      users: apiClient.get('/users/', { silent: true }),
      ...(includeSecondaryData ? {
        notifs: apiClient.get('/notifications/', { silent: true }),
          topUsers: apiClient.get('/users/traffic/top', { silent: true }),
      } : {}),
      metrics: apiClient.get('/metrics/history?hours=24', { silent: true }),
    });
    if (request !== usersRequestGen.current || metricsRequest !== metricsRequestGen.current) return;

    if (res.users.ok) setUsers(asList(res.users.data, 'users'));
    if (res.notifs?.ok) {
      const items = res.notifs.data.data?.data ?? res.notifs.data.data ?? [];
      setServerNotifs(Array.isArray(items) ? items : []);
    }
    if (res.topUsers?.ok) {
      const items = res.topUsers.data.data?.data ?? res.topUsers.data.data ?? [];
      setTopUsers(Array.isArray(items) ? items : []);
    }
    if (res.metrics?.ok) {
      const series = res.metrics.data.data?.data?.traffic || res.metrics.data.data?.traffic || [];
      setTrafficSeries({
        conns: series.map((p: any) => Number(p.active_connections || 0)),
        bytes: series.map((p: any) => Number(p.total_used || 0)),
      });
    }
    setErrors((previous: any) => {
      const next = { ...previous };
      if (res.users.ok) delete next.users;
      else next.users = res.users.error;
      if (res.notifs) {
        if (res.notifs.ok) delete next.notifs;
        else next.notifs = res.notifs.error;
      }
      if (res.topUsers) {
        if (res.topUsers.ok) delete next.topUsers;
        else next.topUsers = res.topUsers.error;
      }
      if (res.metrics) {
        if (res.metrics.ok) delete next.metrics;
        else next.metrics = res.metrics.error;
      }
      return next;
    });
  }, []);
  const loadUsersForEvent = useMemo(() => createQueuedRefresh(loadUsersEventWork), [loadUsersEventWork]);

  const loadNodesEventWork = useCallback(async () => {
    const request = ++nodesRequestGen.current;
    try {
      const response = await apiClient.get('/nodes/', { silent: true });
      if (request !== nodesRequestGen.current) return;
      if (response.data?.success === false) throw new Error(response.data?.msg || 'Could not load nodes');
      const nodesData = asList(response.data, 'nodes');
      setNodes(nodesData);
      setErrors((previous: any) => {
        const next = { ...previous };
        delete next.nodes;
        return next;
      });

      const gen = ++probeGen.current;
      const results = await Promise.all(nodesData.map(async (n: any) => {
        if (!n.status) return [n.id, { status: 'inactive', session_diagnostics: {}, node_info: {}, latency_ms: 0, reachable: false }];
        try {
          const r = await apiClient.get(`/nodes/${n.id}/status`, { timeout: 4000, silent: true });
          return [n.id, r.data?.data || {}];
        } catch { return [n.id, { status: 'unreachable', session_diagnostics: undefined, node_info: undefined, latency_ms: 0, reachable: false }]; }
      }));
      if (request !== nodesRequestGen.current || gen !== probeGen.current) return;
      setNodeStatus(Object.fromEntries(results));
      setProbesDone(true);
    } catch (error) {
      if (request === nodesRequestGen.current) {
        setErrors((previous: any) => ({ ...previous, nodes: error }));
      }
    }
  }, []);
  const loadNodesForEvent = useMemo(() => createQueuedRefresh(loadNodesEventWork), [loadNodesEventWork]);

  const { subscribe, streamConnected } = useLive();

  useEffect(() => {
    const offReady = subscribe('ready', () => loadData(true));
    const refreshUsers = (data?: any) => loadUsersForEvent(data?.op !== 'connections');
    const offUsersChanged = subscribe('users.changed', refreshUsers);
    const offUsersCreated = subscribe('users.created', () => loadUsersForEvent());
    const offUsersDeleted = subscribe('users.deleted', () => loadUsersForEvent());
    const offNodesChanged = subscribe('nodes.changed', () => loadNodesForEvent());
    const offNodesCreated = subscribe('nodes.created', () => loadNodesForEvent());
    const offNodesDeleted = subscribe('nodes.deleted', () => loadNodesForEvent());
    return () => {
      offReady(); offUsersChanged(); offUsersCreated(); offUsersDeleted();
      offNodesChanged(); offNodesCreated(); offNodesDeleted();
    };
  }, [subscribe, loadData, loadUsersForEvent, loadNodesForEvent]);

  useEffect(() => {
    const onVisible = () => {
      if (document.visibilityState === 'visible') loadData(true);
    };
    document.addEventListener('visibilitychange', onVisible);
    return () => document.removeEventListener('visibilitychange', onVisible);
  }, [loadData]);

  const firstRun = useRef(true);
  useEffect(() => {
    if (firstRun.current) {
      firstRun.current = false;
      loadData(false);
    }
    if (streamConnected) return undefined;
    let id: number | null = null;
    const start = (immediate: boolean = false) => {
      if (id) clearInterval(id);
      if (immediate) loadData(true);
      id = setInterval(() => { if (document.visibilityState === 'visible') loadData(true); }, DATA_REFRESH_SEC * 1000);
    };
    start();
    const onPrefs = () => start(true);
    window.addEventListener('ovmanager-prefs-changed', onPrefs);
    return () => { if (id) clearInterval(id); window.removeEventListener('ovmanager-prefs-changed', onPrefs); };
  }, [loadData, streamConnected]);

  const onlineNodes = (nodes || []).filter((n) => {
    if (!n.status) return false;
    const st = nodeStatus[n.id] || {};
    return st.reachable === true || (st.reachable === undefined && st.node_info !== undefined && st.session_diagnostics !== undefined);
  }).length;
  const activeNodeCount = (nodes || []).filter((n) => n.status).length;
  const offlineNodes = probesDone ? Math.max(0, activeNodeCount - onlineNodes) : 0;
  const onlineTotal = (users || []).filter((u) => Number(u.active_connections || 0) > 0).length;
  const activeTotal = (users || []).filter((u) => u.is_active && daysUntil(u.expiry_date) >= 0).length;
  const totalUsers = (users || []).length;
  const probesReady = probesDone || (nodes?.length || 0) === 0;
  const probesPending = !probesReady;
  const notifications = deriveNotifications({
    users, nodes, nodeStatus, serverNotifs, probesReady, t,
    tlsErrors: stats?.tls_handshake_errors,
    tlsLimits: {
      source: Number(stats?.tls_alert_min_source ?? 20),
      total: Number(stats?.tls_alert_min_total ?? 50),
    },
  });

  const trafficToday = useMemo(() => sumPositiveDeltas(trafficSeries.bytes), [trafficSeries.bytes]);
  const cpuPercent = Number(stats?.cpu ?? 0);
  const memPercent = Number(stats?.memory_percent ?? 0);
  const diskPercent = Number(stats?.disk_percent ?? 0);

  const allFailed = !loading
    && Boolean(errors.users && errors.stats && errors.nodes && errors.metrics);

  const heroLoading = loading && !users && !stats && !nodes;

  return (
    <div className="ds-page">
      <PageHeader
        title={t('operationalOverview', 'Operations')}
        icon={<FiActivity />}
        actions={(
          <>
            <Button variant="primary" size="sm" icon={<FiPlus size={12} aria-hidden="true" />} onClick={() => navigate('/users?add=1')}>
              {t('addUser', 'Add user')}
            </Button>
            <Button variant="secondary" size="sm" icon={<FiPlus size={12} aria-hidden="true" />} onClick={() => navigate('/nodes?add=1')}>
              {t('addNode', 'Add node')}
            </Button>
          </>
        )}
      />

      {heroLoading ? (
        <div role="status" aria-live="polite" aria-label={t('loading', 'Loading…')}>
          <div className="ds-stats-grid">
            {Array.from({ length: 8 }, (_, i) => (
              <div className="ds-kpi ds-kpi--loading" key={i} aria-hidden="true" />
            ))}
          </div>
        </div>
      ) : (
        <div className="ds-stats-grid">
          <KpiCard
            icon={FiUsers}
            label={t('users', 'Users')}
            value={errors.users ? '—' : String(totalUsers)}
            animate={errors.users ? undefined : totalUsers}
            ringPct={errors.users ? null : (totalUsers ? (activeTotal / totalUsers) * 100 : 0)}
            chip={errors.users ? null : t('kpiActive', '{{count}} active', { count: activeTotal })}
            to="/users"
          />
          <KpiCard
            icon={FiWifi}
            label={t('onlineUsers', 'Online Users')}
            value={String(onlineTotal)}
            animate={onlineTotal}
            ringPct={activeTotal ? (onlineTotal / activeTotal) * 100 : 0}
            tone={onlineTotal ? 'ok' : null}
            to="/users?view=online"
          />
          <KpiCard
            icon={FiBarChart2}
            label={t('trafficToday', 'Traffic 24h')}
            value={trafficToday === null ? '—' : formatBytes(trafficToday)}
            sub={t('trafficTodaySub', 'Growth in the last 24 hours')}
          />
          <KpiCard
            icon={FiServer}
            label={t('onlineNodes', 'Nodes online')}
            value={probesPending ? '—' : `${onlineNodes}/${nodes?.length || 0}`}
            ringPct={probesPending ? null : (nodes?.length ? (onlineNodes / nodes.length) * 100 : 0)}
            tone={nodes?.length ? (offlineNodes ? 'warn' : 'ok') : null}
            to="/nodes"
          />
          <KpiCard
            icon={FiCpu}
            label={t('panelCPU', 'CPU')}
            value={errors.stats ? '—' : `${cpuPercent.toFixed(0)}%`}
            ringPct={errors.stats ? null : cpuPercent}
            tone={cpuPercent >= 95 ? 'danger' : cpuPercent >= 80 ? 'warn' : null}
          />
          <KpiCard
            icon={FiDatabase}
            label={t('panelMemory', 'Memory')}
            value={errors.stats || !stats ? '—' : `${memPercent.toFixed(0)}%`}
            ringPct={errors.stats || !stats ? null : memPercent}
            sub={errors.stats || !stats ? undefined : t('kpiUsedOf', '{{used}} of {{total}}', {
              used: formatBytes(stats.memory_used),
              total: formatBytes(stats.memory_total),
            })}
            tone={memPercent > 85 ? 'danger' : memPercent > 70 ? 'warn' : null}
          />
          <KpiCard
            icon={FiHardDrive}
            label={t('disk', 'Disk')}
            value={errors.stats || !stats ? '—' : `${diskPercent.toFixed(0)}%`}
            ringPct={errors.stats || !stats ? null : diskPercent}
            sub={errors.stats || !stats ? undefined : t('kpiUsedOf', '{{used}} of {{total}}', {
              used: formatBytes(stats.disk_used),
              total: formatBytes(stats.disk_total),
            })}
            tone={diskPercent > 85 ? 'danger' : null}
          />
          <KpiCard
            icon={FiClock}
            label={t('uptimeLabel', 'Uptime')}
            value={errors.stats || !stats ? '—' : formatUptimeKpi(stats.uptime)}
            sub={errors.stats || !stats ? undefined : t('uptimeSub', 'Since last panel start')}
          />
        </div>
      )}

      {!loading && !allFailed && (errors.stats || errors.users || errors.nodes || errors.notifs) && (
        <div className="ds-inline-error" role="alert">
          <FiAlertTriangle aria-hidden="true" />
          <div>
            <strong>{t('dashboardPartialError', 'Some dashboard data could not be loaded')}</strong>
            <span>{t('dashboardPartialErrorHint', 'Values showing — may be stale. Other sections are unaffected.')}</span>
          </div>
          <button type="button" className="btn btn-sm btn-secondary" onClick={() => loadData()}>
            <FiRefreshCw size={12} aria-hidden="true" /> {t('retry', 'Retry')}
          </button>
        </div>
      )}

      {!loading && <AlertStrip items={notifications} onClear={undefined} />}

      {allFailed ? (
        <div className="ds-empty-wrap" role="status">
          <ErrorState
            title={t('loadFailedTitle', 'Failed to load')}
            message={t('loadFailedMessage', 'Some services are unavailable. Try again in a moment.')}
            onRetry={() => loadData()}
            retryLabel={t('retry', 'Retry')}
          />
        </div>
      ) : (
        <>
          <Card className="ds-chart-card" padded={false}>
            <div className="ds-traffic-card-grid">
              <div className="ds-traffic-chart">
                <StreamChart />
                <ul className="ds-chart-legend">
                  <li>
                    <span className="ds-chart-legend-glyph ds-chart-legend-glyph--bars" aria-hidden="true" />
                    {t('chartLegendTraffic', 'Bars — traffic per bucket')}
                  </li>
                  <li>
                    <span className="ds-chart-legend-glyph ds-chart-legend-glyph--line" aria-hidden="true" />
                    {t('chartLegendSessions', 'Line — peak sessions per bucket')}
                  </li>
                </ul>
              </div>
              <TopUsers
                items={topUsers}
                error={errors.topUsers}
                loading={loading}
                onRetry={() => loadData()}
              />
            </div>
          </Card>
        </>
      )}
    </div>
  );
};

export default ServerStats;
