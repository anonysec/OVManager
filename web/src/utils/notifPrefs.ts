// Copyright (c) 2026 anonysec
// SPDX-License-Identifier: MIT

const KEYS: Record<string, string> = {
  nodeDown: 'ovmanager-pref-alert-node',
  authErrors: 'ovmanager-pref-alert-auth',
  quota: 'ovmanager-pref-alert-quota',
  tlsProbes: 'ovmanager-pref-alert-tls',
};

const DEFAULTS = {
  nodeDown: true,
  authErrors: true,
  quota: true,
  tlsProbes: true,
};

export const DATA_REFRESH_SEC = 30;

export const readPrefs = (): Record<string, boolean> => {
  const out: Record<string, boolean> = { ...DEFAULTS };
  try {
    for (const [key, storageKey] of Object.entries(KEYS)) {
      const raw = localStorage.getItem(storageKey);
      if (raw === null) continue;
      out[key] = raw === 'true';
    }
  } catch { /* storage unavailable — use defaults */ }
  return out;
};

export const writePref = (key: string, value: unknown): void => {
  const storageKey = KEYS[key];
  if (!storageKey) return;
  try {
    localStorage.setItem(storageKey, String(value));
    window.dispatchEvent(new Event('ovmanager-prefs-changed'));
  } catch { /* noop */ }
};

export const alertPrefKey = (id: string | number): string | null => {
  if (String(id).startsWith('node-')) return 'nodeDown';
  if (id === 'auth' || id === 'panel-auth') return 'authErrors';
  if (String(id).startsWith('quota-')) return 'quota';
  if (String(id).startsWith('tls-')) return 'tlsProbes';
  return null;
};

const DISMISSED_KEY = 'ovmanager-alerts-dismissed';
export const ALERTS_DISMISSED_EVENT = 'ovmanager-alerts-dismissed';

export const readDismissedAlerts = (): Set<string> => {
  try {
    const raw = JSON.parse(sessionStorage.getItem(DISMISSED_KEY) || '[]');
    return new Set(Array.isArray(raw) ? raw.filter((v) => typeof v === 'string') : []);
  } catch {
    return new Set();
  }
};

const writeDismissed = (ids: Set<string>) => {
  try { sessionStorage.setItem(DISMISSED_KEY, JSON.stringify([...ids])); } catch { /* blocked */ }
  try { window.dispatchEvent(new Event(ALERTS_DISMISSED_EVENT)); } catch { /* no window */ }
};

export const clearDismissedAlerts = (): Set<string> => {
  const empty = new Set<string>();
  writeDismissed(empty);
  return empty;
};

export const dismissAlerts = (ids: string[]): Set<string> => {
  const next = readDismissedAlerts();
  for (const id of ids) next.add(id);
  writeDismissed(next);
  return next;
};

export type ServerNotif = { id: string; level: string; link: string; title: string };

type DeriveInput = {
  users: any[] | null;
  nodes: any[] | null;
  nodeStatus: Record<string, any>;
  serverNotifs: any[] | null;
  probesReady: boolean;
  t: any;
  tlsErrors?: any;
  tlsLimits?: { source?: number; total?: number };
};

export const deriveNotifications = ({ users, nodes, nodeStatus, serverNotifs, probesReady, t, tlsErrors, tlsLimits }: DeriveInput) => {
  const out: ServerNotif[] = [];
  if (probesReady) {
    (nodes || []).forEach((n: any) => {
      if (!n.status) return;
      const st = nodeStatus?.[n.id] || {};
      const reachable = st.reachable !== undefined
        ? st.reachable
        : st.session_diagnostics !== undefined && st.node_info !== undefined;
      if (!reachable) {
        out.push({ id: `node-${n.id}`, level: 'danger', link: '/nodes', title: t('notifNodeUnreachable', 'Node {{name}} unreachable', { name: n.name }) });
      }
      const vc: any = st?.version_compat || {};
      if (vc.contract_verdict && vc.contract_verdict !== 'compatible' && vc.contract_notice) {
        out.push({
          id: `contract-${n.id}`, level: vc.contract_supported === false ? 'danger' : 'warning',
          link: '/nodes', title: vc.contract_notice,
        });
      }
    });
  }
  const topTLSSource = tlsErrors?.sources?.[0];
  const tlsTotal = Number(tlsErrors?.total || 0);
  if (topTLSSource && (Number(topTLSSource.count) >= Number(tlsLimits?.source ?? 20) || tlsTotal >= Number(tlsLimits?.total ?? 50))) {
    out.push({
      id: `tls-${topTLSSource.ip}`,
      level: 'warning',
      link: `/settings?tab=logs&logpreset=errors&logq=${encodeURIComponent(topTLSSource.ip)}`,
      title: t('notifTlsBurst', '{{count}} TLS handshake failures from {{ip}}', { count: topTLSSource.count, ip: topTLSSource.ip }),
    });
  }
  (serverNotifs || []).forEach((s: any) => {
    if (!s?.target && !s?.title) return;
    const key = `srv-${s.type || 'info'}-${s.target || s.title}`;
    if (out.some((n) => n.id === key)) return;
    out.push({ id: key, level: s.level || 'warning', link: s.type === 'threshold_expiry' ? '/users' : '/nodes', title: s.title });
  });
  const overQuota: any[] = [];
  const nearQuota: any[] = [];
  (users || []).forEach((u: any) => {
    const quota = Number(u.total || 0);
    if (quota <= 0) return;
    const pct = Number(u.used || 0) / quota;
    if (pct >= 1) overQuota.push(u);
    else if (pct >= 0.8) nearQuota.push(u);
  });
  if (overQuota.length > 3) {
    out.push({ id: 'quota-over', level: 'danger', link: '/users?view=quota', title: t('notifUsersOverQuota', '{{count}} users out of data', { count: overQuota.length }) });
  } else {
    overQuota.forEach((u) => out.push({ id: `quota-${u.uuid}`, level: 'danger', link: `/users?user=${u.uuid}`, title: t('notifUserOverQuota', 'User {{name}} over quota', { name: u.name }) }));
  }
  if (nearQuota.length > 3) {
    out.push({ id: 'quota-near', level: 'warning', link: '/users?view=active', title: t('notifUsersNearQuota', '{{count}} users near quota', { count: nearQuota.length }) });
  } else {
    nearQuota.forEach((u) => out.push({
      id: `quota-${u.uuid}`, level: 'warning', link: `/users?user=${u.uuid}`,
      title: t('notifUserNearQuota', 'User {{name}} at {{pct}}% of quota', { name: u.name, pct: Math.round((Number(u.used || 0) / Number(u.total || 1)) * 100) }),
    }));
  }
  const prefs = readPrefs();
  return out.filter((n) => {
    const pref = alertPrefKey(n.id);
    return !pref || prefs[pref] !== false;
  });
};
