// Copyright (c) 2026 anonysec
// SPDX-License-Identifier: MIT

/** ServerStats dashboard: per-source errors must not blank the whole page. */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { act, render, screen, waitFor, fireEvent } from '@testing-library/react';
import { MemoryRouter, useLocation } from 'react-router-dom';
import '../i18n';

vi.mock('../services/api', () => ({
  default: { get: vi.fn() },
  apiBase: '/api', urlPath: '',
  AUTH_EXPIRED_EVENT: 'auth:expired', API_ERROR_EVENT: 'api:error',
}));

const liveMock = vi.hoisted(() => {
  const listeners = new Map<string, Set<(data?: any) => void>>();
  return {
    listeners,
    subscribe: (event: string, callback: (data?: any) => void) => {
      if (!listeners.has(event)) listeners.set(event, new Set());
      listeners.get(event)!.add(callback);
      return () => listeners.get(event)?.delete(callback);
    },
    emit: (event: string, data?: any) => listeners.get(event)?.forEach((callback) => callback(data)),
  };
});

vi.mock('../context/LiveContext', () => ({
  useLive: () => ({ subscribe: liveMock.subscribe, unsubscribe: () => {}, streamConnected: false, refreshTick: 0 }),
}));

let mockRole = 'owner';
vi.mock('../context/AuthContext', () => ({
  useAuth: () => ({ userRole: mockRole }),
}));

vi.mock('../utils/notifPrefs', async (importOriginal) => {
  const mod: any = await importOriginal();
  return { ...mod, readPrefs: () => ({ refreshSec: 3600 }) };
});

import apiClient from '../services/api';
import ServerStats from './ServerStats';

const ok = (data: any) => Promise.resolve({ data: { success: true, data } });
const INFO = { cpu: 12, memory_percent: 40, disk_percent: 20 };
const isNodeList = (url: string) => url === '/nodes/';
const isProbe = (url: string) => url.includes('/nodes/') && url !== '/nodes/';

const baseMock = (impl: (url: string) => unknown) => {
  (apiClient.get as any).mockImplementation((url: any) => {
    const hit = impl(url);
    if (hit !== undefined) return hit;
    if (url.includes('server/info')) return ok(INFO);
    if (url.includes('users')) return ok({ users: [] });
    if (isNodeList(url)) return ok({ nodes: [] });
    if (url.includes('metrics')) return ok({ traffic: [] });
    if (url.includes('notifications')) return ok([]);
    if (url.includes('activity')) return ok([]);
    return ok({});
  });
};

const renderStats = () => render(<MemoryRouter><ServerStats /></MemoryRouter>);

const renderWithPath = () => {
  let lastPath = '/';
  const Probe = () => {
    const loc = useLocation();
    lastPath = loc.pathname + loc.search + loc.hash;
    return null;
  };
  const utils = render(<MemoryRouter initialEntries={['/']}><Probe /><ServerStats /></MemoryRouter>);
  return { ...utils, getPath: () => lastPath };
};

describe('ServerStats resilience', () => {
  beforeEach(() => { vi.clearAllMocks(); liveMock.listeners.clear(); mockRole = 'owner'; });

  it('refreshes on domain invalidations but not an unrelated global tick', async () => {
    baseMock(() => undefined);
    renderStats();
    await screen.findByText('12%');
    const initialCalls = (apiClient.get as any).mock.calls.length;
    expect([...liveMock.listeners.keys()]).toEqual(expect.arrayContaining(['ready', 'users.changed', 'nodes.changed']));
    expect(liveMock.listeners.has('tick')).toBe(false);

    await act(async () => { liveMock.emit('tick'); });
    expect((apiClient.get as any).mock.calls).toHaveLength(initialCalls);

    await act(async () => { liveMock.emit('users.changed'); });
    await waitFor(() => expect((apiClient.get as any).mock.calls.length).toBeGreaterThan(initialCalls));
  });

  it('refreshes only the affected dashboard slice for live user and node events', async () => {
    baseMock((url) => {
      if (isNodeList(url)) {
        return ok({ nodes: [{ id: 7, name: 'edge-7', status: true, address: '10.0.0.7', port: 2083 }] });
      }
      return undefined;
    });
    renderStats();
    await waitFor(() => expect((apiClient.get as any).mock.calls.some(([url]: [string]) => url === '/nodes/7/status')).toBe(true));
    await act(async () => { await Promise.resolve(); });

    let calls = (apiClient.get as any).mock.calls as Array<[string]>;
    const beforeUsers = calls.length;
    await act(async () => { liveMock.emit('users.changed', { op: 'connections' }); });
    await waitFor(() => expect((apiClient.get as any).mock.calls.length).toBe(beforeUsers + 2));
    calls = (apiClient.get as any).mock.calls as Array<[string]>;
    expect(calls.slice(beforeUsers).map(([url]) => url).sort()).toEqual([
      '/metrics/history?hours=24', '/users/',
    ]);

    const beforeUsageReset = calls.length;
    await act(async () => { liveMock.emit('users.changed', { op: 'reset-usage' }); });
    await waitFor(() => expect((apiClient.get as any).mock.calls.length).toBe(beforeUsageReset + 5));
    calls = (apiClient.get as any).mock.calls as Array<[string]>;
    expect(calls.slice(beforeUsageReset).map(([url]) => url).sort()).toEqual([
      '/activity/?limit=8', '/metrics/history?hours=24', '/notifications/', '/users/', '/users/traffic/top',
    ]);

    const beforeNodes = calls.length;
    await act(async () => { liveMock.emit('nodes.changed'); });
    await waitFor(() => expect((apiClient.get as any).mock.calls.length).toBe(beforeNodes + 2));
    calls = (apiClient.get as any).mock.calls as Array<[string]>;
    expect(calls.slice(beforeNodes).map(([url]) => url).sort()).toEqual(['/nodes/', '/nodes/7/status']);

    const beforeBurst = calls.length;
    await act(async () => {
      liveMock.emit('users.changed', { op: 'connections' });
      liveMock.emit('nodes.changed');
    });
    await waitFor(() => expect((apiClient.get as any).mock.calls.length).toBe(beforeBurst + 4));
    calls = (apiClient.get as any).mock.calls as Array<[string]>;
    expect(calls.slice(beforeBurst).map(([url]) => url).sort()).toEqual([
      '/metrics/history?hours=24', '/nodes/', '/nodes/7/status', '/users/',
    ]);
  });

  it('renders the dashboard when only /activity fails', async () => {
    baseMock((url) => {
      if (url.includes('activity')) return Promise.reject(new Error('500'));
      return undefined;
    });
    renderStats();
    await waitFor(() => {
      expect(screen.queryByText('Dashboard data unavailable')).toBeNull();
    });
    await waitFor(() => expect(screen.getByText('12%')).toBeTruthy());
    await waitFor(() => expect(screen.getByText('Could not load this panel')).toBeTruthy());
  });

  it('does not crash on malformed /server/info', async () => {
    baseMock((url) => {
      if (url.includes('server/info')) return ok({ cpu: 'bogus' });
      return undefined;
    });
    renderStats();
    await waitFor(() => expect(screen.getAllByText('0%').length).toBeGreaterThan(0));
  });

  it('shows the empty chart state when metrics are truly empty', async () => {
    baseMock(() => undefined);
    renderStats();
    await waitFor(() => expect(screen.getByText(/No traffic yet/)).toBeTruthy());
  });

  it('merges server notifications into the alert strip', async () => {
    baseMock((url) => {
      if (url.includes('notifications')) {
        return ok([{ level: 'danger', type: 'node_offline', title: 'Node db-1 is offline', target: 'db-1' }]);
      }
      return undefined;
    });
    renderStats();
    await waitFor(() => expect(screen.getAllByText('Node db-1 is offline').length).toBeGreaterThan(0));
  });

  it('does not flag nodes unreachable before probes resolve', async () => {
    let resolveProbes!: (value?: unknown) => void;
    const probeGate = new Promise((res) => { resolveProbes = res; });
    baseMock((url) => {
      if (isProbe(url)) return probeGate.then(() => ok({}));
      if (isNodeList(url)) {
        return ok({ nodes: [{ id: 7, name: 'edge-1', status: true, address: '10.0.0.7', port: 2083 }] });
      }
      return undefined;
    });
    renderStats();
    await waitFor(() => expect(screen.getAllByText('edge-1').length).toBeGreaterThan(0));
    expect(screen.queryByText('Node edge-1 unreachable')).toBeNull();
    resolveProbes();
    await waitFor(() => expect(screen.getByText('Node edge-1 unreachable')).toBeTruthy());
  });

  it('lists quota/disabled users needing attention without expiry noise', async () => {
    baseMock((url) => {
      if (url.includes('users')) {
        const soon = new Date(Date.now() + 3 * 86400000).toISOString().slice(0, 10);
        return ok({
          users: [
            { name: 'soon', uuid: 'u-1', active_connections: 0, max_logins: 1, used: 1, total: 10, is_active: true, expiry_date: soon },
            { name: 'full', uuid: 'u-2', active_connections: 0, max_logins: 1, used: 9.5, total: 10, is_active: true, expiry_date: '2099-01-01' },
            { name: 'off', uuid: 'u-3', active_connections: 0, max_logins: 1, used: 1, total: 10, is_active: false, expiry_date: '2099-01-01' },
            { name: 'fine', uuid: 'u-4', active_connections: 0, max_logins: 1, used: 1, total: 10, is_active: true, expiry_date: '2099-01-01' },
          ],
        });
      }
      return undefined;
    });
    renderStats();
    await waitFor(() => expect(screen.getByText('Needs attention')).toBeTruthy());
    fireEvent.click(screen.getByText('Needs attention'));
    await waitFor(() => expect(screen.getByText('full')).toBeTruthy());
    expect(screen.getByText('off')).toBeTruthy();
    expect(screen.queryByText('soon')).toBeNull();
    expect(screen.queryByText('fine')).toBeNull();
  });

  it('shows recent activity with relative time and audit link', async () => {
    baseMock((url) => {
      if (url.includes('activity')) {
        return ok([{ id: 1, ts: Math.floor(Date.now() / 1000), actor: 'admin', action: 'User.Create', target: 'amy', detail: '' }]);
      }
      return undefined;
    });
    renderStats();
    await waitFor(() => expect(screen.getByText('amy')).toBeTruthy());
    expect(screen.getByTitle('User.Create')).toBeTruthy();
  });

  it('hero cards navigate to filtered views', async () => {
    baseMock((url) => {
      if (isNodeList(url)) {
        return ok({ nodes: [{ id: 1, name: 'n1', status: true, address: '10.0.0.1', port: 2083 }] });
      }
      if (isProbe(url)) return ok({ reachable: true, node_info: {}, session_diagnostics: { live_count: 2 } });
      return undefined;
    });
    const { getPath, container } = renderWithPath();
    await waitFor(() => expect(container.querySelectorAll('.ds-kpi').length).toBeGreaterThanOrEqual(4));
    const buttons = container.querySelectorAll('button.ds-kpi');
    expect(buttons.length).toBeGreaterThanOrEqual(3);
    const onlineBtn = Array.from(buttons).find((b) => b.getAttribute('aria-label')?.includes('Online'));
    fireEvent.click(onlineBtn as Element);
    expect(getPath()).toBe('/users?view=online');
    const nodesBtn = Array.from(buttons).find((b) => b.getAttribute('aria-label')?.includes('Nodes'));
    fireEvent.click(nodesBtn as Element);
    expect(getPath()).toBe('/nodes');
  });

  it('alert items navigate to their targets', async () => {
    baseMock((url) => {
      if (isNodeList(url)) {
        return ok({ nodes: [{ id: 9, name: 'down-1', status: true, address: '10.0.0.9', port: 2083 }] });
      }
      if (isProbe(url)) return Promise.reject(new Error('unreachable'));
      return undefined;
    });
    const { getPath } = renderWithPath();
    await waitFor(() => expect(screen.getByText('Node down-1 unreachable')).toBeTruthy());
    fireEvent.click(screen.getByText('Node down-1 unreachable'));
    expect(getPath()).toBe('/nodes');
  });

  it('chart metric toggle changes the displayed series', async () => {
    baseMock((url) => {
      if (url.includes('metrics')) {
        return ok({ traffic: [{ ts: 1, total_used: 100, active_connections: 2 }, { ts: 2, total_used: 300, active_connections: 5 }] });
      }
      return undefined;
    });
    renderStats();
    // Head's first stat carries the headline value (the data-table fallback is gone).
    // Traffic plots per-bucket transfers (counter deltas), not the cumulative
    // counter: 300 - 100 = 200 B moved across the two samples.
    const now = () => document.querySelector('.ds-chart-stat b')?.firstChild?.textContent;
    await waitFor(() => expect(now()).toBe('200 B'));
    fireEvent.click(screen.getByRole('button', { name: 'Sessions' }));
    await waitFor(() => expect(now()).toBe('5'));
  });

  it('shows the chart error with retry instead of empty state', async () => {
    baseMock((url) => {
      if (url.includes('metrics')) return Promise.reject(new Error('down'));
      return undefined;
    });
    renderStats();
    await waitFor(() => expect(screen.getAllByText('Could not load this panel').length).toBeGreaterThan(0));
  });

  it('renders resource stat cards with danger tone for high CPU', async () => {
    baseMock((url) => {
      if (url.includes('server/info')) return ok({ cpu: 97, memory_percent: 40, disk_percent: 20 });
      return undefined;
    });
    const { container } = renderStats();
    await waitFor(() => expect(container.querySelector('.ds-kpi--danger')).toBeTruthy());
  });

  it('requests a node status without a trailing slash', async () => {
    // Go's ServeMux matches "GET /nodes/{first}/{second}" only on a non-empty
    // second segment. A trailing slash falls through to the "GET /nodes/"
    // subtree pattern, which returns the node LIST, not a status object.
    baseMock((url) => {
      if (isNodeList(url)) {
        return ok({ nodes: [{ id: 7, name: 'edge-1', status: true, address: '10.0.0.7', port: 2083 }] });
      }
      return undefined;
    });
    renderStats();
    await waitFor(() => expect(screen.getAllByText('edge-1').length).toBeGreaterThan(0));
    const calls = (apiClient.get as any).mock.calls.map((c: any) => c[0]);
    expect(calls).toContain('/nodes/7/status');
    expect(calls.some((u: string) => /\/nodes\/\d+\/status\/$/.test(u))).toBe(false);
  });
});

describe('ServerStats admin scoping', () => {
  beforeEach(() => { vi.clearAllMocks(); liveMock.listeners.clear(); mockRole = 'admin'; });

  it('hides owner-only widgets and never calls owner-only endpoints', async () => {
    baseMock(() => undefined);
    renderStats();
    await waitFor(() => {
      expect(screen.queryByText('Operations')).toBeTruthy();
    });
    const calls = (apiClient.get as any).mock.calls.map((c: any) => c[0]);
    expect(calls).not.toContain('/server/info');
    expect(calls).not.toContain('/nodes/');
    expect(calls.some((u: any) => u.includes('metrics'))).toBe(false);
    expect(calls.some((u: any) => u.includes('security'))).toBe(false);
    expect(screen.queryByText('Online Nodes')).toBeNull();
    expect(screen.queryByText('Add node')).toBeNull();
    expect(screen.queryByText('Online Users')).toBeTruthy();
  });

  it('derives active sessions from the scoped user list', async () => {
    baseMock((url) => {
      if (url === '/users/') return ok({ users: [{ name: 'a', uuid: 'u1', active_connections: 3, max_logins: 5, total: 0, used: 0, is_active: true }] });
      return undefined;
    });
    renderStats();
    await waitFor(() => {
      expect(screen.getByText('Active Connections')).toBeTruthy();
    });
    expect(screen.getByText('3')).toBeTruthy();
  });
});
