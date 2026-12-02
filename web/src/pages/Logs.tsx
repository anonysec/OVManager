// Copyright (c) 2026 anonysec
// SPDX-License-Identifier: MIT

// System & Audit logs — unified hub with tabs for journalctl tails and audit events.
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useSearchParams } from 'react-router-dom';
import { FiActivity, FiFileText, FiPause, FiPlay, FiRefreshCw, FiShield, FiX } from 'react-icons/fi';
import apiClient from '../services/api';
import { errorMessageOf } from '../utils/errorMessage';
import { filterLogItems, parseLogLines } from '../utils/logLines';
import type { LogPreset } from '../utils/logLines';
import { Button, PageHeader, Tabs } from '../components/ui';
import { useAuth } from '../context/AuthContext';
import AuditLog from './AuditLog';
import './Logs.css';

const LINES_KEY = 'ovmanager-logs-lines';
const HIDE_PROBES_KEY = 'ovmanager-logs-hide-probes';
const MUTED_KEY = 'ovmanager-logs-muted-ips';
const LINE_OPTIONS = [100, 200, 500];

const readMuted = (): string[] => {
  try {
    const value = JSON.parse(localStorage.getItem(MUTED_KEY) || '[]');
    return Array.isArray(value) ? value.filter((v) => typeof v === 'string') : [];
  } catch {
    return [];
  }
};

const toneClass = (level: string) => level === 'error'
  ? ' log-line--error'
  : level === 'warn'
    ? ' log-line--warn'
    : '';

const Logs = () => {
  const { t } = useTranslation();
  const { userRole } = useAuth();
  const isOwner = userRole === 'owner';
  const [searchParams, setSearchParams] = useSearchParams();

  const tabParam = searchParams.get('tab');
  const activeTab = tabParam === 'audit' && isOwner ? 'audit' : 'system';
  const presetParam = searchParams.get('preset');
  const preset: LogPreset = presetParam === 'errors' || presetParam === 'warnings' ? presetParam : 'all';
  const query = searchParams.get('q') || '';

  const patchParams = useCallback((mutate: (p: URLSearchParams) => void) => {
    const next = new URLSearchParams(searchParams);
    mutate(next);
    setSearchParams(next, { replace: true });
  }, [searchParams, setSearchParams]);

  const setQuery = (value: string) => patchParams((p) => {
    if (value) p.set('q', value);
    else p.delete('q');
  });

  const [lines, setLines] = useState(() => { try { const n = Number(localStorage.getItem(LINES_KEY)); return LINE_OPTIONS.includes(n) ? n : 200; } catch { return 200; } });
  const [output, setOutput] = useState('');
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(true);
  const [follow, setFollow] = useState(true);
  const [hideProbes, setHideProbes] = useState(() => {
    try { const v = localStorage.getItem(HIDE_PROBES_KEY); return v === null ? true : v === 'true'; } catch { return true; }
  });
  const [muted, setMuted] = useState<string[]>(readMuted);

  const bottomRef = useRef<HTMLDivElement>(null);

  useEffect(() => { try { localStorage.setItem(LINES_KEY, String(lines)); } catch { /* blocked storage */ } }, [lines]);
  useEffect(() => { try { localStorage.setItem(HIDE_PROBES_KEY, String(hideProbes)); } catch { /* blocked storage */ } }, [hideProbes]);
  useEffect(() => { try { localStorage.setItem(MUTED_KEY, JSON.stringify(muted)); } catch { /* blocked storage */ } }, [muted]);

  const fetchLogs = useCallback(async (opts: { background?: boolean } = {}) => {
    if (!opts.background) { setError(''); setLoading(true); }
    try {
      const res = await apiClient.get('/logs', { params: { lines } });
      setOutput(res.data || '');
      setError('');
    } catch (e) {
      if (!opts.background) {
        setOutput('');
        setError(errorMessageOf(e, t('logsError', 'Failed to load logs.')));
      }
    } finally {
      if (!opts.background) setLoading(false);
    }
  }, [lines, t]);

  useEffect(() => {
    if (activeTab === 'system') {
      fetchLogs();
    }
  }, [fetchLogs, activeTab]);

  // tail -f: poll only while the tab is visible and follow is on.
  useEffect(() => {
    if (!follow || activeTab !== 'system') return;
    const id = setInterval(() => {
      if (!document.hidden) fetchLogs({ background: true });
    }, 5000);
    const onVisible = () => { if (!document.hidden) fetchLogs({ background: true }); };
    document.addEventListener('visibilitychange', onVisible);
    return () => {
      clearInterval(id);
      document.removeEventListener('visibilitychange', onVisible);
    };
  }, [follow, fetchLogs, activeTab]);

  // Keep the tail in view.
  useEffect(() => {
    if (follow && activeTab === 'system' && bottomRef.current) bottomRef.current.scrollIntoView({ block: 'end' });
  }, [output, follow, activeTab]);

  const parsed = useMemo(() => parseLogLines(output), [output]);
  const filtered = useMemo(
    () => filterLogItems(parsed.items, { preset, hideProbes, muted, query }),
    [parsed.items, preset, hideProbes, muted, query],
  );

  const topSources = useMemo(
    () => [...parsed.groups].sort((a, b) => b.lines.length - a.lines.length).slice(0, 3),
    [parsed.groups],
  );

  const muteSource = (ip: string | null) => {
    if (!ip || muted.includes(ip)) return;
    setMuted((prev) => [...prev, ip]);
  };
  const unmuteSource = (ip: string) => setMuted((prev) => prev.filter((v) => v !== ip));

  const tabs = [
    { id: 'system', label: t('logsTitle', 'System logs'), icon: <FiFileText /> },
    { id: 'audit', label: t('audit', 'Audit'), icon: <FiActivity /> },
  ];

  return (
    <div className="logs-page">
      <PageHeader
        title={t('navLogs', 'Logs')}
        subtitle={
          activeTab === 'system'
            ? t('logsSubtitle', 'Last journal lines for the panel and its nodes')
            : t('auditSubtitle', 'Who changed what, and when. Entries are scoped to the admins you can see.')
        }
        icon={activeTab === 'system' ? <FiFileText /> : <FiActivity />}
        actions={
          activeTab === 'system' ? (
            <>
              <Button
                variant="secondary"
                icon={follow ? <FiPause /> : <FiPlay />}
                aria-pressed={follow}
                onClick={() => setFollow((f) => !f)}
              >
                {t('logsFollow', 'Follow')}
              </Button>
              <Button variant="secondary" icon={<FiRefreshCw />} onClick={() => fetchLogs()}>
                {t('logsRefresh', 'Refresh')}
              </Button>
            </>
          ) : undefined
        }
      />

      {isOwner && (
        <div style={{ marginBottom: 'var(--space-4)' }}>
          <Tabs
            tabs={tabs}
            value={activeTab}
            onChange={(nextTab: string) => {
              setSearchParams(nextTab === 'system' ? {} : { tab: nextTab });
            }}
            ariaLabel={t('navLogs', 'Logs')}
          />
        </div>
      )}

      {activeTab === 'system' ? (
        <>
          <div className="logs-controls">
            <label>
              <span>{t('logsLines', 'Lines')}</span>
              <select value={lines} onChange={(e) => setLines(Number(e.target.value))}>
                {LINE_OPTIONS.map((n) => (
                  <option key={n} value={n}>{n}</option>
                ))}
              </select>
            </label>
            <label>
              <span>{t('logsLevel', 'Level')}</span>
              <select
                value={preset}
                onChange={(e) => patchParams((p) => {
                  if (e.target.value === 'all') p.delete('preset');
                  else p.set('preset', e.target.value);
                })}
              >
                <option value="all">{t('logsLevelAll', 'All levels')}</option>
                <option value="errors">{t('logsLevelErrors', 'Errors')}</option>
                <option value="warnings">{t('logsLevelWarnings', 'Warnings')}</option>
              </select>
            </label>
            <label className="logs-check">
              <input
                type="checkbox"
                checked={hideProbes}
                onChange={(e) => setHideProbes(e.target.checked)}
              />
              <span>{t('logsHideProbes', 'Hide probes')}</span>
            </label>
            <label className="logs-filter">
              <span className="sr-only">{t('logsFilter', 'Filter lines')}</span>
              <input
                type="search"
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                placeholder={t('logsFilter', 'Filter lines…')}
                aria-label={t('logsFilter', 'Filter lines')}
              />
            </label>
          </div>

          {parsed.probeCount > 0 && (
            <div className="logs-probes" role="status">
              <FiShield aria-hidden="true" />
              <span>
                {hideProbes
                  ? t('logsProbesHidden', '{{count}} probe lines hidden', { count: filtered.hiddenProbes })
                  : t('logsProbesFound', '{{count}} probe lines from {{sources}} sources', { count: parsed.probeCount, sources: parsed.groups.length })}
              </span>
              <button type="button" className="logs-chip-action" onClick={() => setHideProbes((v) => !v)}>
                {hideProbes ? t('logsShowProbes', 'Show') : t('logsHideProbes', 'Hide probes')}
              </button>
              {topSources.map((group) => (
                <button
                  key={group.key}
                  type="button"
                  className="logs-chip"
                  title={t('logsFilterSource', 'Filter by this source')}
                  onClick={() => setQuery(group.ip || group.key)}
                >
                  {group.ip || t('logsUnknownSource', 'unknown')} ×{group.lines.length}
                </button>
              ))}
              {muted.map((ip) => (
                <span key={ip} className="logs-chip logs-chip--muted">
                  {ip}
                  <button
                    type="button"
                    aria-label={t('logsUnmute', 'Unmute {{ip}}', { ip })}
                    onClick={() => unmuteSource(ip)}
                  >
                    <FiX aria-hidden="true" />
                  </button>
                </span>
              ))}
            </div>
          )}

          <div className={`logs-view${error ? ' logs-view--error' : ''}`}>
            {error ? (
              <div className="logs-error" role="alert">{error}</div>
            ) : loading ? (
              <div className="log-rows-empty" aria-live="polite" aria-busy="true">{t('loading', 'Loading…')}</div>
            ) : filtered.items.length ? (
              <div className="log-rows" role="log">
                {filtered.items.map((item, i) => item.kind === 'line' ? (
                  <div key={`l-${i}`} className={`log-line${toneClass(item.line.level)}`}>{item.line.raw || '\u00a0'}</div>
                ) : (
                  <div className="log-group" key={`g-${i}`}>
                    <details>
                      <summary>
                        <span className="log-group-title">{t('logsProbeGroup', 'TLS handshake error')} × {item.group.lines.length}</span>
                        {item.group.ip && <span className="log-group-ip">{item.group.ip}</span>}
                      </summary>
                      {item.group.reasons.map((reason) => (
                        <div className="log-group-reason" key={reason}>{reason}</div>
                      ))}
                      <div className="log-group-lines">
                        {item.group.lines.map((line, j) => (
                          <div className="log-line log-line--error" key={`${item.group.key}-${j}`}>{line.raw}</div>
                        ))}
                      </div>
                    </details>
                    {item.group.ip && (
                      <button
                        type="button"
                        className="logs-chip-action log-mute"
                        onClick={() => muteSource(item.group.ip)}
                      >
                        {t('logsMute', 'Mute')}
                      </button>
                    )}
                  </div>
                ))}
              </div>
            ) : output ? (
              <div className="log-rows-empty" aria-live="polite">
                {parsed.probeCount > 0 && hideProbes
                  ? t('logsOnlyProbes', 'Only probe traffic matches. Show probes to inspect it.')
                  : t('logsNoMatches', 'No lines match the filter')}
              </div>
            ) : (
              <div className="log-rows-empty" aria-live="polite">{t('logsEmpty', 'No log output')}</div>
            )}
            <div ref={bottomRef} />
          </div>
        </>
      ) : (
        <AuditLog hideHeader />
      )}
    </div>
  );
};

export default Logs;
