// Copyright (c) 2026 anonysec
// SPDX-License-Identifier: MIT

import { useEffect, useMemo, useState, useCallback } from 'react';
import { useSearchParams } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import { useLive } from '../context/LiveContext';
import { useAuth } from '../context/AuthContext';

import apiClient from '../services/api';
import { setDisplayTimezone } from '../utils/displayTimezone';
import { FiSettings } from 'react-icons/fi';
import { PageHeader, Tabs } from '../components/ui';
import { SectionHeader } from './settings/shared';
import DisplaySection from './settings/DisplaySection';
import AppearanceSection from './settings/AppearanceSection';
import AlertsSection from './settings/AlertsSection';
import GeneralSection from './settings/GeneralSection';
import SystemSection from './settings/SystemSection';
import BackupSection from './settings/BackupSection';
import TelegramSection from './settings/TelegramSection';
import Logs from './Logs';
import './Settings.css';
import './SettingsPage.css';

/* Five tabs, ordered by how often a VPN admin reaches for them:
   1. Panel          — how the panel and subscriptions are reached. The options
                       you set once and come back to when onboarding.
   2. Notifications  — Telegram bot and which alerts fire.
   3. Backup & system — backups, updates and maintenance.
   4. Interface      — theme, accent, language, motion and display.
   5. Logs           — system journal, audit and security events. */
type SettingsSection = {
  id: string;
  tab: string;
  labelKey: string;
  label: string;
  descKey: string;
  desc: string;
  Component: any;
  shared?: boolean;
  bare?: boolean;
};

const LogsSettings = () => <Logs embedded />;

const SECTIONS: SettingsSection[] = [
  { id: 'general',    tab: 'panel',         labelKey: 'settingsGeneral',    label: 'General',    descKey: 'settingsGeneralDesc',    desc: 'Panel URL path and subscription link prefix', Component: GeneralSection, shared: true },
  { id: 'telegram',   tab: 'notifications', labelKey: 'settingsTelegram',   label: 'Telegram',   descKey: 'settingsTelegramDesc',   desc: 'Bot token, primary chat and admin IDs', Component: TelegramSection, shared: true },
  { id: 'alerts',     tab: 'notifications', labelKey: 'settingsAlerts',     label: 'Alerts',     descKey: 'settingsAlertsDesc',     desc: 'Which alerts to show and how often to refresh', Component: AlertsSection },
  { id: 'backup',     tab: 'maintenance',   labelKey: 'settingsBackup',     label: 'Backup',     descKey: 'settingsBackupDesc',     desc: 'Create, download and restore the database', Component: BackupSection },
  { id: 'system',     tab: 'maintenance',   labelKey: 'settingsSystem',     label: 'System',     descKey: 'settingsSystemDesc',     desc: 'Server info and maintenance actions', Component: SystemSection, shared: true },
  { id: 'appearance', tab: 'interface',     labelKey: 'settingsAppearance', label: 'Appearance', descKey: 'settingsAppearanceDesc', desc: 'Theme, accent, language and motion', Component: AppearanceSection },
  { id: 'display',    tab: 'interface',     labelKey: 'settingsDisplay',    label: 'Display',    descKey: 'settingsDisplayDesc',    desc: 'Timezone used for all date and time displays', Component: DisplaySection, shared: true },
  { id: 'logs',       tab: 'logs',          labelKey: 'navLogs',            label: 'Logs',       descKey: 'settingsLogsDesc',       desc: 'System, audit and security events', Component: LogsSettings, bare: true },
];

const TABS = [
  { id: 'panel',         labelKey: 'settingsTabPanel',         label: 'Panel' },
  { id: 'notifications', labelKey: 'settingsTabNotifications', label: 'Notifications' },
  { id: 'maintenance',   labelKey: 'settingsTabMaintenance',   label: 'Backup & system' },
  { id: 'interface',     labelKey: 'settingsTabInterface',     label: 'Interface' },
  { id: 'logs',          labelKey: 'navLogs',                  label: 'Logs' },
] as const;

const Settings = () => {
  const { t } = useTranslation();
  const { refreshTick } = useLive();
  const { userRole } = useAuth();
  const isAdmin = Boolean(userRole);
  const [shared, setShared] = useState<{ data: any; loading: boolean; error: boolean }>({ data: null, loading: true, error: false });
  const [editing, setEditing] = useState(false);
  const reloadShared = useCallback(async () => {
    try {
      setShared((s) => ({ ...s, loading: s.data == null, error: false }));
      const res = await apiClient.get('/settings');
      setShared((s) => ({ ...s, data: res.data?.data || {}, loading: false, error: false }));
      if (res.data?.data?.timezone) setDisplayTimezone(res.data.data.timezone);
    } catch {
      setShared((s) => ({ ...s, loading: false, error: true }));
    }
  }, []);
  const sharedWithReload = useMemo(() => ({ ...shared, reload: reloadShared }), [shared, reloadShared]);

  useEffect(() => {
    if (isAdmin) {
      if (editing) { setShared((s) => ({ ...s, loading: false })); return; }
      reloadShared();
    } else setShared({ data: {}, loading: false, error: false });
  }, [reloadShared, refreshTick, isAdmin, editing]);

  const activeSections = useMemo(
    () => (isAdmin ? SECTIONS : SECTIONS.filter((s) => s.id === 'alerts' || s.id === 'appearance')),
    [isAdmin],
  );

  // Hide a tab when the signed-in role has no sections in it.
  const visibleTabs = useMemo(
    () => TABS.filter((tab) => activeSections.some((s) => s.tab === tab.id)),
    [activeSections],
  );
  const [searchParams, setSearchParams] = useSearchParams();
  const [tabId, setTabId] = useState<string>(() => searchParams.get('tab') || TABS[0].id);
  const currentTab = visibleTabs.find((tab) => tab.id === tabId) ?? visibleTabs[0];

  useEffect(() => {
    const requested = searchParams.get('tab');
    if (requested && visibleTabs.some((tab) => tab.id === requested)) {
      if (requested !== tabId) setTabId(requested);
      return;
    }
    if (!visibleTabs.some((tab) => tab.id === tabId)) {
      setTabId(visibleTabs[0]?.id ?? TABS[0].id);
    }
  }, [searchParams, visibleTabs, tabId]);

  useEffect(() => {
    const requested = searchParams.get('section');
    if (!requested) return;
    const el = document.getElementById(`sp-section-${requested}`);
    if (!el) return;
    const id = requestAnimationFrame(() => el.scrollIntoView({ behavior: 'smooth', block: 'start' }));
    return () => cancelAnimationFrame(id);
  }, [searchParams, tabId]);

  const changeTab = useCallback((next: string) => {
    setTabId(next);
    const params = new URLSearchParams(searchParams);
    params.set('tab', next);
    setSearchParams(params, { replace: true });
  }, [searchParams, setSearchParams]);
  const sections = activeSections.filter((s) => s.tab === currentTab?.id);

  return (
    <div className="sp-page">
      <PageHeader
        title={t('navSettings', 'Settings')}
        icon={<FiSettings aria-hidden="true" />}
        subtitle={t('settingsSubtitle', 'All panel settings in one place.')}
      />

      <Tabs
        className="sp-tabs"
        ariaLabel={t('settingsNavigation', 'Settings sections')}
        value={currentTab?.id}
        onChange={changeTab}
        tabs={visibleTabs.map((tab) => ({ id: tab.id, label: t(tab.labelKey, tab.label) }))}
      />

      <div
        className="sp-content"
        role="tabpanel"
        aria-labelledby={currentTab ? `tab-${currentTab.id}` : undefined}
      >
        {sections.map((s) => (
          <section
            key={s.id}
            id={`sp-section-${s.id}`}
            className="sp-block"
            aria-labelledby={s.bare ? undefined : `sp-heading-${s.id}`}
            aria-label={s.bare ? t(s.labelKey, s.label) : undefined}
          >
            {s.bare ? (
              <s.Component />
            ) : (
              <>
                <SectionHeader
                  headingId={`sp-heading-${s.id}`}
                  label={t(s.labelKey, s.label)}
                  description={t(s.descKey, s.desc)}
                />
                <s.Component {...(s.shared ? { shared: sharedWithReload, onEditingChange: setEditing } : {})} />
              </>
            )}
          </section>
        ))}
      </div>
    </div>
  );
};

export default Settings;
