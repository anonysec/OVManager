// Copyright (c) 2026 anonysec
// SPDX-License-Identifier: MIT

import { describe, expect, it } from 'vitest';
import { filterLogItems, levelOf, parseLogLines, probeIp, visibleLogText } from './logLines';

const tail = [
  '2026/12/02 20:00:00 traffic: polled 1 node(s), failed 0, users updated 7, seeded 0, billed 123 bytes',
  '2026/12/02 20:00:01 traffic: polled 1 node(s), failed 2, users updated 7, seeded 0, billed 123 bytes',
  '2026/12/02 20:00:02 http: TLS handshake error from 91.133.136.85:2173: read tcp 1.2.3.4:2095->91.133.136.85:2173: read: connection reset by peer',
  '2026/12/02 20:00:03 http: TLS handshake error from 91.133.136.85:2326: read tcp 1.2.3.4:2095->91.133.136.85:2326: read: connection reset by peer',
  '2026/12/02 20:00:04 http: TLS handshake error from 203.0.113.9:9999: client sent an HTTP request to an HTTPS server',
  '2026/12/02 20:00:05 something went wrong: warning about disk',
].join('\n');

describe('levelOf', () => {
  it('keeps a healthy poll out of the error pile', () => {
    expect(levelOf('traffic: polled 1 node(s), failed 0')).toBe('info');
  });
  it('flags real failures and warnings', () => {
    expect(levelOf('traffic: polled 1 node(s), failed 3')).toBe('error');
    expect(levelOf('error opening database')).toBe('error');
    expect(levelOf('warning: quota close')).toBe('warn');
  });
});

describe('parseLogLines', () => {
  it('groups handshake failures by source and keeps everything', () => {
    const { items, probeCount, groups } = parseLogLines(tail);
    expect(probeCount).toBe(3);
    expect(groups).toHaveLength(2);
    expect(groups[0].ip).toBe('91.133.136.85');
    expect(groups[0].lines).toHaveLength(2);
    expect(groups[0].reasons[0]).toContain('connection reset by peer');
    expect(items.filter((i) => i.kind === 'group')).toHaveLength(2);
  });

  it('extracts IPv4 and IPv6 sources', () => {
    expect(probeIp('TLS handshake error from 1.2.3.4:55: EOF')).toBe('1.2.3.4');
    expect(probeIp('TLS handshake error from [2001:db8::1]:55: EOF')).toBe('[2001:db8::1]');
  });

  it('does not treat unrelated TLS text as a probe', () => {
    const { probeCount } = parseLogLines('tls: failed to verify certificate: x509');
    expect(probeCount).toBe(0);
  });
});

describe('filterLogItems', () => {
  const opts = { preset: 'all' as const, hideProbes: false, muted: [] as string[], query: '' };

  it('hides probes by default and counts them', () => {
    const parsed = parseLogLines(tail);
    const res = filterLogItems(parsed.items, { ...opts, hideProbes: true });
    expect(res.hiddenProbes).toBe(3);
    expect(res.items.every((i) => i.kind === 'line')).toBe(true);
  });

  it('hides muted sources and reports them separately', () => {
    const parsed = parseLogLines(tail);
    const res = filterLogItems(parsed.items, { ...opts, muted: ['203.0.113.9'] });
    expect(res.hiddenMuted).toBe(1);
    expect(res.items.filter((i) => i.kind === 'group')).toHaveLength(1);
  });

  it('matches a group by IP or reason text', () => {
    const parsed = parseLogLines(tail);
    expect(filterLogItems(parsed.items, { ...opts, query: '91.133' }).items.filter((i) => i.kind === 'group')).toHaveLength(1);
    expect(filterLogItems(parsed.items, { ...opts, query: 'http request' }).items.filter((i) => i.kind === 'group')).toHaveLength(1);
  });

  it('drops groups under the warnings preset', () => {
    const parsed = parseLogLines(tail);
    const res = filterLogItems(parsed.items, { ...opts, preset: 'warnings' });
    expect(res.items.some((i) => i.kind === 'group')).toBe(false);
  });

  it('exports visible lines with groups expanded', () => {
    const parsed = parseLogLines(tail);
    const res = filterLogItems(parsed.items, { ...opts, hideProbes: true });
    const text = visibleLogText(res.items);
    expect(text).not.toContain('TLS handshake error');
    expect(text).toContain('traffic: polled 1 node(s), failed 0');
  });
});
