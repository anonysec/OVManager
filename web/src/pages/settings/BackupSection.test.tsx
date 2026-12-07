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

vi.mock('../../context/LiveContext', () => ({
  useLive: () => ({ refreshTick: 0 }),
}));

import apiClient from '../../services/api';
import { ToastProvider } from '../../context/ToastContext';
import BackupSection from './BackupSection';

const backupFiles = Array.from({ length: 7 }, (_, i) => ({
  name: i === 0
    ? 'ovmanager-pre-restore-20261207_003055.db'
    : i === 1
      ? 'ovmanager-auto-20261207_003045.db'
      : `ovmanager-backup-2026120${i}_003000.db`,
  modified: `2026-12-0${i + 1}T00:30:00Z`,
  size: 120 * 1024 + i,
}));

beforeEach(() => {
  vi.clearAllMocks();
  (apiClient.get as any).mockImplementation((url: string) => {
    if (url === '/settings') {
      return Promise.resolve({ data: { data: { auto_backup_enabled: false, auto_backup_time: '03:30', auto_backup_keep: 50 } } });
    }
    if (url === '/maintenance/backup/list') {
      return Promise.resolve({ data: { data: backupFiles } });
    }
    return Promise.resolve({ data: { data: {} } });
  });
  (apiClient.post as any).mockResolvedValue({ data: { success: true } });
  (apiClient.put as any).mockResolvedValue({ data: { success: true, data: {} } });
  (apiClient.delete as any).mockResolvedValue({ data: { success: true, msg: 'Backup deleted' } });
});

describe('BackupSection list', () => {
  it('summarises the newest file and previews only the latest five', async () => {
    const { container } = render(<ToastProvider><BackupSection /></ToastProvider>);
    await waitFor(() => expect(container.querySelectorAll('.sp-backup-row')).toHaveLength(5));
    expect(screen.getByText('Show all (7)')).toBeTruthy();
    expect(screen.getByText('Safety backup')).toBeTruthy();
    expect(screen.getByText('Automatic backup')).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: 'Show all (7)' }));
    expect(await screen.findByRole('dialog')).toBeTruthy();
    expect(document.querySelectorAll('#modal-root .sp-backup-row')).toHaveLength(7);
    expect(screen.getByText('All backups (7)')).toBeTruthy();
  });

  it('deletes a backup after confirmation', async () => {
    render(<ToastProvider><BackupSection /></ToastProvider>);
    fireEvent.click(await screen.findByRole('button', { name: `Delete backup ${backupFiles[0].name}` }));
    await screen.findByText(/This cannot be undone/);
    fireEvent.click(screen.getByRole('button', { name: 'Delete' }));
    await waitFor(() => expect(apiClient.delete).toHaveBeenCalledWith('/maintenance/backup', {
      params: { name: backupFiles[0].name },
    }));
  });

  it('shows the selected restore file and clears it', async () => {
    const { container } = render(<ToastProvider><BackupSection /></ToastProvider>);
    const input = container.querySelector('#sp-restore-file') as HTMLInputElement;
    const file = new File(['backup'], 'panel.db', { type: 'application/octet-stream' });
    fireEvent.change(input, { target: { files: [file] } });
    expect(await screen.findByText('panel.db')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Remove selected file' }));
    expect(screen.getByText('No file chosen')).toBeTruthy();
  });
});
