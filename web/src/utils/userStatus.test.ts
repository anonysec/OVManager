// Copyright (c) 2026 anonysec
// SPDX-License-Identifier: MIT

import { describe, expect, it } from 'vitest';
import { userSignals, userStatusSortValue } from './userStatus';

const inDays = (n: number) => {
  const d = new Date();
  d.setDate(d.getDate() + n);
  return d.toISOString();
};

describe('userSignals', () => {
  it('reports an active connected user', () => {
    expect(userSignals({ online: true, is_active: true, expiry_date: inDays(30) }))
      .toEqual({ connection: 'online', account: 'active', outOfData: false, blocked: false });
  });

  it('keeps an expired user visible while online', () => {
    const s = userSignals({ active_connections: 2, is_active: true, expiry_date: inDays(-1) });
    expect(s.connection).toBe('online');
    expect(s.account).toBe('expired');
    expect(s.blocked).toBe(true);
  });

  it('marks a disabled account without a session', () => {
    expect(userSignals({ active_connections: 0, is_active: false, expiry_date: inDays(30) }))
      .toEqual({ connection: 'offline', account: 'disabled', outOfData: false, blocked: false });
  });

  it('flags expiry inside the seven-day window', () => {
    expect(userSignals({ is_active: true, expiry_date: inDays(3) }).account).toBe('expiring');
  });

  it('treats a missing expiry as active', () => {
    expect(userSignals({ is_active: true }).account).toBe('active');
  });

  it('blocks on an exhausted quota even when the date is valid', () => {
    const s = userSignals({ is_active: true, expiry_date: inDays(30), total: 10, used: 10 });
    expect(s).toMatchObject({ account: 'active', outOfData: true, blocked: true });
  });
});

describe('userStatusSortValue', () => {
  it('sorts connected users before offline ones', () => {
    const onlineExpired = userStatusSortValue({ online: true, expiry_date: inDays(-1) });
    const offlineActive = userStatusSortValue({ online: false, expiry_date: inDays(30) });
    expect(onlineExpired).toBeLessThan(offlineActive);
  });
});

  it('treats a zero quota as unlimited, not exhausted', () => {
    const s = userSignals({ is_active: true, expiry_date: inDays(30), total: 0, used: 100 });
    expect(s.outOfData).toBe(false);
    expect(s.blocked).toBe(false);
  });
