import { useState, useEffect, useMemo, useCallback } from 'react';
import { useTranslation } from 'react-i18next';
import apiClient from '../services/api';
import { FiActivity, FiRefreshCw, FiCopy, FiCheck, FiFilter, FiDownload } from 'react-icons/fi';
import { fmtDateTime, fmtRelative } from '../utils/time';
import { copyText } from '../utils/clipboard';
import EmptyState from '../components/ui/EmptyState';
import ErrorState from '../components/ui/ErrorState';
import DataTable from '../components/ui/DataTable';
import Modal from '../components/Modal';
import Badge from '../components/ui/Badge';
import Button from '../components/ui/Button';
import PageHeader from '../components/ui/PageHeader';
import { formatAuditAction } from '../utils/auditLabels';
import './AuditLog.css';

const ACTION_TONES: Record<string, string> = {
  user: 'info', node: 'accent', admin: 'warning',
  maintenance: 'warning', auth: 'danger', security: 'danger',
};

const toneForAction = (action: any) => (ACTION_TONES as Record<string, string>)[String(action || '').split('.')[0]] || 'neutral';

const PAGE_SIZE_KEY = 'ovmanager-ui-audit-pagesize';

const TIME_RANGES = [
  { id: 'all', seconds: 0 },
  { id: '1h', seconds: 3600 },
  { id: '24h', seconds: 86400 },
  { id: '7d', seconds: 604800 },
  { id: '30d', seconds: 2592000 },
];

// Old audit rows stored RFC3339 timestamps in their messages. Show the date
// part so the detail reads like the rest of the panel.
const plainDate = (s: string) =>
  s.replace(/\b(\d{4}-\d{2}-\d{2})T\d{2}:\d{2}:\d{2}(?:\.\d+)?Z\b/g, '$1');

const parseEvent = (e: any) => {
  let parsed: any = null;
  if (typeof e?.detail === 'string') {
    try { parsed = JSON.parse(e.detail); } catch { parsed = null; }
  }
  const message = plainDate(String(
    e?.message
    || (parsed && typeof parsed.message === 'string' ? parsed.message : '')
    || (typeof e?.detail === 'string' && !parsed ? e.detail : '')
    || '—',
  ));
  const severity = String(e?.severity || parsed?.severity || 'info').toLowerCase();
  const meta = (e?.meta && typeof e.meta === 'object')
    ? e.meta
    : (parsed?.meta && typeof parsed.meta === 'object' ? parsed.meta : {});
  return { message, severity, meta };
};

const SEVERITY_ORDER = ['info', 'warning', 'error', 'critical'];
const severityClass = (s: string) => SEVERITY_ORDER.includes(s) ? s : 'info';
const severityLabel = (t: any, s: string) => t(`auditSeverity_${severityClass(s)}`, severityClass(s).replace(/^./, (c) => c.toUpperCase()));

const AUDIT_META_LABELS: Record<string, string> = {
  ip: 'IP address', user_agent: 'User agent', request_id: 'Request ID',
  role: 'Role', changes: 'Changes', max_logins: 'Max logins', days: 'Days',
  gb: 'GB', active: 'Active', path: 'Path', key: 'Key', value: 'Value',
  killed: 'Killed sessions', node_id: 'Node ID', address: 'Address', port: 'Port',
};

const metaLabel = (key: string) =>
  AUDIT_META_LABELS[key] || key.replace(/[._]/g, ' ').replace(/^./, (c) => c.toUpperCase());

const MetaValue = ({ value }: { value: any }) => {
  if (value === null || value === undefined || value === '') return <>—</>;
  if (typeof value === 'boolean') return <>{value ? 'Yes' : 'No'}</>;
  if (Array.isArray(value)) {
    if (!value.length) return <>—</>;
    return (
      <ul className="adt-meta-list-inline">
        {value.map((v, i) => <li key={i}>{typeof v === 'object' ? JSON.stringify(v) : String(v)}</li>)}
      </ul>
    );
  }
  if (typeof value === 'object') return <pre className="adt-meta-json">{JSON.stringify(value, null, 2)}</pre>;
  return <>{String(value)}</>;
};

const csvCell = (value: any) => {
  let text = String(value ?? '');
  // Spreadsheet formula injection guard for exported audit data.
  if (/^[=+\-@]/.test(text)) text = `'${text}`;
  return `"${text.replace(/"/g, '""')}"`;
};

const AuditLog = ({ hideHeader = false }: { hideHeader?: boolean } = {}) => {
  const { t, i18n } = useTranslation();
  const [events, setEvents] = useState<any[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [query, setQuery] = useState('');
  const [actorFilter, setActorFilter] = useState('all');
  const [actionFilter, setActionFilter] = useState('all');
  const [severityFilter, setSeverityFilter] = useState('all');
  const [timeFilter, setTimeFilter] = useState('all');
  const [sort, setSort] = useState<{ key: string; dir: string }>({ key: 'ts', dir: 'desc' });
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(() => { try { return Number(localStorage.getItem(PAGE_SIZE_KEY) || 25) || 25; } catch { return 25; } });
  const [detailEvent, setDetailEvent] = useState<any>(null);
  const [copied, setCopied] = useState(false);
  const [nowTs, setNowTs] = useState(0);

  const load = useCallback(async ({ background = false } = {}) => {
    if (!background) { setLoading(true); setError(''); }
    try {
      const res = await apiClient.get('/activity/', { params: { limit: 500 } });
      if (res.data.success) { setEvents(res.data.data || []); setError(''); }
      else if (!background) setError(t('failedToLoad', 'Failed to load activity.'));
    } catch (e) {
      if (background) return;
      const err = e as any;
      const detail = err.response?.data?.detail;
      if (Array.isArray(detail)) {
        setError(detail.map((d: any) => d.msg || JSON.stringify(d)).join(', '));
      } else if (typeof detail === 'object' && detail !== null) {
        setError(JSON.stringify(detail));
      } else {
        setError(detail || t('failedToLoad', 'Failed to load activity.'));
      }
    } finally {
      setLoading(false);
    }
  }, [t]);

  useEffect(() => { load(); }, [load]);

  useEffect(() => {
    const update = () => { if (!document.hidden) setNowTs(Math.floor(Date.now() / 1000)); };
    update();
    const id = setInterval(update, 30000);
    return () => clearInterval(id);
  }, []);

  const relative = useMemo(() => {
    let rtf: Intl.RelativeTimeFormat | null;
    try { rtf = new Intl.RelativeTimeFormat(i18n.language || 'en', { numeric: 'auto' }); } catch { rtf = null; }
    return (ts: any, now: number) => {
      if (!ts) return '—';
      if (!rtf || !now) return fmtRelative(new Date(Number(ts) * 1000).toISOString());
      const diff = Math.round(Number(ts) - now);
      const abs = Math.abs(diff);
      if (abs < 45) return rtf.format(0, 'second');
      if (abs < 3600) return rtf.format(Math.round(diff / 60), 'minute');
      if (abs < 86400) return rtf.format(Math.round(diff / 3600), 'hour');
      if (abs < 604800) return rtf.format(Math.round(diff / 86400), 'day');
      if (abs < 2592000) return rtf.format(Math.round(diff / 604800), 'week');
      if (abs < 31536000) return rtf.format(Math.round(diff / 2592000), 'month');
      return rtf.format(Math.round(diff / 31536000), 'year');
    };
  }, [i18n.language]);

  const actors = useMemo(() => {
    const set = new Set<string>();
    for (const e of events) set.add(e.actor || 'system');
    return [...set].sort((a, b) => a.localeCompare(b));
  }, [events]);

  const actions = useMemo(() => {
    const counts = new Map();
    for (const e of events) {
      const key = String(e.action || 'unknown');
      counts.set(key, (counts.get(key) || 0) + 1);
    }
    return [...counts.entries()].sort((a, b) => a[0].localeCompare(b[0]));
  }, [events]);

  const filtersActive = query !== '' || actorFilter !== 'all' || actionFilter !== 'all' || severityFilter !== 'all' || timeFilter !== 'all';

  const clearFilters = () => {
    setQuery('');
    setActorFilter('all');
    setActionFilter('all');
    setSeverityFilter('all');
    setTimeFilter('all');
    setPage(1);
  };

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    const range = TIME_RANGES.find((r) => r.id === timeFilter);
    const cutoff = range && range.seconds && nowTs ? nowTs - range.seconds : 0;
    return events.filter((e) => {
      if (actionFilter !== 'all' && String(e.action || '') !== actionFilter) return false;
      if (actorFilter !== 'all' && (e.actor || 'system') !== actorFilter) return false;
      const parsed = parseEvent(e);
      if (severityFilter !== 'all' && parsed.severity !== severityFilter) return false;
      if (cutoff && Number(e.ts || 0) < cutoff) return false;
      if (!q) return true;
      const hay = `${e.actor || ''} ${e.action || ''} ${e.target || ''} ${parsed.message} ${JSON.stringify(parsed.meta)}`.toLowerCase();
      return hay.includes(q);
    });
  }, [events, query, actorFilter, actionFilter, severityFilter, timeFilter, nowTs]);

  const sorted = useMemo(() => {
    const arr = [...filtered];
    const mul = sort.dir === 'desc' ? -1 : 1;
    arr.sort((a, b) => {
      let va; let vb;
      switch (sort.key) {
        case 'ts': va = Number(a.ts || 0); vb = Number(b.ts || 0); break;
        case 'actor': va = (a.actor || '').toLowerCase(); vb = (b.actor || '').toLowerCase(); break;
        case 'action': va = (a.action || '').toLowerCase(); vb = (b.action || '').toLowerCase(); break;
        case 'target': va = (a.target || '').toLowerCase(); vb = (b.target || '').toLowerCase(); break;
        case 'severity': va = parseEvent(a).severity; vb = parseEvent(b).severity; break;
        default: va = a[sort.key]; vb = b[sort.key];
      }
      if (va < vb) return -1 * mul;
      if (va > vb) return 1 * mul;
      return 0;
    });
    return arr;
  }, [filtered, sort]);

  const paged = useMemo(() => {
    const start = (page - 1) * pageSize;
    return sorted.slice(start, start + pageSize);
  }, [sorted, page, pageSize]);

  useEffect(() => {
    const totalPages = Math.max(1, Math.ceil(sorted.length / pageSize));
    if (page > totalPages) setPage(totalPages);
  }, [sorted.length, pageSize, page]);

  const onSort = useCallback((key: string) => {
    setSort((prev) => (prev.key === key ? { key, dir: prev.dir === 'asc' ? 'desc' : 'asc' } : { key, dir: key === 'ts' ? 'desc' : 'asc' }));
  }, []);

  const copyDetail = async () => {
    if (!detailEvent) return;
    const ok = await copyText(JSON.stringify(detailEvent, null, 2));
    setCopied(ok);
    setTimeout(() => setCopied(false), 1500);
  };

  const exportCsv = () => {
    const head = ['id', 'time_utc', 'actor', 'action', 'target', 'severity', 'message', 'ip', 'user_agent', 'metadata'];
    const rows = sorted.map((e) => {
      const view = parseEvent(e);
      return [
        e.id ?? '', e.ts ? new Date(e.ts * 1000).toISOString() : '', e.actor || 'system',
        e.action || '', e.target || '', view.severity, view.message,
        view.meta.ip || '', view.meta.user_agent || '', JSON.stringify(view.meta),
      ];
    });
    const csv = [head, ...rows].map((row) => row.map(csvCell).join(',')).join('\r\n');
    const blob = new Blob([`\ufeff${csv}`], { type: 'text/csv;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `ovmanager-audit-${new Date().toISOString().slice(0, 10)}.csv`;
    a.click();
    URL.revokeObjectURL(url);
  };

  const columns = useMemo(() => [
    {
      key: 'ts', label: t('th_time', 'Time'), sortable: true,
      render: (e: any) => {
        const iso = e.ts ? new Date(e.ts * 1000).toISOString() : '';
        return (
          <span className="adt-time" title={fmtDateTime(iso)}>
            <span className="adt-time-rel">{relative(e.ts, nowTs)}</span>
            <span className="adt-time-abs">{fmtDateTime(iso)}</span>
          </span>
        );
      },
    },
    {
      key: 'actor', label: t('auditColActor', 'Actor'), sortable: true,
      render: (e: any) => (
        <span className="dt-cell-main">
          <span className="dt-avatar" aria-hidden="true">{String(e.actor || 's').slice(0, 1).toUpperCase()}</span>
          <span className="dt-cell-title">{e.actor || 'system'}</span>
        </span>
      ),
    },
    {
      key: 'action', label: t('th_action', 'Action'), sortable: true,
      render: (e: any) => <Badge tone={toneForAction(e.action)}>{formatAuditAction(t, e.action) || '—'}</Badge>,
    },
    {
      key: 'target', label: t('th_target', 'Target'), sortable: true, hideOnMobile: true,
      render: (e: any) => e.target || '—',
    },
    {
      key: 'severity', label: t('auditColSeverity', 'Severity'), sortable: true,
      render: (e: any) => {
        const sev = parseEvent(e).severity;
        return <span className={`adt-sev adt-sev-${severityClass(sev)}`}>{severityLabel(t, sev)}</span>;
      },
    },
    {
      key: 'detail', label: t('th_detail', 'Detail'), hideOnMobile: true,
      render: (e: any) => (
        <button type="button" className="dt-rowlink" onClick={() => setDetailEvent(e)} title={t('viewDetails', 'View details')}>
          <span className="dt-cell-sub adt-detail">
            {parseEvent(e).message}
          </span>
        </button>
      ),
    },
  ], [t, relative, nowTs]);

  const detailView = detailEvent ? parseEvent(detailEvent) : null;
  const detailMeta = detailView
    ? Object.entries(detailView.meta).filter(([k]) => !['ip', 'user_agent', 'request_id', 'target'].includes(k))
    : [];

  return (
    <div id="audit-view" className="view adt-page">
      {!hideHeader && (
        <PageHeader
          title={t('audit', 'Audit')}
          icon={<FiActivity aria-hidden="true" />}
          subtitle={t('auditSubtitle', 'Who changed what, and when. Entries are scoped to the admins you can see.')}
          actions={(
            <Button
              variant="secondary" size="sm"
              icon={<FiRefreshCw size={14} aria-hidden="true" />}
              onClick={() => load()}
            >
              {t('refresh', 'Refresh')}
            </Button>
          )}
        />
      )}

      <div className="adt-filters">
        <label className="adt-filter adt-search">
          <span className="adt-filter-label">{t('auditSearchLabel', 'Search')}</span>
          <input
            type="search"
            className="ui-input adt-select"
            placeholder={t('auditSearch', 'Search actor, action, target, detail…')}
            value={query}
            onChange={(e) => { setQuery(e.target.value); setPage(1); }}
            aria-label={t('auditSearch', 'Search audit log')}
          />
        </label>

        <label className="adt-filter">
          <span className="adt-filter-label">{t('auditActorFilter', 'Actor')}</span>
          <select
            className="ui-input adt-select"
            value={actorFilter}
            onChange={(e) => { setActorFilter(e.target.value); setPage(1); }}
          >
            <option value="all">{t('auditAllActors', 'All actors')}</option>
            {actors.map((a) => <option key={a} value={a}>{a}</option>)}
          </select>
        </label>

        <label className="adt-filter">
          <span className="adt-filter-label">{t('auditActionFilter', 'Action')}</span>
          <select
            className="ui-input adt-select"
            value={actionFilter}
            onChange={(e) => { setActionFilter(e.target.value); setPage(1); }}
          >
            <option value="all">{t('auditAllActions', 'All actions')}</option>
            {actions.map(([action, count]) => (
              <option key={action} value={action}>{formatAuditAction(t, action)} ({count})</option>
            ))}
          </select>
        </label>

        <label className="adt-filter">
          <span className="adt-filter-label">{t('auditColSeverity', 'Severity')}</span>
          <select
            className="ui-input adt-select"
            value={severityFilter}
            onChange={(e) => { setSeverityFilter(e.target.value); setPage(1); }}
          >
            <option value="all">{t('auditAllSeverities', 'All severities')}</option>
            {SEVERITY_ORDER.map((sev) => (
              <option key={sev} value={sev}>{severityLabel(t, sev)}</option>
            ))}
          </select>
        </label>

        <label className="adt-filter">
          <span className="adt-filter-label">{t('auditTimeFilter', 'Time range')}</span>
          <select
            className="ui-input adt-select"
            value={timeFilter}
            onChange={(e) => { setTimeFilter(e.target.value); setPage(1); }}
          >
            {TIME_RANGES.map((r) => (
              <option key={r.id} value={r.id}>
                {t(`auditTime_${r.id}`, ({
                  all: 'All time', '1h': 'Last hour', '24h': 'Last 24 hours', '7d': 'Last 7 days', '30d': 'Last 30 days',
                } as Record<string, string>)[r.id])}
              </option>
            ))}
          </select>
        </label>

        <div className="results-meta" aria-live="polite">
          <FiFilter aria-hidden="true" />
          <strong>{filtered.length}</strong> {t('results', 'results')}
          {filtersActive && (
            <button type="button" className="toolbar-clear" onClick={clearFilters}>
              {t('clear', 'Clear')}
            </button>
          )}
          <Button
            variant="secondary" size="sm"
            icon={<FiDownload size={14} aria-hidden="true" />}
            onClick={exportCsv}
            disabled={sorted.length === 0}
          >
            {t('auditExportCsv', 'Export CSV')}
          </Button>
          {hideHeader && (
            <Button
              variant="secondary" size="sm"
              icon={<FiRefreshCw size={14} aria-hidden="true" />}
              onClick={() => load()}
            >
              {t('refresh', 'Refresh')}
            </Button>
          )}
        </div>
      </div>

      {loading ? (
        <DataTable columns={columns} rows={[]} loading />
      ) : error ? (
        <ErrorState title={t('error', 'Error')} message={error} onRetry={() => load()} retryLabel={t('retry', 'Retry')} />
      ) : events.length === 0 ? (
        <EmptyState
          title={t('noActivity', 'No activity recorded yet')}
          description={t('activityWillAppear', 'User and node changes will appear here as they happen.')}
        />
      ) : filtered.length === 0 ? (
        <EmptyState
          title={t('noMatchesEntries', 'No matching entries')}
          description={t('noMatchesBody', 'Try a different search term or clear the active filter.')}
          actionLabel={t('clearFilters', 'Clear filters')}
          onAction={clearFilters}
        />
      ) : (
        <DataTable
          columns={columns}
          rows={paged}
          rowKey={(r) => String(r.id ?? `${r.ts}-${r.actor}-${r.action}`)}
          sortKey={sort.key}
          sortDir={sort.dir}
          onSort={onSort}
          page={page}
          pageSize={pageSize}
          total={sorted.length}
          onPageChange={setPage}
          onPageSizeChange={(n) => { setPageSize(n); try { localStorage.setItem(PAGE_SIZE_KEY, String(n)); } catch { /* blocked storage */ } setPage(1); }}
          caption={t('navAudit', 'Logs')}
          onRowClick={(row: any) => setDetailEvent(row)}
        />
      )}

      <Modal isOpen={!!detailEvent} onClose={() => setDetailEvent(null)} title={t('auditEventDetail', 'Event detail')} size="medium">
        {detailEvent && detailView && (
          <div className="adt-event">
            <div className="adt-event-head">
              <span className={`adt-sev adt-sev-${severityClass(detailView.severity)}`}>{severityLabel(t, detailView.severity)}</span>
              <span className="adt-event-id">#{detailEvent.id ?? '—'}</span>
            </div>

            <div className="udetail-grid">
              <div className="udetail-cell"><div><span className="ud-k">{t('auditColTime', 'Time')}</span><strong>{detailEvent.ts ? fmtDateTime(new Date(detailEvent.ts * 1000).toISOString()) : '—'}</strong><span className="adt-event-sub">{detailEvent.ts ? relative(detailEvent.ts, nowTs) : ''}</span></div></div>
              <div className="udetail-cell"><div><span className="ud-k">{t('auditColActor', 'Actor')}</span><strong>{detailEvent.actor || 'system'}</strong></div></div>
              <div className="udetail-cell"><div><span className="ud-k">{t('th_action', 'Action')}</span><strong>{formatAuditAction(t, detailEvent.action)}</strong></div></div>
              <div className="udetail-cell"><div><span className="ud-k">{t('th_target', 'Target')}</span><strong>{detailEvent.target || '—'}</strong></div></div>
            </div>

            <section className="adt-section">
              <h4>{t('auditMessage', 'Message')}</h4>
              <p className="adt-message">{detailView.message}</p>
            </section>

            {(detailView.meta.ip || detailView.meta.user_agent || detailView.meta.request_id) && (
              <section className="adt-section">
                <h4>{t('auditSource', 'Source')}</h4>
                <dl className="adt-meta-list">
                  {detailView.meta.ip && <div><dt>{t('auditIp', 'IP address')}</dt><dd>{String(detailView.meta.ip)}</dd></div>}
                  {detailView.meta.user_agent && <div><dt>{t('auditUserAgent', 'User agent')}</dt><dd>{String(detailView.meta.user_agent)}</dd></div>}
                  {detailView.meta.request_id && <div><dt>Request ID</dt><dd>{String(detailView.meta.request_id)}</dd></div>}
                </dl>
              </section>
            )}

            {detailMeta.length > 0 && (
              <section className="adt-section">
                <h4>{t('auditMetadata', 'Metadata')}</h4>
                <dl className="adt-meta-list">
                  {detailMeta.map(([key, value]) => (
                    <div key={key}>
                      <dt>{metaLabel(key)}</dt>
                      <dd><MetaValue value={value} /></dd>
                    </div>
                  ))}
                </dl>
              </section>
            )}

            <details className="adt-raw">
              <summary>{t('auditRawEvent', 'Raw event')}</summary>
              <div className="adt-raw-body">
                <pre>{JSON.stringify(detailEvent, null, 2)}</pre>
                <button type="button" className="code-copy" onClick={copyDetail} aria-label={t('copyLink', 'Copy')}>
                  {copied ? <FiCheck /> : <FiCopy />}
                </button>
              </div>
            </details>
          </div>
        )}
      </Modal>
    </div>
  );
};

export default AuditLog;
