// Copyright (c) 2026 anonysec
// SPDX-License-Identifier: MIT

import { describe, it, expect, vi, beforeEach } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import '../../i18n';

vi.mock('../../services/api', () => ({
  default: { get: vi.fn(), put: vi.fn(), post: vi.fn(), delete: vi.fn() },
  apiBase: '/api', urlPath: '',
  AUTH_EXPIRED_EVENT: 'auth:expired', API_ERROR_EVENT: 'api:error',
}));

let refreshTick = 0;
vi.mock('../../context/LiveContext', () => ({
  useLive: () => ({ refreshTick, subscribe: () => () => {}, unsubscribe: () => {}, streamConnected: false }),
}));

vi.mock('../../context/AuthContext', () => ({
  useAuth: () => ({ userRole: 'owner' }),
}));

import apiClient from '../../services/api';
import { ToastProvider } from '../../context/ToastContext';
import { ThemeProvider } from '../../context/ThemeContext';
import SystemSection from './SystemSection';

const ok = (data: any) => Promise.resolve({ data: { success: true, data } });

describe('SystemSection', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    refreshTick = 0;
    (apiClient.post as any).mockResolvedValue({ data: { success: true, data: { matched: 0, sample: [] } } });
    (apiClient.get as any).mockImplementation((url: string) => {
      if (url.includes('/server/info')) return ok({ uptime: 10 });
      if (url.includes('/metrics/history')) return ok({ traffic: [{ total_used: 5, active_connections: 1 }] });
      if (url.includes('/updater/status')) return ok({});
      return ok({});
    });
  });

  it('fetches metrics history only once even across live ticks', async () => {
    const tree = (
      <MemoryRouter>
        <ThemeProvider><ToastProvider><SystemSection /></ToastProvider></ThemeProvider>
      </MemoryRouter>
    );
    const { rerender } = render(tree);
    await waitFor(() => expect(apiClient.get).toHaveBeenCalledWith('/server/info'));

    refreshTick += 1;
    rerender(tree);
    await new Promise((r) => setTimeout(r, 50));

    const metricsCalls = (apiClient.get as any).mock.calls.filter((c: any) => c[0] === '/metrics/history?hours=24');
    expect(metricsCalls).toHaveLength(1);
  });

  it('keeps delete disabled when the preview finds no users', async () => {
    render(
      <MemoryRouter>
        <ThemeProvider><ToastProvider><SystemSection /></ToastProvider></ThemeProvider>
      </MemoryRouter>,
    );
    await screen.findByRole('button', { name: 'Preview' });
    fireEvent.click(screen.getByRole('button', { name: 'Preview' }));
    expect(await screen.findByText('0 user(s) match')).toBeTruthy();
    expect((screen.getByRole('button', { name: 'Delete matched users' }) as HTMLButtonElement).disabled).toBe(true);
  });

  it('enables delete only after a non-empty preview', async () => {
    (apiClient.post as any).mockResolvedValue({ data: { success: true, data: { matched: 2, sample: ['alice'] } } });
    render(
      <MemoryRouter>
        <ThemeProvider><ToastProvider><SystemSection /></ToastProvider></ThemeProvider>
      </MemoryRouter>,
    );
    await screen.findByRole('button', { name: 'Preview' });
    fireEvent.click(screen.getByRole('button', { name: 'Preview' }));
    expect(await screen.findByText(/2 user\(s\) match/)).toBeTruthy();
    expect((screen.getByRole('button', { name: 'Delete matched users' }) as HTMLButtonElement).disabled).toBe(false);
  });

  it('shows the reset result next to the reset action', async () => {
    (apiClient.post as any).mockResolvedValue({ data: { success: true, data: { reset: 4 } } });
    render(
      <MemoryRouter>
        <ThemeProvider><ToastProvider><SystemSection /></ToastProvider></ThemeProvider>
      </MemoryRouter>,
    );
    fireEvent.click(await screen.findByRole('button', { name: 'Reset all usage' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Confirm' }));
    expect(await screen.findByText('Usage reset for 4 user(s)')).toBeTruthy();
  });
});