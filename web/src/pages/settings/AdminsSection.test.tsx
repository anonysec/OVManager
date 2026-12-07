// Copyright (c) 2026 anonysec
// SPDX-License-Identifier: MIT

import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import '../../i18n';

vi.mock('../../services/api', () => ({
  default: { get: vi.fn(), put: vi.fn(), post: vi.fn(), delete: vi.fn() },
  apiBase: '/api', urlPath: '',
  AUTH_EXPIRED_EVENT: 'auth:expired', API_ERROR_EVENT: 'api:error',
}));

vi.mock('../../context/AuthContext', () => ({
  useAuth: () => ({ username: 'admin' }),
}));

import apiClient from '../../services/api';
import { ToastProvider } from '../../context/ToastContext';
import AdminsSection from './AdminsSection';

const accounts = [
  { id: 1, username: 'admin', is_owner: true },
  { id: 2, username: 'ops', is_owner: false },
];

beforeEach(() => {
  vi.clearAllMocks();
  (apiClient.get as any).mockResolvedValue({ data: { success: true, data: accounts } });
  (apiClient.post as any).mockResolvedValue({ data: { success: true, data: {} } });
  (apiClient.delete as any).mockResolvedValue({ data: { success: true } });
});

describe('AdminsSection', () => {
  it('adds an account with the typed credentials', async () => {
    render(<ToastProvider><AdminsSection /></ToastProvider>);
    expect(await screen.findByText('ops')).toBeTruthy();
    fireEvent.change(screen.getByLabelText('Username'), { target: { value: 'reviewer' } });
    fireEvent.change(screen.getByLabelText('Password'), { target: { value: 'reviewer-password' } });
    fireEvent.click(screen.getByRole('button', { name: 'Add administrator' }));
    await waitFor(() => expect(apiClient.post).toHaveBeenCalledWith('/admins', {
      username: 'reviewer',
      password: 'reviewer-password',
    }));
  });

  it('deletes another account after confirmation', async () => {
    render(<ToastProvider><AdminsSection /></ToastProvider>);
    fireEvent.click(await screen.findByRole('button', { name: 'Delete administrator ops' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Delete' }));
    await waitFor(() => expect(apiClient.delete).toHaveBeenCalledWith('/admins/2'));
  });

  it('cannot delete the signed-in account', async () => {
    render(<ToastProvider><AdminsSection /></ToastProvider>);
    const self = await screen.findByRole('button', { name: 'Delete administrator admin' });
    expect((self as HTMLButtonElement).disabled).toBe(true);
  });
});
