// Copyright (c) 2026 anonysec
// SPDX-License-Identifier: MIT

// Dismissed alerts are remembered for the browser session. Conditions keep
// existing server-side, so they return in a new session instead of staying
// hidden forever after one click.
const KEY = 'ovmanager-alerts-dismissed';
export const ALERTS_DISMISSED_EVENT = 'ovmanager-alerts-dismissed';

export const readDismissedAlerts = (): Set<string> => {
  try {
    const raw = JSON.parse(sessionStorage.getItem(KEY) || '[]');
    return new Set(Array.isArray(raw) ? raw.filter((v) => typeof v === 'string') : []);
  } catch {
    return new Set();
  }
};

export const clearDismissedAlerts = (): Set<string> => {
  try { sessionStorage.removeItem(KEY); } catch { /* blocked storage */ }
  try { window.dispatchEvent(new Event(ALERTS_DISMISSED_EVENT)); } catch { /* no window */ }
  return new Set();
};

export const dismissAlerts = (ids: string[]): Set<string> => {
  const next = readDismissedAlerts();
  for (const id of ids) next.add(id);
  try { sessionStorage.setItem(KEY, JSON.stringify([...next])); } catch { /* blocked storage */ }
  try { window.dispatchEvent(new Event(ALERTS_DISMISSED_EVENT)); } catch { /* no window */ }
  return next;
};
