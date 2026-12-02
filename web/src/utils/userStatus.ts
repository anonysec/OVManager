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
  const quotaUsedUp = u?.total != null && Number(u.used || 0) >= Number(u.total);
  return { connection, account, blocked: expired || quotaUsedUp };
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
