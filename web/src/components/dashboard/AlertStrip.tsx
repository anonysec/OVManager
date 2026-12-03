// Copyright (c) 2026 anonysec
// SPDX-License-Identifier: MIT


import { useEffect, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import { FiAlertOctagon, FiAlertTriangle, FiCheckCircle, FiChevronDown, FiInfo, FiX } from 'react-icons/fi';
import { fmtDateTime } from '../../utils/time';
import { ALERTS_DISMISSED_EVENT, clearDismissedAlerts, dismissAlerts, readDismissedAlerts } from '../../utils/alertDismiss';

type AlertItem = {
  id: string;
  title: string;
  level?: string;
  link?: string;
  detail?: string;
};

type GroupKey = 'error' | 'warning' | 'info';

const GROUPS: Array<{ key: GroupKey; labelKey: string; fallback: string }> = [
  { key: 'error', labelKey: 'alertErrors', fallback: 'Errors' },
  { key: 'warning', labelKey: 'alertWarnings', fallback: 'Warnings' },
  { key: 'info', labelKey: 'alertInfo', fallback: 'Info' },
];

const groupOf = (level?: string): GroupKey => {
  const l = (level || 'warning').toLowerCase();
  if (l === 'danger' || l === 'error') return 'error';
  if (l === 'info') return 'info';
  return 'warning';
};

const SNOOZE_MS = 60 * 60 * 1000;
// Keep the expanded rail scannable; the rest stay one click away.
const ROW_CAP = 5;

export default function AlertStrip({ items, onClear }: { items?: AlertItem[] | null; onClear?: (() => void) | null }) {
  const navigate = useNavigate();
  const { t } = useTranslation();
  const [expanded, setExpanded] = useState<Set<GroupKey>>(new Set());
  const [showAll, setShowAll] = useState<Set<GroupKey>>(new Set());
  const snoozeTimers = useRef<ReturnType<typeof setTimeout>[]>([]);
  const [dismissed, setDismissed] = useState<Set<string>>(readDismissedAlerts);
  const [snoozed, setSnoozed] = useState<Set<string>>(new Set());
  const [seen, setSeen] = useState<Record<string, number>>({});

  useEffect(() => {
    setSeen((prev) => {
      const next = { ...prev };
      let changed = false;
      for (const it of items || []) {
        if (next[it.id] == null) {
          next[it.id] = Date.now();
          changed = true;
        }
      }
      return changed ? next : prev;
    });
  }, [items]);

  useEffect(() => () => {
    for (const t of snoozeTimers.current) clearTimeout(t);
    snoozeTimers.current = [];
  }, []);

  // The bell can dismiss the same alert; keep both surfaces in step.
  useEffect(() => {
    const sync = () => setDismissed(readDismissedAlerts());
    window.addEventListener(ALERTS_DISMISSED_EVENT, sync);
    return () => window.removeEventListener(ALERTS_DISMISSED_EVENT, sync);
  }, []);

  const all = items || [];
  const visible = all.filter((it) => !dismissed.has(it.id) && !snoozed.has(it.id));

  if (visible.length === 0) {
    // Dismissed is not fixed. Say so, or the next operator reads "All clear"
    // while quotas are still exhausted.
    if (all.length > 0) {
      return (
        <div className="ds-alerts ds-alerts--clear" role="status" aria-live="polite">
          <span className="ds-alerts-icon" aria-hidden="true"><FiInfo /></span>
          <span className="ds-alerts-text">
            {t('alertsHiddenSession', '{{count}} alerts hidden for this session', { count: all.length })}
          </span>
          <button
            type="button"
            className="ds-alerts-more"
            onClick={() => { setDismissed(clearDismissedAlerts()); setSnoozed(new Set()); }}
          >
            {t('showAlerts', 'Show')}
          </button>
        </div>
      );
    }
    return (
      <div className="ds-alerts ds-alerts--clear" role="status" aria-live="polite">
        <span className="ds-alerts-icon" aria-hidden="true"><FiCheckCircle /></span>
        <span className="ds-alerts-text">
          {t('allSystemsClear', 'All systems clear')}
        </span>
      </div>
    );
  }

  const grouped: Record<GroupKey, AlertItem[]> = { error: [], warning: [], info: [] };
  for (const it of visible) grouped[groupOf(it.level)].push(it);

  const toggle = (key: GroupKey) => {
    setExpanded((prev) => {
      const next = new Set(prev);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });
  };

  const remember = (ids: string[]) => {
    setDismissed(dismissAlerts(ids));
  };

  const dismiss = (id: string) => remember([id]);

  const dismissGroup = (key: GroupKey) => {
    remember(grouped[key].map((it) => it.id));
  };

  const snooze = (id: string) => {
    setSnoozed((prev) => new Set(prev).add(id));
    const timer = window.setTimeout(() => {
      setSnoozed((prev) => {
        const next = new Set(prev);
        next.delete(id);
        return next;
      });
    }, SNOOZE_MS);
    snoozeTimers.current.push(timer);
  };

  const dismissAll = () => {
    remember(visible.map((it) => it.id));
    if (onClear) onClear();
  };

  const icons: Record<GroupKey, typeof FiInfo> = {
    error: FiAlertOctagon,
    warning: FiAlertTriangle,
    info: FiInfo,
  };

  return (
    <div
      className="ds-alerts ds-alerts--has-items"
      role="status"
      aria-live="polite"
      aria-label={`${t('attentionRequired', 'Attention required')}: ${visible.map((n) => n.title).join('. ')}`}
    >
      <div className="ds-alerts-groups">
        {GROUPS.map(({ key, labelKey, fallback }) => {
          const list = grouped[key];
          if (list.length === 0) return null;
          const isOpen = expanded.has(key);
          const Icon = icons[key];
          const first = list[0];
          return (
            <section key={key} className={`ds-alert-group ds-alert-group--${key}`}>
              <div className="ds-alert-group-head">
                <button
                  type="button"
                  className="ds-alert-group-toggle"
                  aria-expanded={isOpen}
                  aria-label={isOpen ? t('collapseAlerts', 'Collapse') : t('expandAlerts', 'Expand')}
                  onClick={() => toggle(key)}
                >
                  <span className={`ds-alert-badge ds-alert-badge--${key}`}>{list.length}</span>
                  <Icon className="ds-alert-group-icon" aria-hidden="true" />
                  <span className="ds-alert-group-label">{t(labelKey, fallback)}</span>
                  <FiChevronDown className={`ds-alert-chevron${isOpen ? ' is-open' : ''}`} aria-hidden="true" />
                </button>
                <button
                  type="button"
                  className="ds-alert-group-msg"
                  onClick={() => first.link && navigate(first.link)}
                  disabled={!first.link}
                  title={first.detail || first.title}
                >
                  {first.title}
                </button>
                <button
                  type="button"
                  className="ds-alert-group-dismiss"
                  aria-label={t('dismissGroupAlerts', 'Dismiss {{group}} alerts', { group: t(labelKey, fallback) })}
                  title={t('dismissGroupAlerts', 'Dismiss {{group}} alerts', { group: t(labelKey, fallback) })}
                  onClick={() => dismissGroup(key)}
                >
                  <FiX aria-hidden="true" />
                </button>
              </div>
              {isOpen && (
                <ul className="ds-alert-group-body">
                  {(showAll.has(key) ? list : list.slice(0, ROW_CAP)).map((n) => (
                    <li key={n.id} className="ds-alert-row">
                      <span className="ds-alert-row-time">
                        {seen[n.id] ? fmtDateTime(new Date(seen[n.id]).toISOString()) : t('notAvailable', '—')}
                      </span>
                      <button
                        type="button"
                        className="ds-alert-row-title"
                        onClick={() => n.link && navigate(n.link)}
                        disabled={!n.link}
                        title={n.detail || n.title}
                      >
                        {n.title}
                      </button>
                      <span className="ds-alert-row-actions">
                        <button type="button" className="ds-alert-action" onClick={() => dismiss(n.id)}>
                          {t('dismiss', 'Dismiss')}
                        </button>
                        <button type="button" className="ds-alert-action" onClick={() => snooze(n.id)}>
                          {t('snooze1h', 'Snooze 1h')}
                        </button>
                      </span>
                    </li>
                  ))}
                  {list.length > ROW_CAP && !showAll.has(key) && (
                    <li className="ds-alert-row ds-alert-row--more">
                      <button
                        type="button"
                        className="ds-alert-action"
                        onClick={() => setShowAll((prev) => new Set(prev).add(key))}
                      >
                        {t('showMoreAlerts', '+{{count}} more', { count: list.length - ROW_CAP })}
                      </button>
                    </li>
                  )}
                </ul>
              )}
            </section>
          );
        })}
      </div>
      <button type="button" className="ds-alerts-more" onClick={dismissAll}>
        {t('dismissAll', 'Dismiss all')}
      </button>
    </div>
  );
}
