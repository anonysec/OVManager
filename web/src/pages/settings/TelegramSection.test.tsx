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
  data: { bot_enabled: false, admin_telegram_id: 123, telegram_admin_ids: '456', bot_token: '••1234' },
  reload: vi.fn(),
};

beforeEach(() => {
  vi.clearAllMocks();
  (apiClient.put as any).mockResolvedValue({ data: { success: true, data: {} } });
});

describe('TelegramSection admin chat IDs', () => {
  it('shows the admin chat IDs in one field', () => {
    render(<ToastProvider><TelegramSection shared={shared} /></ToastProvider>);
    expect((screen.getByLabelText('Admin Chat IDs') as HTMLInputElement).value).toBe('123, 456');
    expect(screen.queryByLabelText('Additional Telegram admins')).toBeNull();
  });

  it('saves the first ID as primary and the rest as admin accounts', async () => {
    render(<ToastProvider><TelegramSection shared={shared} /></ToastProvider>);
    fireEvent.change(screen.getByLabelText('Admin Chat IDs'), { target: { value: '123, 456, 789' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(apiClient.put).toHaveBeenCalled());
    expect(apiClient.put).toHaveBeenCalledWith('/server/settings/bot', expect.objectContaining({
      admin_telegram_id: 123,
      telegram_admin_ids: '456,789',
    }));
  });

  it('rejects non-numeric IDs before calling the API', async () => {
    render(<ToastProvider><TelegramSection shared={shared} /></ToastProvider>);
    fireEvent.change(screen.getByLabelText('Admin Chat IDs'), { target: { value: '123, nope' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    expect(await screen.findByText('Chat IDs must be numbers separated by commas.')).toBeTruthy();
    expect(apiClient.put).not.toHaveBeenCalled();
  });
});
