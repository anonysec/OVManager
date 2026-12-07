// Copyright (c) 2026 anonysec
// SPDX-License-Identifier: MIT

import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import '../i18n';

vi.mock('../services/api', () => ({
  default: { get: vi.fn(), post: vi.fn() },
  apiBase: '/api', urlPath: '',
  AUTH_EXPIRED_EVENT: 'auth:expired', API_ERROR_EVENT: 'api:error',
}));

const login = vi.fn();
const claim = vi.fn();
vi.mock('../context/AuthContext', () => ({
  useAuth: () => ({ login, claim, claimable: false, recoverable: true, claimPending: false }),
}));
vi.mock('../context/ThemeContext', () => ({
  useTheme: () => ({ theme: 'dark', cycleTheme: vi.fn() }),
}));

import apiClient from '../services/api';
import AuthPage from './AuthPage';

const renderAuth = () => render(<MemoryRouter><AuthPage /></MemoryRouter>);

beforeEach(() => {
  vi.clearAllMocks();
  (apiClient.get as any).mockResolvedValue({ data: { claimable: false } });
  (apiClient.post as any).mockResolvedValue({ data: { success: true } });
});

describe('AuthPage claim', () => {
  it('shows the password rule and returns from the account step to the key step', async () => {
    renderAuth();
    fireEvent.click(await screen.findByRole('button', { name: 'Administrator access' }));
    fireEvent.change(screen.getByLabelText('Setup key'), { target: { value: 'KEY-123' } });
    fireEvent.click(screen.getByRole('button', { name: 'Verify' }));
    await waitFor(() => expect(screen.getByRole('button', { name: 'Create administrator account' })).toBeTruthy());
    expect(screen.getByText('Minimum 8 characters')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Back' }));
    await waitFor(() => expect(screen.getByRole('button', { name: 'Verify' })).toBeTruthy());
  });
});
