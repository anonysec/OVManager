// Copyright (c) 2026 anonysec
// SPDX-License-Identifier: MIT

import { beforeEach, describe, expect, it } from 'vitest';
import { deriveNotifications } from '../utils/dashboardAlerts';

const t = (_key: string, fallback?: any, opts?: any) => {
  const template = typeof fallback === 'string' ? fallback : _key;
  const vars = opts || (typeof fallback === 'object' ? fallback : {});
  return template.replace(/\{\{(\w+)\}\}/g, (_m: string, name: string) => String(vars[name] ?? ''));
};

const base = {
  users: [] as any[],
  nodes: [] as any[],
  nodeStatus: {} as Record<string, any>,
  serverNotifs: [] as any[],
  probesReady: true,
  t,
};

beforeEach(() => { localStorage.clear(); });

describe('deriveNotifications TLS burst', () => {
  it('alerts on a burst from one source and links to the filtered log', () => {
    const out = deriveNotifications({
      ...base,
      tlsErrors: { total: 61, sources: [{ ip: '91.133.136.85', count: 61 }] },
    });
    const alert = out.find((n) => n.id.startsWith('tls-'));
    expect(alert).toBeTruthy();
    expect(alert?.link).toContain('/logs?preset=errors');
    expect(alert?.title).toContain('91.133.136.85');
  });

  it('uses server-provided thresholds', () => {
    const out = deriveNotifications({
      ...base,
      tlsLimits: { source: 100, total: 500 },
      tlsErrors: { total: 61, sources: [{ ip: '91.133.136.85', count: 61 }] },
    });
    expect(out.some((n) => n.id.startsWith('tls-'))).toBe(false);
  });

  it('stays quiet for background scanning', () => {
    const out = deriveNotifications({
      ...base,
      tlsErrors: { total: 5, sources: [{ ip: '203.0.113.9', count: 5 }] },
    });
    expect(out.some((n) => n.id.startsWith('tls-'))).toBe(false);
  });

  it('respects the alert preference', () => {
    localStorage.setItem('ovmanager-pref-alert-tls', 'false');
    const out = deriveNotifications({
      ...base,
      tlsErrors: { total: 61, sources: [{ ip: '91.133.136.85', count: 61 }] },
    });
    expect(out.some((n) => n.id.startsWith('tls-'))).toBe(false);
  });
});
