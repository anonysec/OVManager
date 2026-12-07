// Copyright (c) 2026 anonysec
// SPDX-License-Identifier: MIT

import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import '../i18n';

vi.mock('../services/api', () => ({
  default: { get: vi.fn() },
  apiBase: '/api', urlPath: '',
  AUTH_EXPIRED_EVENT: 'auth:expired', API_ERROR_EVENT: 'api:error',
}));

import apiClient from '../services/api';
import AuditLog from './AuditLog';

const events = [
  { id: 1, ts: Math.floor(Date.now() / 1000), actor: 'admin', action: 'User.Create', target: 'alice', detail: 'User created.' },
  { id: 2, ts: Math.floor(Date.now() / 1000) - 60, actor: 'system', action: 'threshold_usage', target: 'bob', detail: '[warning] bob at 95% of quota' },
];

beforeEach(() => {
  vi.clearAllMocks();
  (apiClient.get as any).mockResolvedValue({ data: { success: true, data: events } });
});

describe('AuditLog detail access', () => {
  it('opens the detail dialog from a row, including on mobile where the detail column is hidden', async () => {
    render(<MemoryRouter><AuditLog /></MemoryRouter>);
    await screen.findByText('Create User');
    fireEvent.click(screen.getByText('alice'));
    await waitFor(() => expect(screen.getByText('Event detail')).toBeTruthy());
    expect(screen.getAllByText('Create User').length).toBeGreaterThan(1);
    expect(screen.getAllByText('User created.').length).toBeGreaterThan(1);
  });
});
