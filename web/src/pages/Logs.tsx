// Copyright (c) 2026 anonysec
// SPDX-License-Identifier: MIT

// System & Audit logs — unified hub with tabs for journalctl tails and audit events.
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useSearchParams } from 'react-router-dom';
import { FiActivity, FiDownload, FiFileText, FiPause, FiPlay, FiRefreshCw, FiShield, FiX } from 'react-icons/fi';
import apiClient from '../services/api';
import { errorMessageOf } from '../utils/errorMessage';
import { downloadBlob } from '../utils/downloadBlob';
import { filterLogItems, parseLogLines, visibleLogText } from '../utils/logLines';
import type { LogPreset } from '../utils/logLines';
import { Button, PageHeader, Tabs } from '../components/ui';
import { useAuth } from '../context/AuthContext';
import { useToast } from '../context/ToastContext';
import AuditLog from './AuditLog';
import SecuritySection from './settings/SecuritySection';
import './Logs.css';

const LINES_KEY = 'ovmanager-logs-lines';
const HIDE_PROBES_KEY = 'ovmanager-logs-hide-probes';
// One-release fallback for mutes saved before they moved server-side.
const LEGACY_MUTED_KEY = 'ovmanager-logs-muted-ips';
const LINE_OPTIONS = [100, 200, 500];

const readLegacyMuted = (): string[] => {
  try {
    const value = JSON.parse(localStorage.getItem(LEGACY_MUTED_KEY) || '[]');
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

const Logs = ({ embedded = false }: { embedded?: boolean } = {}) => {
  const { t } = useTranslation();
  const { userRole } = useAuth();
  const { addToast } = useToast();
  const isAdmin = Boolean(userRole);
  const [searchParams, setSearchParams] = useSearchParams();

  const logTabKey = embedded ? 'logtab' : 'tab';
  const logPresetKey = embedded ? 'logpreset' : 'preset';
  const logQueryKey = embedded ? 'logq' : 'q';
  const tabParam = searchParams.get(logTabKey);
  const activeTab = (tabParam === 'audit' || tabParam === 'security') && isAdmin ? tabParam : 'system';
  const presetParam = searchParams.get(logPresetKey);
  const preset: LogPreset = presetParam === 'errors' || presetParam === 'warnings' ? presetParam : 'all';
  const query = searchParams.get(logQueryKey) || '';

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
  const [muted, setMuted] = useState<string[]>(readLegacyMuted);

  const viewRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => { try { localStorage.setItem(LINES_KEY, String(lines)); } catch { /* blocked storage */ } }, [lines]);
  useEffect(() => { try { localStorage.setItem(HIDE_PROBES_KEY, String(hideProbes)); } catch { /* blocked storage */ } }, [hideProbes]);

  // Shared mutes live on the server; fall back to the legacy local list only
  // when that read fails (older panel or offline).
  useEffect(() => {
    let alive = true;
    apiClient.get('/logs/prefs')
      .then((res) => {
        const list = res?.data?.data?.muted_ips;
        if (alive && Array.isArray(list)) setMuted(list.filter((v: any) => typeof v === 'string'));
      })
      .catch(() => { /* keep the fallback */ });
    return () => { alive = false; };
  }, []);

  const fetchLogs = useCallback(async (opts: { background?: boolean } = {}) => {
    if (!opts.background) { setError(''); setLoading(true); }
    try {
      const res = await apiClient.get('/logs', { params: { lines }, silent: true });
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

  // Keep the tail in view without scrolling the page (important when Logs is
  // embedded inside Settings).
  useEffect(() => {
    if (follow && activeTab === 'system' && viewRef.current) {
      viewRef.current.scrollTop = viewRef.current.scrollHeight;
    }
  }, [output, follow, activeTab]);

  const parsed = useMemo(() => parseLogLines(output), [output]);
  // A search must find probes too; alert links pass q=<ip>.
  const hidingProbes = hideProbes && !query.trim();
  const filtered = useMemo(
    () => filterLogItems(parsed.items, { preset, hideProbes: hidingProbes, muted, query }),
    [parsed.items, preset, hidingProbes, muted, query],
  );

  const topSources = useMemo(
    () => [...parsed.groups].sort((a, b) => b.lines.length - a.lines.length).slice(0, 3),
    [parsed.groups],
  );

  const saveMutes = async (next: string[], previous: string[]) => {
    setMuted(next);
    if (!isAdmin) return;
    try {
      await apiClient.put('/settings/bot', { log_muted_ips: JSON.stringify(next) });
    } catch {
      setMuted(previous);
      addToast(t('logsMuteError', 'Could not save muted sources.'), 'error');
    }
  };
  const muteSource = (ip: string | null) => {
    if (!ip || muted.includes(ip)) return;
    saveMutes([...muted, ip], muted);
  };
  const unmuteSource = (ip: string) => saveMutes(muted.filter((v) => v !== ip), muted);

  const download = () => {
    const text = visibleLogText(filtered.items);
    if (!text) return;
    const stamp = new Date().toISOString().slice(0, 19).replace(/[:T]/g, '-');
    downloadBlob(new Blob([`${text}\n`], { type: 'text/plain;charset=utf-8' }), `ovmanager-logs-${stamp}.txt`);
  };

  const tabs = [
    { id: 'system', label: t('logsTitle', 'System logs'), icon: <FiFileText /> },
    { id: 'audit', label: t('audit', 'Audit'), icon: <FiActivity /> },
    { id: 'security', label: t('security', 'Security'), icon: <FiShield /> },
  ];

  return (
    <div className="logs-page">
      <PageHeader
        headingLevel={embedded ? 'h2' : 'h1'}
        title={t('navLogs', 'Logs')}
        subtitle={
          activeTab === 'system'
            ? t('logsSubtitle', 'Last journal lines for the panel and its nodes')
            : activeTab === 'audit'
              ? t('auditSubtitle', 'Who changed what, and when. Entries are scoped to the admins you can see.')
              : t('logsSecuritySubtitle', 'Authentication, TLS and policy events by node.')
        }
        icon={activeTab === 'system' ? <FiFileText /> : activeTab === 'audit' ? <FiActivity /> : <FiShield />}
        actions={
          activeTab === 'system' ? (
            <>
              <Button
                variant="secondary"
                icon={follow ? <FiPause /> : <FiPlay />}
                aria-pressed={follow}
                onClick={() => setFollow((f) => !f)}
              >
                {follow ? t('logsPause', 'Pause') : t('logsFollow', 'Follow')}
              </Button>
              <Button variant="secondary" icon={<FiDownload />} onClick={download} disabled={!filtered.items.length}>
                {t('logsDownload', 'Download')}
              </Button>
              <Button variant="secondary" icon={<FiRefreshCw />} onClick={() => fetchLogs()}>
                {t('logsRefresh', 'Refresh')}
              </Button>
            </>
          ) : undefined
        }
      />

      {isAdmin && (
        <div style={{ marginBottom: 'var(--space-4)' }}>
          <Tabs
            tabs={tabs}
            value={activeTab}
            onChange={(nextTab: string) => {
              patchParams((p) => {
                if (nextTab === 'system') p.delete(logTabKey);
                else p.set(logTabKey, nextTab);
                p.delete(logPresetKey);
                p.delete(logQueryKey);
              });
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
                  if (e.target.value === 'all') p.delete(logPresetKey);
                  else p.set(logPresetKey, e.target.value);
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
              {query && (
                <button type="button" className="logs-clear-filter" onClick={() => setQuery('')} aria-label={t('clear', 'Clear')} title={t('clear', 'Clear')}>
                  <FiX aria-hidden="true" />
                </button>
              )}
            </label>
          </div>

          {parsed.probeCount > 0 && (
            <div className="logs-probes" role="status">
              <FiShield aria-hidden="true" />
              <span>
                {hidingProbes
                  ? t('logsProbesHidden', 'Probe lines hidden: {{count}}', { count: filtered.hiddenProbes })
                  : t('logsProbesFound', 'Probe lines: {{count}} · sources: {{sources}}', { count: parsed.probeCount, sources: parsed.groups.length })}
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
                  {isAdmin && (
                    <button
                      type="button"
                      aria-label={t('logsUnmute', 'Unmute {{ip}}', { ip })}
                      onClick={() => unmuteSource(ip)}
                    >
                      <FiX aria-hidden="true" />
                    </button>
                  )}
                </span>
              ))}
            </div>
          )}

          <div ref={viewRef} className={`logs-view${error ? ' logs-view--error' : ''}`}>
            {error ? (
              <div className="logs-error" role="alert">
                <span>{error}</span>
                <Button size="sm" variant="secondary" icon={<FiRefreshCw size={14} aria-hidden="true" />} onClick={() => fetchLogs()}>
                  {t('retry', 'Retry')}
                </Button>
              </div>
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
                    {item.group.ip && isAdmin && (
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
                {parsed.probeCount > 0 && hidingProbes
                  ? t('logsOnlyProbes', 'Only probe traffic matches. Show probes to inspect it.')
                  : t('logsNoMatches', 'No lines match the filter')}
              </div>
            ) : (
              <div className="log-rows-empty" aria-live="polite">{t('logsEmpty', 'No log output')}</div>
            )}
          </div>
        </>
      ) : (
        activeTab === 'audit' ? <AuditLog hideHeader /> : <SecuritySection />
      )}
    </div>
  );
};

export default Logs;
