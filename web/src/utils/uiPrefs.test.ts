// Copyright (c) 2026 anonysec
// SPDX-License-Identifier: MIT

import { beforeEach, describe, expect, it } from 'vitest';
import { applyAccent, applyReduceMotion } from './uiPrefs';

beforeEach(() => {
  localStorage.clear();
  delete document.documentElement.dataset.accent;
  delete document.documentElement.dataset.reduceMotion;
});

describe('ui preference boot', () => {
  it('migrates the old hex accent values to palette names', () => {
    localStorage.setItem('ovmanager-ui-accent', '#2563eb');
    applyAccent();
    expect(document.documentElement.dataset.accent).toBe('indigo');
    expect(localStorage.getItem('ovmanager-ui-accent')).toBe('indigo');
  });

  it('drops an unknown accent value', () => {
    localStorage.setItem('ovmanager-ui-accent', '#123456');
    applyAccent();
    expect(document.documentElement.dataset.accent).toBeUndefined();
    expect(localStorage.getItem('ovmanager-ui-accent')).toBe('');
  });

  it('restores the reduced-motion flag', () => {
    localStorage.setItem('ovmanager-ui-reduceMotion', 'true');
    applyReduceMotion();
    expect(document.documentElement.dataset.reduceMotion).toBe('true');
  });
});
