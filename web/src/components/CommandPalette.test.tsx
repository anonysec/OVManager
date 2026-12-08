// Copyright (c) 2026 anonysec
// SPDX-License-Identifier: MIT

/**
 * Regression guard for the command palette: it used to render inside #root
 * and then inert #root, which made its own input and results unclickable.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter, useLocation } from 'react-router-dom';
import '../i18n';

vi.mock('../services/api', () => ({
  default: { get: vi.fn() },
  apiBase: '/api', urlPath: '',
  AUTH_EXPIRED_EVENT: 'auth:expired', API_ERROR_EVENT: 'api:error',
}));

import apiClient from '../services/api';
import CommandPalette from './CommandPalette';

let path = '';
const LocationProbe = () => {
  const location = useLocation();
  path = `${location.pathname}${location.search}`;
  return null;
};

const renderPalette = () => {
  const root = document.createElement('div');
  root.id = 'root';
  document.body.appendChild(root);
  render(
    <MemoryRouter initialEntries={['/']}>
      <CommandPalette userRole="owner" />
      <LocationProbe />
    </MemoryRouter>,
    { container: root },
  );
  return root;
};

beforeEach(() => {
  path = '';
  (apiClient.get as any).mockImplementation((url: string) => {
    if (url === '/users/') {
      return Promise.resolve({ data: { users: [{ name: 'alice', uuid: 'u-1' }] } });
    }
    if (url === '/nodes/') return Promise.resolve({ data: { nodes: [] } });
    return Promise.resolve({ data: {} });
  });
});

afterEach(() => {
  cleanup();
  document.getElementById('root')?.remove();
  document.body.style.overflow = '';
});

describe('CommandPalette', () => {
  it('stays interactive outside the inert app root and navigates to a result', async () => {
    const root = renderPalette();
    fireEvent.keyDown(window, { key: 'k', ctrlKey: true });

    const input = await screen.findByPlaceholderText(/Search pages/i);
    await waitFor(() => expect(document.activeElement).toBe(input));
    expect(root.hasAttribute('inert')).toBe(true);
    expect(root.contains(document.querySelector('.palette'))).toBe(false);

    fireEvent.change(input, { target: { value: 'alice' } });
    const option = await screen.findByRole('option', { name: /alice/i });
    fireEvent.click(option);

    await waitFor(() => expect(path).toBe('/users?user=u-1'));
    expect(root.hasAttribute('inert')).toBe(false);
  });

  it('returns focus to the trigger when closed', async () => {
    const trigger = document.createElement('button');
    trigger.textContent = 'Search';
    document.body.appendChild(trigger);
    trigger.focus();

    renderPalette();
    trigger.focus();
    fireEvent.keyDown(window, { key: 'k', ctrlKey: true });
    const input = await screen.findByPlaceholderText(/Search pages/i);
    await waitFor(() => expect(document.activeElement).toBe(input));

    fireEvent.keyDown(window, { key: 'Escape' });
    await waitFor(() => expect(document.activeElement).toBe(trigger));
    trigger.remove();
  });
});
