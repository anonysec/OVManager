// Copyright (c) 2026 anonysec
// SPDX-License-Identifier: MIT

// Connection and account state are independent facts. A single enum let
// "online" hide an expired or disabled account, so an expired user with a
// live session read as healthy. Keep them separate and let the UI show both.
import { daysUntil } from './time';

export type ConnectionState = 'online' | 'offline';
export type AccountState = 'active' | 'expiring' | 'expired' | 'disabled';

export type UserSignals = {
  connection: ConnectionState;
  account: AccountState;
  /** Quota used up. Distinct from an expired date, and shown separately. */
  outOfData: boolean;
  /** Mirrors the panel's activation block: past expiry OR quota used up. */
  blocked: boolean;
};

export const userSignals = (u: any): UserSignals => {
  const connection: ConnectionState =
    u?.online || Number(u?.active_connections || 0) > 0 ? 'online' : 'offline';
  const days = daysUntil(u?.expiry_date);
  const expired = days < 0 || days === -Infinity;
  const disabled = u?.is_active === false;
  const account: AccountState = expired
    ? 'expired'
    : disabled
      ? 'disabled'
      : days > 0 && days <= 7
        ? 'expiring'
        : 'active';
  // total 0 (or absent) means unlimited; only a positive quota can run out.
  const quota = Number(u?.total || 0);
  const outOfData = quota > 0 && Number(u?.used || 0) >= quota;
  return { connection, account, outOfData, blocked: expired || outOfData };
};

const ACCOUNT_RANK: Record<AccountState, number> = {
  active: 0,
  expiring: 1,
  expired: 2,
  disabled: 3,
};


/** Connected users first, then by account urgency. */
export const userStatusSortValue = (u: any): number => {
  const { connection, account } = userSignals(u);
  return (connection === 'online' ? 0 : 10) + ACCOUNT_RANK[account];
};
