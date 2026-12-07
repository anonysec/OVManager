// Copyright (c) 2026 anonysec
// SPDX-License-Identifier: MIT

import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import '../i18n';

vi.mock('../services/api', () => ({
  default: { get: vi.fn(), put: vi.fn(), post: vi.fn(), delete: vi.fn() },
  apiBase: '/api', urlPath: '',
  AUTH_EXPIRED_EVENT: 'auth:expired', API_ERROR_EVENT: 'api:error',
}));

vi.mock('../context/AuthContext', () => ({
  useAuth: () => ({ userRole: 'owner' }),
}));

vi.mock('../context/LiveContext', () => ({
  useLive: () => ({ refreshTick: 0 }),
}));

import apiClient from '../services/api';
import { ToastProvider } from '../context/ToastContext';
import Logs from './Logs';

const tail = [
  '2026/12/02 20:00:00 traffic: polled 1 node(s), failed 0, users updated 7, seeded 0, billed 1 bytes',
  '2026/12/02 20:00:02 http: TLS handshake error from 91.133.136.85:2173: read: connection reset by peer',
  '2026/12/02 20:00:03 http: TLS handshake error from 91.133.136.85:2174: read: connection reset by peer',
  '2026/12/02 20:00:05 traffic: polled 1 node(s), failed 1, users updated 7, seeded 0, billed 1 bytes',
].join('\n');

const renderLogs = (entry = '/') => render(
  <MemoryRouter initialEntries={[entry]}>
    <ToastProvider>
      <Logs />
    </ToastProvider>
  </MemoryRouter>,
);

beforeEach(() => {
  vi.clearAllMocks();
  localStorage.clear();
  if (!HTMLElement.prototype.scrollIntoView) {
    HTMLElement.prototype.scrollIntoView = vi.fn();
  }
  (apiClient.get as any).mockImplementation((url: string) => {
    if (url === '/logs') return Promise.resolve({ data: tail });
    if (url === '/logs/prefs') {
      return Promise.resolve({ data: { success: true, data: { muted_ips: [], alert_tls_source: 20, alert_tls_total: 50 } } });
    }
    return Promise.resolve({ data: { success: true, data: {} } });
  });
  (apiClient.put as any).mockResolvedValue({ data: { success: true } });
});

describe('Logs probe handling', () => {
  it('hides probes by default and says how many', async () => {
    renderLogs();
    await screen.findByText(/traffic: polled 1 node\(s\), failed 0/);
    expect(screen.queryByText(/TLS handshake error/)).toBeNull();
    expect(screen.getByText('Probe lines hidden: 2')).toBeTruthy();
  });

  it('offers a retry when the log request fails', async () => {
    let fail = true;
    (apiClient.get as any).mockImplementation((url: string) => {
      if (url === '/logs') {
        return fail ? Promise.reject(new Error('offline')) : Promise.resolve({ data: tail });
      }
      if (url === '/logs/prefs') {
        return Promise.resolve({ data: { success: true, data: { muted_ips: [], alert_tls_source: 20, alert_tls_total: 50 } } });
      }
      return Promise.resolve({ data: { success: true, data: {} } });
    });
    renderLogs();
    await screen.findByRole('button', { name: 'Retry' });
    fail = false;
    fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
    await screen.findByText(/traffic: polled 1 node\(s\), failed 0/);
  });

  it('labels the live-tail control by state', async () => {
    renderLogs();
    await screen.findByText(/traffic: polled 1 node\(s\), failed 0/);
    fireEvent.click(screen.getByRole('button', { name: 'Pause' }));
    expect(await screen.findByRole('button', { name: 'Follow' })).toBeTruthy();
  });

  it('reveals the grouped source on Show', async () => {
    renderLogs();
    await screen.findByText(/traffic: polled 1 node\(s\), failed 0/);
    fireEvent.click(screen.getByRole('button', { name: 'Show' }));
    await waitFor(() => expect(document.querySelector('.log-group-title')?.textContent).toContain('TLS handshake error × 2'));
  });

  it('shows the match when an alert deep-links with a source query', async () => {
    renderLogs('/?preset=errors&q=91.133');
    await waitFor(() => expect(document.querySelector('.log-group-ip')?.textContent).toBe('91.133.136.85'));
    expect(screen.queryByText(/traffic: polled 1 node\(s\), failed 0/)).toBeNull();
  });

  it('shows connection events in the Security tab', async () => {
    renderLogs('/?tab=security');
    expect(await screen.findByText('Connection Events')).toBeTruthy();
    await waitFor(() => expect(apiClient.get).toHaveBeenCalledWith('/security/summary?hours=8'));
  });

  it('saves a muted source on the server instead of this browser', async () => {
    renderLogs();
    await screen.findByText(/traffic: polled 1 node\(s\), failed 0/);
    fireEvent.click(screen.getByRole('button', { name: 'Show' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Mute' }));

    await waitFor(() => expect(apiClient.put).toHaveBeenCalledWith('/settings/bot', {
      log_muted_ips: JSON.stringify(['91.133.136.85']),
    }));
    await waitFor(() => expect(screen.queryByText(/TLS handshake error/)).toBeNull());
    expect(localStorage.getItem('ovmanager-logs-muted-ips')).toBeNull();
  });
});
