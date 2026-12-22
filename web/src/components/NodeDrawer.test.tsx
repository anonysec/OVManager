// Copyright (c) 2026 anonysec
// SPDX-License-Identifier: MIT

import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import '../i18n';

vi.mock('../services/api', () => ({
  default: { get: vi.fn(), put: vi.fn(), post: vi.fn(), delete: vi.fn() },
  apiBase: '/api', urlPath: '',
  AUTH_EXPIRED_EVENT: 'auth:expired', API_ERROR_EVENT: 'api:error',
}));

import apiClient from '../services/api';
import NodeDrawer from './NodeDrawer';

describe('NodeDrawer limit policy', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    (apiClient.get as any).mockResolvedValue({ data: { success: true, data: {} } });
    (apiClient.put as any).mockResolvedValue({ data: { success: true, msg: 'Saved' } });
  });

  it('loads and saves the per-node limit policy', async () => {
    render(
      <NodeDrawer
        node={{ id: 1, name: 'n', settings: { LimitPolicy: 'strict' } }}
        initialTab="settings"
        onClose={() => {}}
      />,
    );

    const select = await screen.findByLabelText('At the device limit');
    expect((select as HTMLSelectElement).value).toBe('strict');

    fireEvent.change(select, { target: { value: 'takeover' } });
    fireEvent.click(screen.getByRole('button', { name: /save tuning/i }));

    await waitFor(() => expect(apiClient.put).toHaveBeenCalled());
    const payload = (apiClient.put as any).mock.calls[0][1];
    expect(payload.settings.LimitPolicy).toBe('takeover');
  });
});

describe('NodeDrawer restart safety', () => {
  const nodeRow = { id: 1, name: 'de', address: '203.0.113.5', port: 2083, protocol: 'udp', ovpn_port: 8443, tunnel_address: 'auto' };

  const mockStatus = (version: string, live: number) => {
    (apiClient.get as any).mockResolvedValue({
      data: {
        success: true,
        data: {
          node_info: { version },
          session_diagnostics: { live_count: live, live_sessions: [] },
          reachable: true,
        },
      },
    });
  };

  beforeEach(() => {
    vi.clearAllMocks();
    (apiClient.put as any).mockResolvedValue({ data: { success: true, msg: 'Saved' } });
  });

  it('confirms with the live count before a restart-causing edit', async () => {
    mockStatus('2.0.29', 3);
    (apiClient.post as any).mockResolvedValue({
      data: { success: true, msg: 'Configuration preview', data: { preview_supported: true, changed: true, restart_required: true, hot_reload: false, live_sessions: 3 } },
    });
    render(<NodeDrawer node={nodeRow} initialTab="settings" onClose={() => {}} />);

    const proto = await screen.findByLabelText('Protocol');
    fireEvent.change(proto, { target: { value: 'both' } });
    fireEvent.click(screen.getByRole('button', { name: /save changes/i }));

    expect(await screen.findByText(/3 live session\(s\) will drop/)).toBeTruthy();
    expect(apiClient.put).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole('button', { name: /restart and continue/i }));
    await waitFor(() => expect(apiClient.put).toHaveBeenCalled());
    const payload = (apiClient.put as any).mock.calls[0][1];
    expect(payload.protocol).toBe('both');
  });

  it('applies without a modal when preview says no restart', async () => {
    mockStatus('2.0.29', 3);
    (apiClient.post as any).mockResolvedValue({
      data: { success: true, msg: 'Configuration preview', data: { preview_supported: true, changed: false, restart_required: false, hot_reload: false, live_sessions: 3 } },
    });
    render(<NodeDrawer node={nodeRow} initialTab="settings" onClose={() => {}} />);

    fireEvent.click(await screen.findByRole('button', { name: /save changes/i }));
    await waitFor(() => expect(apiClient.put).toHaveBeenCalled());
    expect(screen.queryByText(/will drop and reconnect/)).toBeNull();
  });

  it('shows the hot-reload note after a tuning save', async () => {
    mockStatus('2.0.29', 3);
    (apiClient.put as any).mockResolvedValue({
      data: { success: true, msg: 'OpenVPN settings applied.', data: { changed: true, restart_required: false, hot_reload: true, live_sessions: 3 } },
    });
    render(<NodeDrawer node={nodeRow} initialTab="settings" onClose={() => {}} />);

    fireEvent.click(await screen.findByRole('button', { name: /save tuning/i }));
    expect(await screen.findByText(/Hot-reloaded — no disconnect/)).toBeTruthy();
  });

  it('confirms before the Restart VPN action when sessions are live', async () => {
    mockStatus('2.0.29', 2);
    (apiClient.post as any).mockResolvedValue({ data: { success: true, msg: 'OpenVPN restart command completed', data: { openvpn_running: true } } });
    render(<NodeDrawer node={nodeRow} initialTab="actions" onClose={() => {}} />);

    fireEvent.click(await screen.findByRole('button', { name: /restart vpn/i }));
    expect(await screen.findByText(/2 live session\(s\) will drop/)).toBeTruthy();
    expect(apiClient.post).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole('button', { name: /restart and continue/i }));
    await waitFor(() => expect(apiClient.post).toHaveBeenCalledWith('/nodes/1/restart'));
  });

  it('falls back to a local prediction on pre-preview nodes without calling preview', async () => {
    mockStatus('2.0.28', 4);
    (apiClient.post as any).mockResolvedValue({ data: { success: true, msg: 'ok', data: {} } });
    render(<NodeDrawer node={nodeRow} initialTab="settings" onClose={() => {}} />);

    const proto = await screen.findByLabelText('Protocol');
    fireEvent.change(proto, { target: { value: 'tcp' } });
    fireEvent.click(screen.getByRole('button', { name: /save changes/i }));

    expect(await screen.findByText(/4 live session\(s\) will drop/)).toBeTruthy();
    const previewCalls = (apiClient.post as any).mock.calls.filter((c: any[]) => String(c[0]).includes('config-preview'));
    expect(previewCalls).toHaveLength(0);
    expect(apiClient.put).not.toHaveBeenCalled();
  });
});
