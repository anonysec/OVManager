// Copyright (c) 2026 anonysec
// SPDX-License-Identifier: MIT

/**
 * UserDetailModal must show the BILLED usage (`users.used`), not the sum of
 * the per-node lifetime baselines (`total_used`). The two are different
 * numbers: the first is what the panel bills and enforces, the second is
 * what the nodes have counted since they were first seen.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import '../i18n';

vi.mock('../services/api', () => ({
  default: { get: vi.fn(), put: vi.fn(), post: vi.fn(), delete: vi.fn() },
  apiBase: '/api', urlPath: '',
  AUTH_EXPIRED_EVENT: 'auth:expired', API_ERROR_EVENT: 'api:error',
}));

import apiClient from '../services/api';
import { formatBytes } from '../utils/format';
import UserDetailModal from './UserDetailModal';

const ok = (data: any) => Promise.resolve({ data: { success: true, data } });

const GIB = 1024 * 1024 * 1024;

const dataUsedCell = () => {
  // The modal renders through a portal, so query the document.
  return document.querySelector('.ud-used')?.textContent?.trim();
};

describe('UserDetailModal usage', () => {
  beforeEach(() => { vi.clearAllMocks(); });

  it('shows the billed usage, not the node lifetime total', async () => {
    (apiClient.get as any).mockImplementation((url: string) => {
      if (url.includes('/traffic')) {
        // The nodes have counted 3 GiB since they were first polled; the panel
        // has only billed the user 0 B.
        return ok({ days: [], total_used: 3 * GIB, per_node: [{ name: 'n1', used: 3 * GIB }], used: 0 });
      }
      return ok({});
    });

    render(
      <UserDetailModal
        user={{ id: 42, uuid: 'u-1', name: 'amy', used: 0, total: GIB, is_active: true, max_logins: 1 }}
        isOpen
        onClose={() => {}}
      />
    );

    await waitFor(() => expect(document.querySelector('[role="progressbar"]')).toBeTruthy());
    expect(apiClient.get).toHaveBeenCalledWith('/users/id/42/traffic', { params: { days: 14 } });
    expect(dataUsedCell()).toBe(formatBytes(0));
    expect(document.querySelector('[role="progressbar"]')?.getAttribute('aria-valuenow')).toBe('0');
    expect(screen.queryByText(formatBytes(3 * GIB))).toBeNull();
  });
});

describe('UserDetailModal null fields', () => {
  beforeEach(() => { vi.clearAllMocks(); });

  it('renders without crashing when name or uuid is missing', async () => {
    (apiClient.get as any).mockImplementation(() => Promise.resolve({ data: { success: true, data: { days: [] } } }));
    render(
      <UserDetailModal
        user={{ id: 7, uuid: null, name: null, used: 5, total: -1, is_active: true, max_logins: 0 }}
        isOpen
        onClose={() => {}}
      />
    );
    await waitFor(() => expect(document.querySelector('.ud-avatar')).toBeTruthy());
    expect(document.querySelector('.ud-avatar')?.textContent).toBe('?');
    expect(document.querySelector('.ud-uuid')?.textContent).toBe('—');
  });
});

describe('UserDetailModal Telegram invite', () => {
  beforeEach(() => { vi.clearAllMocks(); });

  it('creates a one-time invite link and shows it once', async () => {
    (apiClient.get as any).mockResolvedValue(ok({ days: [] }));
    (apiClient.post as any).mockResolvedValue(ok({ token: 'abc123', link: 'https://t.me/SManagerBot?start=abc123' }));
    render(
      <UserDetailModal
        user={{ id: 7, uuid: 'u-7', name: 'tguser', used: 0, total: GIB, is_active: true, max_logins: 1, telegram_linked: false, invite_pending: false }}
        isOpen
        onClose={() => {}}
      />
    );
    await screen.findByText(/Not linked to Telegram/);
    fireEvent.click(screen.getByRole('button', { name: 'Create invite link' }));
    expect(await screen.findByText('https://t.me/SManagerBot?start=abc123')).toBeTruthy();
    expect(apiClient.post).toHaveBeenCalledWith('/users/u-7/activation', {});
    expect(screen.getByText(/shown only once/)).toBeTruthy();
  });

  it('does not offer an invite when the chat is already linked', async () => {
    (apiClient.get as any).mockResolvedValue(ok({ days: [] }));
    render(
      <UserDetailModal
        user={{ id: 8, uuid: 'u-8', name: 'linked', used: 0, total: GIB, is_active: true, max_logins: 1, telegram_linked: true, telegram_chat_id: 4242 }}
        isOpen
        onClose={() => {}}
      />
    );
    expect(await screen.findByText('Linked to Telegram')).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Create invite link' })).toBeNull();
  });
});

describe('UserDetailModal actions menu', () => {
  beforeEach(() => { vi.clearAllMocks(); });

  it('moves secondary actions into the More menu', async () => {
    (apiClient.get as any).mockResolvedValue(ok({ days: [] }));
    const onDelete = vi.fn();
    const onClose = vi.fn();
    render(
      <UserDetailModal
        user={{ id: 9, uuid: 'u-9', name: 'menuuser', used: 0, total: GIB, is_active: true, max_logins: 1 }}
        isOpen
        onClose={onClose}
        onDelete={onDelete}
        onSessions={vi.fn()}
        onExtend={vi.fn()}
        onToggleStatus={vi.fn()}
        onResetUsage={vi.fn()}
      />
    );
    fireEvent.click(await screen.findByRole('button', { name: 'More actions' }));
    expect(screen.getByRole('menuitem', { name: /Sessions/ })).toBeTruthy();
    fireEvent.click(screen.getByRole('menuitem', { name: /Delete/ }));
    expect(onDelete).toHaveBeenCalledTimes(1);
  });

  it('closes the menu on Escape without closing the dialog', async () => {
    (apiClient.get as any).mockResolvedValue(ok({ days: [] }));
    const onClose = vi.fn();
    render(
      <UserDetailModal
        user={{ id: 10, uuid: 'u-10', name: 'escuser', used: 0, total: GIB, is_active: true, max_logins: 1 }}
        isOpen
        onClose={onClose}
        onSessions={vi.fn()}
      />
    );
    const more = await screen.findByRole('button', { name: 'More actions' });
    fireEvent.click(more);
    expect(screen.getByRole('menu')).toBeTruthy();
    fireEvent.keyDown(more, { key: 'Escape' });
    expect(screen.queryByRole('menu')).toBeNull();
    expect(onClose).not.toHaveBeenCalled();
  });
});
