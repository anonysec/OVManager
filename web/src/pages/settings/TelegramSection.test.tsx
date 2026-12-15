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

import apiClient from '../../services/api';
import { ToastProvider } from '../../context/ToastContext';
import TelegramSection from './TelegramSection';

const shared = {
  loading: false,
  error: false,
  data: { bot_enabled: false, admin_telegram_id: 123, bot_token: '••1234' },
  reload: vi.fn(),
};

beforeEach(() => {
  vi.clearAllMocks();
  (apiClient.put as any).mockResolvedValue({ data: { success: true, data: {} } });
});

describe('TelegramSection admin chat ID', () => {
  it('shows the single admin chat ID in one field', () => {
    render(<ToastProvider><TelegramSection shared={shared} /></ToastProvider>);
    expect((screen.getByLabelText('Admin Chat ID') as HTMLInputElement).value).toBe('123');
  });

  it('saves the single admin chat ID', async () => {
    render(<ToastProvider><TelegramSection shared={shared} /></ToastProvider>);
    fireEvent.change(screen.getByLabelText('Admin Chat ID'), { target: { value: '456' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(apiClient.put).toHaveBeenCalled());
    expect(apiClient.put).toHaveBeenCalledWith('/server/settings/bot', expect.objectContaining({
      admin_telegram_id: 456,
    }));
    const payload = (apiClient.put as any).mock.calls[0][1];
    expect(payload).not.toHaveProperty('telegram_admin_ids');
    expect(payload).not.toHaveProperty('owner_telegram_id');
  });

  it('rejects a non-numeric admin chat ID before calling the API', async () => {
    render(<ToastProvider><TelegramSection shared={shared} /></ToastProvider>);
    fireEvent.change(screen.getByLabelText('Admin Chat ID'), { target: { value: 'nope' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    expect(await screen.findByText('Admin Chat ID must be a number.')).toBeTruthy();
    expect(apiClient.put).not.toHaveBeenCalled();
  });
});
