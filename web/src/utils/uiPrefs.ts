// Copyright (c) 2026 anonysec
// SPDX-License-Identifier: MIT

const PREFIX = 'ovmanager-ui-';

export const getUiPref = (key: string, fallback: string | null = null): string | null => {
  try {
    const v = localStorage.getItem(PREFIX + key);
    return v === null ? fallback : v;
  } catch { return fallback; }
};

export const setUiPref = (key: string, value: unknown): void => {
  try {
    localStorage.setItem(PREFIX + key, String(value));
    window.dispatchEvent(new Event('ovmanager-ui-prefs'));
  } catch { /* noop */ }
};


const ACCENT_IDS = ['indigo', 'emerald'];
const LEGACY_ACCENTS: Record<string, string> = {
  '#2563eb': 'indigo',
  '#3b5bdb': 'indigo',
  '#2fd276': 'emerald',
  '#0e9f85': 'emerald',
  '#35d68a': 'emerald',
};

export const applyAccent = (): void => {
  const raw = getUiPref('accent', '') || '';
  const id = ACCENT_IDS.includes(raw) ? raw : LEGACY_ACCENTS[raw.toLowerCase()] || '';
  const root = document.documentElement;
  if (id) root.dataset.accent = id;
  else delete root.dataset.accent;
  root.style.removeProperty('--accent-color');
  if (raw !== id) setUiPref('accent', id);
};

export const applyReduceMotion = (): void => {
  const on = getUiPref('reduceMotion', 'false') === 'true';
  document.documentElement.dataset.reduceMotion = on ? 'true' : 'false';
};
