// Copyright (c) 2026 anonysec
// SPDX-License-Identifier: MIT

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

describe('apiClient error reporting', () => {
  let fetchMock: ReturnType<typeof vi.fn>;
  let events: any[];

  beforeEach(() => {
    vi.resetModules();
    events = [];
    fetchMock = vi.fn().mockResolvedValue({
      status: 502,
      headers: new Headers(),
      text: async () => '{}',
    });
    vi.stubGlobal('fetch', fetchMock);
    window.addEventListener('api:error', (e: any) => events.push(e.detail));
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    events = [];
    window.onerror = null;
  });

  it('names a 5xx instead of the raw axios-style text', async () => {
    const api = (await import('./api')).default;
    await expect(api.get('/broken-a')).rejects.toThrow('Request failed with status 502');
    expect(events).toHaveLength(1);
    expect(events[0].message).toBe('Panel unavailable (502)');
  });

  it('stays quiet for a background poll', async () => {
    const api = (await import('./api')).default;
    await expect(api.get('/broken-b', { silent: true })).rejects.toThrow('Request failed with status 502');
    expect(events).toHaveLength(0);
  });
});
