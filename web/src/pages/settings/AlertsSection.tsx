// Copyright (c) 2026 anonysec
// SPDX-License-Identifier: MIT

import { useState, useEffect, useCallback } from 'react';
import { useTranslation } from 'react-i18next';
import { readPrefs, writePref } from '../../utils/notifPrefs';
import { errorMessageOf } from '../../utils/errorMessage';
import apiClient from '../../services/api';
import { useToast } from '../../context/ToastContext';
import { Link } from 'react-router-dom';
import { FiBell, FiAlertTriangle, FiSend, FiShield } from 'react-icons/fi';
import { Card, Stat } from './shared';
import { Button } from '../../components/ui';
import ErrorState from '../../components/ui/ErrorState';

/* ═══════════════════════════════════════════════════════
   ALERTS & DASHBOARD — which alerts to surface + refresh
   Local prefs live in localStorage; the Telegram toggles
   and the D2 thresholds are server-side flags on the
   Settings row.
═══════════════════════════════════════════════════════ */

type Thresholds = {
  alert_usage_pct: string;
  alert_cpu_pct: string;
  alert_tls_source: string;
  alert_tls_total: string;
};

const DEFAULT_THRESHOLDS: Thresholds = {
  alert_usage_pct: '80',
  alert_cpu_pct: '85',
  alert_tls_source: '20',
  alert_tls_total: '50',
};

const apiMsg = (e: any, fallback: string) => errorMessageOf(e, fallback);

const AlertsSection = () => {
  const { t } = useTranslation();
  const { addToast } = useToast();
  const [prefs, setPrefs] = useState<Record<string, boolean>>(readPrefs);
  const [telegram, setTelegram] = useState<Record<string, boolean>>({
    notify_expiry: true,
    notify_node_down: true,
    alert_usage_enabled: true,
    alert_cpu_enabled: true,
  });
  const [thresholds, setThresholds] = useState<Thresholds>(DEFAULT_THRESHOLDS);
  const [telegramReady, setTelegramReady] = useState(false);
  const [loadError, setLoadError] = useState(false);
  const [savingThresholds, setSavingThresholds] = useState(false);
  const [security, setSecurity] = useState<any>(null);

  const load = useCallback(async () => {
    setLoadError(false);
    try {
      const res = await apiClient.get('/settings');
      const data = res?.data?.data || {};
      setTelegram({
        notify_expiry: data.notify_expiry !== false,
        notify_node_down: data.notify_node_down !== false,
        alert_usage_enabled: data.alert_usage_enabled !== false,
        alert_cpu_enabled: data.alert_cpu_enabled !== false,
      });
      setThresholds({
        alert_usage_pct: String(data.alert_usage_pct ?? 80),
        alert_cpu_pct: String(data.alert_cpu_pct ?? 85),
        alert_tls_source: String(data.alert_tls_source ?? 20),
        alert_tls_total: String(data.alert_tls_total ?? 50),
      });
    } catch {
      setLoadError(true);
    } finally {
      setTelegramReady(true);
    }
  }, []);

  useEffect(() => { load(); }, [load]);

  useEffect(() => {
    let cancelled = false;
    apiClient.get('/security/summary?hours=8')
      .then((res) => { if (!cancelled) setSecurity(res?.data?.data || null); })
      .catch(() => { /* non-owner or transient: keep the status card hidden */ });
    return () => { cancelled = true; };
  }, []);

  const toggle = (key: string, value: boolean) => {
    writePref(key, value);
    setPrefs(readPrefs());
  };

  const toggleTelegram = async (key: string, value: boolean) => {
    const previous = telegram;
    setTelegram((current) => ({ ...current, [key]: value }));
    try {
      const res = await apiClient.put('/settings/bot', { [key]: value });
      if (res?.data?.success === false) throw new Error(res.data.msg || 'save failed');
    } catch {
      setTelegram(previous);
      addToast(t('error', 'Failed'), 'error');
    }
  };

  const setThreshold = (key: keyof Thresholds, value: string) => {
    setThresholds((current) => ({ ...current, [key]: value }));
  };

  const saveThresholds = async () => {
    const payload = {
      alert_usage_pct: Number(thresholds.alert_usage_pct),
      alert_cpu_pct: Number(thresholds.alert_cpu_pct),
      alert_tls_source: Number(thresholds.alert_tls_source),
      alert_tls_total: Number(thresholds.alert_tls_total),
    };
    if (Object.values(payload).some((v) => !Number.isFinite(v))) {
      addToast(t('thresholdsInvalid', 'Thresholds must be numbers'), 'error');
      return;
    }
    setSavingThresholds(true);
    try {
      const res = await apiClient.put('/settings/bot', payload);
      if (res?.data?.success === false) throw new Error(res.data.msg || 'save failed');
      addToast(t('saved', 'Saved.'), 'success');
    } catch (e) {
      addToast(apiMsg(e, t('error', 'Error')), 'error');
    } finally {
      setSavingThresholds(false);
    }
  };

  const ALERTS = [
    { key: 'nodeDown', label: t('alertNodeDown', 'Node offline / unreachable'), icon: FiAlertTriangle },
    { key: 'authErrors', label: t('alertAuthErrors', 'Authentication errors'), icon: FiAlertTriangle },
    { key: 'quota', label: t('alertQuota', 'Quota warnings (80%+)'), icon: FiAlertTriangle },
    { key: 'tlsProbes', label: t('alertTlsProbes', 'TLS handshake failure bursts'), icon: FiShield },
  ];

  const TELEGRAM_ALERTS = [
    { key: 'notify_expiry', label: t('notifyExpiry', 'Expiry reminders to linked users') },
    { key: 'notify_node_down', label: t('notifyNodeDown', 'Node goes down or comes back') },
    { key: 'alert_usage_enabled', label: t('alertUsageToggle', 'Quota usage % warnings') },
    { key: 'alert_cpu_enabled', label: t('alertCpuToggle', 'Node CPU % warnings') },
  ];

  const THRESHOLDS: Array<{ key: keyof Thresholds; label: string; min: number; max: number }> = [
    { key: 'alert_usage_pct', label: t('thresholdUsagePct', "Warn at {{n}}% of a user's quota", { n: thresholds.alert_usage_pct }), min: 1, max: 100 },
    { key: 'alert_cpu_pct', label: t('thresholdCpuPct', 'Warn at {{n}}% node CPU', { n: thresholds.alert_cpu_pct }), min: 1, max: 100 },
    { key: 'alert_tls_source', label: t('thresholdTlsSource', 'Warn at {{n}} TLS failures from one source (5 min)', { n: thresholds.alert_tls_source }), min: 1, max: 1000 },
    { key: 'alert_tls_total', label: t('thresholdTlsTotal', 'Warn at {{n}} TLS failures total (5 min)', { n: thresholds.alert_tls_total }), min: 1, max: 5000 },
  ];

  if (loadError) return <ErrorState title={t('settingsLoadError', 'Failed to load settings')} message={t('settingsLoadErrorDetail', 'Could not reach the server.')} onRetry={load} retryLabel={t('retry', 'Retry')} />;

  return (
    <div className="sp-cards">
      {security && (
        <Card title={t('alertsCurrentStatus', 'Current security status (8h)')} icon={FiShield}>
          <div className="sp-stats-grid">
            <Stat label={t('secPanelAuth', 'Panel sign-in failures')} value={security.panel_auth_failures ?? 0} tone={(security.panel_auth_failures ?? 0) > 0 ? 'danger' : null} />
            <Stat label={t('secTunnelAuth', 'Tunnel auth failures')} value={security.tunnel_auth_failures ?? 0} tone={(security.tunnel_auth_failures ?? 0) > 0 ? 'danger' : null} />
            <Stat label={t('secTlsFailures', 'TLS failures')} value={security.tls_failures ?? 0} tone={(security.tls_failures ?? 0) > 0 ? 'warn' : null} />
            <Stat label={t('policyRejects', 'Blocked by policy')} value={security.policy_rejects ?? 0} tone={(security.policy_rejects ?? 0) > 0 ? 'warn' : null} />
          </div>
          <p className="sp-hint sp-mt-12">{t('alertsSecurityHint', 'Panel sign-ins and tunnel authentication are counted separately. These values feed the bell and the dashboard alerts.')}</p>
          <Link className="sp-link sp-mt-12" to="/settings?tab=logs&logtab=security">{t('alertsOpenSecurity', 'Open security logs')}</Link>
        </Card>
      )}

      <Card title={t('alertsCard', 'Alert Types')} icon={FiBell}>
        <p className="sp-hint sp-mb-12">{t('alertsDesc', 'Choose which alerts appear in the topbar bell and the dashboard strip.')}</p>
        <div className="sp-alert-list">
          {ALERTS.map((item) => (
            <label key={item.key} className="sp-alert-row">
              <span className="sp-alert-label"><item.icon size={14} aria-hidden="true" /> {item.label}</span>
              <span className="sp-toggle">
                <input type="checkbox" checked={prefs[item.key] !== false} onChange={(e) => toggle(item.key, e.target.checked)} />
                <span className="sp-toggle-track"><span className="sp-toggle-thumb" /></span>
              </span>
            </label>
          ))}
        </div>
      </Card>

      <Card title={t('notifyTelegramCard', 'Telegram alerts')} icon={FiSend}>
        <p className="sp-hint sp-mb-12">{t('notifyTelegramDesc', 'One daily Telegram summary of users expiring soon or out of traffic, plus an instant alert when a node goes down or comes back. Uses the bot token and first chat ID from the Telegram section.')}</p>
        <div className="sp-alert-list">
          {TELEGRAM_ALERTS.map((item) => (
            <label key={item.key} className="sp-alert-row">
              <span className="sp-alert-label">{item.label}</span>
              <span className="sp-toggle">
                <input
                  type="checkbox"
                  checked={telegram[item.key] !== false}
                  disabled={!telegramReady}
                  onChange={(e) => toggleTelegram(item.key, e.target.checked)}
                />
                <span className="sp-toggle-track"><span className="sp-toggle-thumb" /></span>
              </span>
            </label>
          ))}
        </div>
      </Card>

      <Card title={t('thresholdsCard', 'Thresholds')} icon={FiAlertTriangle}>
        <p className="sp-hint sp-mb-12">{t('thresholdsDesc', 'Quota and CPU thresholds trigger one Telegram alert; TLS thresholds drive the topbar bell.')}</p>
        <div className="sp-alert-list">
          {THRESHOLDS.map((item) => (
            <label key={item.key} className="sp-alert-row" htmlFor={`th-${item.key}`}>
              <span className="sp-alert-label">{item.label}</span>
              <input
                id={`th-${item.key}`}
                type="number"
                min={item.min}
                max={item.max}
                value={thresholds[item.key]}
                disabled={!telegramReady}
                onChange={(e) => setThreshold(item.key, e.target.value)}
                className="sp-input sp-threshold-input"
              />
            </label>
          ))}
        </div>
        <div className="sp-btn-group sp-mt-20">
          <Button size="sm" variant="primary" loading={savingThresholds} onClick={saveThresholds} disabled={!telegramReady}>
            {t('saveThresholds', 'Save thresholds')}
          </Button>
        </div>
      </Card>
    </div>
  );
};

export default AlertsSection;
