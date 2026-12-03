// Copyright (c) 2026 anonysec
// SPDX-License-Identifier: MIT

import { beforeEach, describe, expect, it, vi } from 'vitest';
import { ALERTS_DISMISSED_EVENT, dismissAlerts, readDismissedAlerts } from './alertDismiss';

beforeEach(() => sessionStorage.clear());

describe('alert dismissal', () => {
  it('starts empty', () => {
    expect([...readDismissedAlerts()]).toEqual([]);
  });

  it('accumulates and survives a re-read', () => {
    dismissAlerts(['quota-a']);
    const next = dismissAlerts(['quota-b']);
    expect([...next].sort()).toEqual(['quota-a', 'quota-b']);
    expect([...readDismissedAlerts()].sort()).toEqual(['quota-a', 'quota-b']);
  });

  it('ignores malformed storage', () => {
    sessionStorage.setItem('ovmanager-alerts-dismissed', 'not json');
    expect(readDismissedAlerts().size).toBe(0);
  });

  it('notifies both alert surfaces', () => {
    const listener = vi.fn();
    window.addEventListener(ALERTS_DISMISSED_EVENT, listener);
    dismissAlerts(['quota-over']);
    window.removeEventListener(ALERTS_DISMISSED_EVENT, listener);
    expect(listener).toHaveBeenCalledTimes(1);
  });
});
