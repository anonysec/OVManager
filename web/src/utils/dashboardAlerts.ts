// Copyright (c) 2026 anonysec
// SPDX-License-Identifier: MIT

import { readPrefs, alertPrefKey } from './notifPrefs';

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
      // Contract negotiation lives in the node status payload (wire
      // contract v3). A mismatch is an actionable notice, never silence.
      const vc: any = st?.version_compat || {};
      if (vc.contract_verdict && vc.contract_verdict !== 'compatible' && vc.contract_notice) {
        out.push({
          id: `contract-${n.id}`, level: vc.contract_supported === false ? 'danger' : 'warning',
          link: '/nodes', title: vc.contract_notice,
        });
      }
    });
  }
  // A probe burst from one source is actionable; continuous background
  // scanning is not, so only a real spike over the backend window qualifies.
  const topTLSSource = tlsErrors?.sources?.[0];
  const tlsTotal = Number(tlsErrors?.total || 0);
  const minSource = Number(tlsLimits?.source ?? 20);
  const minTotal = Number(tlsLimits?.total ?? 50);
  if (topTLSSource && (Number(topTLSSource.count) >= minSource || tlsTotal >= minTotal)) {
    out.push({
      id: `tls-${topTLSSource.ip}`,
      level: 'warning',
      link: `/logs?preset=errors&q=${encodeURIComponent(topTLSSource.ip)}`,
      title: t('notifTlsBurst', '{{count}} TLS handshake failures from {{ip}}', {
        count: topTLSSource.count,
        ip: topTLSSource.ip,
      }),
    });
  }
  (serverNotifs || []).forEach((s: any) => {
    if (!s?.target && !s?.title) return;
    const key = `srv-${s.type || 'info'}-${s.target || s.title}`;
    if (out.some((n) => n.id === key)) return;
    // Threshold rows about users belong on the users page, not the nodes one.
    const link = s.type === 'threshold_expiry' ? '/users' : '/nodes';
    out.push({ id: key, level: s.level || 'warning', link, title: s.title });
  });
  // A fleet with many tight quotas must not turn the rail into a wall: keep
  // exact rows for a few, then one summary row that opens the matching filter.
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
