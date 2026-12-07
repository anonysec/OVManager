// Copyright (c) 2026 anonysec
// SPDX-License-Identifier: MIT

import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';
import '../../i18n';

vi.mock('../../services/api', () => ({
  default: { get: vi.fn(), put: vi.fn(), post: vi.fn(), delete: vi.fn() },
  apiBase: '/api', urlPath: '',
  AUTH_EXPIRED_EVENT: 'auth:expired', API_ERROR_EVENT: 'api:error',
}));

const setTheme = vi.fn();
vi.mock('../../context/ThemeContext', () => ({
  useTheme: () => ({ theme: 'system', setTheme }),
}));

import apiClient from '../../services/api';
import AppearanceSection from './AppearanceSection';

beforeEach(() => {
  vi.clearAllMocks();
  localStorage.clear();
  delete document.documentElement.dataset.accent;
  document.documentElement.dataset.reduceMotion = 'false';
  (apiClient.get as any).mockResolvedValue({ data: { install_hint: true } });
});

describe('AppearanceSection', () => {
  it('changes theme from the labelled preview cards', () => {
    render(<AppearanceSection />);
    fireEvent.click(screen.getByRole('button', { name: 'Dark' }));
    expect(setTheme).toHaveBeenCalledWith('dark');
  });

  it('applies the selected accent to the document and stores it', () => {
    render(<AppearanceSection />);
    fireEvent.click(screen.getByRole('button', { name: 'Indigo' }));
    expect(document.documentElement.dataset.accent).toBe('indigo');
    expect(localStorage.getItem('ovmanager-ui-accent')).toBe('indigo');
    fireEvent.click(screen.getByRole('button', { name: 'Default' }));
    expect(document.documentElement.dataset.accent).toBeUndefined();
    expect(localStorage.getItem('ovmanager-ui-accent')).toBe('');
  });

  it('toggles reduced motion on the document', () => {
    render(<AppearanceSection />);
    const toggle = screen.getByRole('checkbox', { name: 'Reduce motion' });
    fireEvent.click(toggle);
    expect(document.documentElement.dataset.reduceMotion).toBe('true');
    expect(localStorage.getItem('ovmanager-ui-reduceMotion')).toBe('true');
    fireEvent.click(toggle);
    expect(document.documentElement.dataset.reduceMotion).toBe('false');
  });

  it('resets theme, accent and motion together', () => {
    render(<AppearanceSection />);
    fireEvent.click(screen.getByRole('button', { name: 'Emerald' }));
    fireEvent.click(screen.getByRole('checkbox', { name: 'Reduce motion' }));
    fireEvent.click(screen.getByRole('button', { name: 'Reset appearance' }));
    expect(setTheme).toHaveBeenCalledWith('system');
    expect(document.documentElement.dataset.accent).toBeUndefined();
    expect(document.documentElement.dataset.reduceMotion).toBe('false');
    expect((screen.getByRole('checkbox', { name: 'Reduce motion' }) as HTMLInputElement).checked).toBe(false);
  });
});
