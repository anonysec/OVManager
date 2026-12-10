// Copyright (c) 2026 anonysec
// SPDX-License-Identifier: MIT

/**
 * UserManagement UX: debounced search, capped tag chips, styled label input.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, waitFor, fireEvent, within, act } from '@testing-library/react';
import { MemoryRouter, useLocation } from 'react-router-dom';
import '../i18n';

vi.mock('../services/api', () => ({
  default: { get: vi.fn(), put: vi.fn(), post: vi.fn(), delete: vi.fn() },
  apiBase: '/api', urlPath: '',
  AUTH_EXPIRED_EVENT: 'auth:expired', API_ERROR_EVENT: 'api:error',
}));

vi.mock('../context/LiveContext', () => ({
  useLive: () => ({ subscribe: () => () => {}, unsubscribe: () => {}, streamConnected: false, refreshTick: 0 }),
}));

vi.mock('../context/AuthContext', () => ({
  useAuth: () => ({ userRole: 'owner' }),
}));

import apiClient from '../services/api';
import { ToastProvider } from '../context/ToastContext';
import UserManagement from './UserManagement';

const ok = (data: any) => Promise.resolve({ data: { success: true, data } });

const taggedUsers = (n: number) =>
  Array.from({ length: n }, (_, i) => ({
    id: i + 1, uuid: `u-${i + 1}`, name: `user${i + 1}`,
    tag: `label-${i + 1}`, is_active: true, expiry_date: '2099-01-01',
    total: null, used: 0, owner: 'admin',
  }));

const stubStorage = () => {
  const store: Record<string, string> = {};
  vi.stubGlobal('localStorage', {
    getItem: (k: string) => store[k] ?? null,
    setItem: (k: string, v: string) => { store[k] = String(v); },
    removeItem: (k: string) => { delete store[k]; },
  });
};

const baseMock = (users: any) => {
  (apiClient.get as any).mockImplementation((url: any) => {
    if (url === '/users/') return ok({ users });
    return ok({});
  });
};

const renderPage = (users: any, entry = '/users') => {
  baseMock(users);
  let lastSearch = '';
  const Probe = () => {
    lastSearch = useLocation().search;
    return null;
  };
  const utils = render(
    <MemoryRouter initialEntries={[entry]}>
      <ToastProvider><Probe /><UserManagement /></ToastProvider>
    </MemoryRouter>,
  );
  return { ...utils, getSearch: () => lastSearch };
};

describe('UserManagement search debounce', () => {
  beforeEach(() => { vi.clearAllMocks(); stubStorage(); });
  afterEach(() => { vi.unstubAllGlobals(); vi.useRealTimers(); });

  it('waits for a pause before pushing the query to the URL', async () => {
    const { getSearch } = renderPage(taggedUsers(2));
    const input = await screen.findByLabelText(/search/i);
    vi.useFakeTimers();
    fireEvent.change(input, { target: { value: 'user' } });
    fireEvent.change(input, { target: { value: 'user1' } });
    expect(getSearch()).toBe('');
    await act(async () => { await vi.advanceTimersByTimeAsync(300); });
    expect(getSearch()).toContain('q=user1');
    vi.useRealTimers();
  });

  it('clears the query immediately from the clear button', async () => {
    const { getSearch } = renderPage(taggedUsers(2));
    const input = await screen.findByLabelText(/search/i);
    vi.useFakeTimers();
    fireEvent.change(input, { target: { value: 'user1' } });
    await act(async () => { await vi.advanceTimersByTimeAsync(300); });
    expect(getSearch()).toContain('q=user1');
    vi.useRealTimers();
    fireEvent.click(screen.getByText(/^clear$/i));
    await waitFor(() => expect(getSearch()).toBe(''), { timeout: 8000 });
  });
});

// describe('UserManagement tag chips', () => { ... }) removed: label was deprecated and removed from user management.

describe('UserManagement bulk actions', () => {
  beforeEach(() => { vi.clearAllMocks(); stubStorage(); });
  afterEach(() => { vi.unstubAllGlobals(); });

  it('counts a refused bulk change as a failure, not a success', async () => {
    // The panel answers HTTP 200 with {success:false} when it refuses to
    // activate an expired user. The bulk counter must not read that as done.
    (apiClient.put as any).mockResolvedValue({
      data: { success: false, msg: 'Cannot activate: user is expired' },
    });
    const expired = [
      { id: 1, uuid: 'u-1', name: 'exp1', is_active: false, expiry_date: '2000-01-01', total: null, used: 0, owner: 'admin' },
      { id: 2, uuid: 'u-2', name: 'exp2', is_active: false, expiry_date: '2000-01-01', total: null, used: 0, owner: 'admin' },
    ];
    renderPage(expired);

    fireEvent.click(await screen.findByRole('checkbox', { name: 'Select exp1' }));
    fireEvent.click(await screen.findByRole('checkbox', { name: 'Select exp2' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Enable' }));
    const dialog = await screen.findByRole('dialog');
    fireEvent.click(within(dialog).getByRole('button', { name: 'Enable' }));

    await waitFor(() => expect(screen.getByText('Enable: 0 done, 2 failed.')).toBeTruthy());
    expect(screen.queryByText('Enable: 2 done.')).toBeNull();
  }, 10000);
});

describe('UserManagement row detail', () => {
  beforeEach(() => { vi.clearAllMocks(); stubStorage(); });
  afterEach(() => { vi.unstubAllGlobals(); });

  it('opens the detail dialog from anywhere on the row', async () => {
    renderPage(taggedUsers(1));
    const row = await waitFor(() => {
      const el = document.querySelector('.dt-row');
      expect(el).toBeTruthy();
      return el as HTMLElement;
    });
    fireEvent.click(row);
    const dialog = await screen.findByRole('dialog');
    expect(within(dialog).getByText('User details')).toBeTruthy();
    expect(within(dialog).getByText('user1')).toBeTruthy();
  });

  it('does not open the detail dialog from the row checkbox', async () => {
    renderPage(taggedUsers(1));
    const checkbox = await screen.findByRole('checkbox', { name: 'Select user1' });
    fireEvent.click(checkbox);
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('opens the detail dialog with Enter on a focused row', async () => {
    renderPage(taggedUsers(1));
    const row = await waitFor(() => {
      const el = document.querySelector('.dt-row') as HTMLElement;
      expect(el).toBeTruthy();
      return el;
    });
    fireEvent.keyDown(row, { key: 'Enter' });
    const dialog = await screen.findByRole('dialog');
    expect(within(dialog).getByText('User details')).toBeTruthy();
    expect(within(dialog).getByText('user1')).toBeTruthy();
  });
});

describe('UserManagement deep links', () => {
  beforeEach(() => { vi.clearAllMocks(); stubStorage(); });
  afterEach(() => { vi.unstubAllGlobals(); });

  it('opens the add-user modal from ?add=1', async () => {
    const { getSearch } = renderPage(taggedUsers(1), '/users?add=1');
    const dialog = await screen.findByRole('dialog');
    expect(within(dialog).getByRole('heading', { name: 'Add user' })).toBeTruthy();
    await waitFor(() => expect(getSearch()).toBe(''));
  });

  it('filters the online view using connection state', async () => {
    const users = [
      { id: 1, uuid: 'u-1', name: 'online-live', is_active: true, expiry_date: '2099-01-01', total: null, used: 0, online: true },
      { id: 2, uuid: 'u-2', name: 'online-conn', is_active: true, expiry_date: '2099-01-01', total: null, used: 0, active_connections: 2 },
      { id: 3, uuid: 'u-3', name: 'offline-one', is_active: true, expiry_date: '2099-01-01', total: null, used: 0 },
    ];
    renderPage(users, '/users?view=online');
    expect(await screen.findByText('online-live')).toBeTruthy();
    expect(screen.getByText('online-conn')).toBeTruthy();
    expect(screen.queryByText('offline-one')).toBeNull();
    const chip = screen.getByRole('button', { name: /Online\s*2/ });
    expect(chip.getAttribute('aria-pressed')).toBe('true');
  });
});

describe('UserManagement delete', () => {
  beforeEach(() => { vi.clearAllMocks(); stubStorage(); });
  afterEach(() => { vi.unstubAllGlobals(); });

  it('deletes immediately after confirmation, with no undo timer', async () => {
    (apiClient.delete as any).mockResolvedValue({ data: { success: true } });
    const users = taggedUsers(2);
    renderPage(users);
    expect(await screen.findByText('user1')).toBeTruthy();
    // After the delete, the server no longer returns user1.
    (apiClient.get as any).mockImplementation((url: any) => {
      if (url === '/users/') return ok({ users: users.slice(1) });
      return ok({});
    });

    fireEvent.click(screen.getByRole('button', { name: 'Delete user1' }));
    const dialog = await screen.findByRole('dialog');
    fireEvent.click(within(dialog).getByRole('button', { name: 'Delete user' }));

    await waitFor(() => expect(apiClient.delete).toHaveBeenCalledWith('/users/id/1'));
    await waitFor(() => expect(screen.queryByRole('button', { name: 'Delete user1' })).toBeNull());
    expect(screen.queryByText('Undo')).toBeNull();
  });
});

describe('UserManagement stats', () => {
  beforeEach(() => { vi.clearAllMocks(); stubStorage(); });
  afterEach(() => { vi.unstubAllGlobals(); });

  it('excludes expired users from the active filter count', async () => {
    renderPage([
      { id: 1, uuid: 'u-1', name: 'alive', is_active: true, expiry_date: '2099-01-01', total: null, used: 0 },
      { id: 2, uuid: 'u-2', name: 'gone', is_active: true, expiry_date: '2000-01-01', total: null, used: 0 },
    ]);
    expect(await screen.findByRole('button', { name: /Active\s*1/ })).toBeTruthy();
  });
});
