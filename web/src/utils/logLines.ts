// Copyright (c) 2026 anonysec
// SPDX-License-Identifier: MIT

// Journal tails mix real faults with internet scanners probing the TLS
// listener. Keep every line, but mark handshake failures so the UI can group
// them per source and hide them by default without ever dropping them.

export type LogLevel = 'error' | 'warn' | 'info';
export type LogPreset = 'all' | 'errors' | 'warnings';

export type LogLine = {
  raw: string;
  level: LogLevel;
  probe: boolean;
  ip: string | null;
};

export type LogGroup = {
  key: string;
  ip: string | null;
  lines: LogLine[];
  reasons: string[];
};

export type LogItem =
  | { kind: 'line'; line: LogLine }
  | { kind: 'group'; group: LogGroup };

export const levelOf = (line: string): LogLevel => {
  // "failed 0" is a healthy poll, so only a non-zero count is an error.
  if (/\b(fatal|panic)\b/i.test(line) || /\berror\b/i.test(line) || /\bfailed [1-9]\d*\b/i.test(line)) {
    return 'error';
  }
  if (/\bwarn(ing)?\b/i.test(line)) return 'warn';
  return 'info';
};

const IP_RE = /\bfrom\s+(\[[0-9a-fA-F:]+\]|[0-9a-fA-F:.]+):\d+/;
const REASON_RE = /\bfrom\s+.+:\d+:\s*(.*)$/;

export const probeIp = (line: string): string | null => {
  const m = IP_RE.exec(line);
  return m ? m[1] : null;
};

export const probeReason = (line: string): string => {
  const m = REASON_RE.exec(line);
  return m ? m[1].trim() : '';
};

const normalize = (line: string) => line.toLowerCase().replace(/\d+/g, '#').trim();

export const parseLogLines = (text: string): { items: LogItem[]; probeCount: number; groups: LogGroup[] } => {
  const rawLines = text ? text.split('\n') : [];
  const groups = new Map<string, LogGroup>();
  const items: LogItem[] = [];
  let probeCount = 0;

  for (const raw of rawLines) {
    if (!raw) continue;
    const probe = /tls handshake error/i.test(raw);
    const line: LogLine = {
      raw,
      level: levelOf(raw),
      probe,
      ip: probe ? probeIp(raw) : null,
    };

    if (!probe) {
      items.push({ kind: 'line', line });
      continue;
    }

    probeCount += 1;
    const key = line.ip || normalize(raw);
    let group = groups.get(key);
    if (!group) {
      group = { key, ip: line.ip, lines: [], reasons: [] };
      groups.set(key, group);
      items.push({ kind: 'group', group });
    }
    group.lines.push(line);
    const reason = probeReason(raw);
    if (reason && !group.reasons.includes(reason)) group.reasons.push(reason);
  }

  return { items, probeCount, groups: [...groups.values()] };
};

type FilterOptions = {
  preset: LogPreset;
  hideProbes: boolean;
  muted: string[];
  query: string;
};

/** Raw text of everything currently visible, groups expanded in tail order. */
export const visibleLogText = (items: LogItem[]): string => items.flatMap((item) => (
  item.kind === 'line' ? [item.line.raw] : item.group.lines.map((line) => line.raw)
)).join('\n');

export const filterLogItems = (
  items: LogItem[],
  { preset, hideProbes, muted, query }: FilterOptions,
): { items: LogItem[]; hiddenProbes: number; hiddenMuted: number } => {
  const q = query.trim().toLowerCase();
  const mutedSet = new Set(muted.filter(Boolean));
  const matchesPreset = (level: LogLevel) =>
    preset === 'all' || (preset === 'errors' ? level === 'error' : level === 'warn');
  const matchesQuery = (line: LogLine) => !q || line.raw.toLowerCase().includes(q);

  const out: LogItem[] = [];
  let hiddenProbes = 0;
  let hiddenMuted = 0;

  for (const item of items) {
    if (item.kind === 'line') {
      if (matchesPreset(item.line.level) && matchesQuery(item.line)) out.push(item);
      continue;
    }

    const { group } = item;
    if (hideProbes) {
      hiddenProbes += group.lines.length;
      continue;
    }
    if (group.ip && mutedSet.has(group.ip)) {
      hiddenMuted += group.lines.length;
      continue;
    }
    const groupMatches = !q
      || (group.ip ? group.ip.toLowerCase().includes(q) : false)
      || group.reasons.some((r) => r.toLowerCase().includes(q))
      || group.lines.some(matchesQuery);
    if (preset !== 'warnings' && groupMatches) out.push(item);
  }

  return { items: out, hiddenProbes, hiddenMuted };
};
