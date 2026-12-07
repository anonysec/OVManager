import './AppearanceSection.css';
// Copyright (c) 2026 anonysec
// SPDX-License-Identifier: MIT

import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import { useTheme } from '../../context/ThemeContext';
import { getUiPref, setUiPref } from '../../utils/uiPrefs';
import { loadLanguage, SUPPORTED_LANGS, LANG_LABELS } from '../../i18n';
import { FiSun, FiMoon, FiMonitor, FiGlobe, FiDownload, FiDroplet, FiSliders, FiRotateCcw } from 'react-icons/fi';
import apiClient from '../../services/api';
import { Card } from './shared';

/* ═══════════════════════════════════════════════════════
   APPEARANCE — theme, accent, language, motion (front-end only)
═══════════════════════════════════════════════════════ */
interface InstallPromptEvent extends Event {
  prompt: () => void;
  userChoice: Promise<unknown>;
}

const AppearanceSection = () => {
  const { t, i18n } = useTranslation();
  const { theme, setTheme } = useTheme() as unknown as { theme: string; setTheme: (id: string) => void };
  const [lang, setLang] = useState<string>(i18n.language || 'en');

  const THEMES = [
    { id: 'light', label: t('lightTheme', 'Light'), icon: FiSun },
    { id: 'dark', label: t('darkTheme', 'Dark'), icon: FiMoon },
    { id: 'system', label: t('systemTheme', 'System'), icon: FiMonitor },
  ];

  const changeLanguage = (id: string) => {
    void loadLanguage(id);
    setLang(id);
  };

  const ACCENTS = [
    { id: '', label: t('accentDefault', 'Default'), dot: '#ff6a1a' },
    { id: 'indigo', label: t('accent_indigo', 'Indigo'), dot: '#4f6ef7' },
    { id: 'emerald', label: t('accent_emerald', 'Emerald'), dot: '#10a37f' },
  ];
  const [accent, setAccent] = useState<string>(() => getUiPref('accent', '') ?? '');
  const chooseAccent = (id: string) => {
    setAccent(id);
    setUiPref('accent', id);
    if (id) document.documentElement.dataset.accent = id;
    else delete document.documentElement.dataset.accent;
  };

  const [reduceMotion, setReduceMotion] = useState(() => getUiPref('reduceMotion', 'false') === 'true');
  const toggleReduceMotion = () => {
    const next = !reduceMotion;
    setReduceMotion(next);
    setUiPref('reduceMotion', next);
    document.documentElement.dataset.reduceMotion = next ? 'true' : 'false';
  };

  const resetAppearance = () => {
    setTheme('system');
    chooseAccent('');
    setReduceMotion(false);
    setUiPref('reduceMotion', false);
    document.documentElement.dataset.reduceMotion = 'false';
  };

  const [installEvent, setInstallEvent] = useState<InstallPromptEvent | null>(null);
  const [installHint, setInstallHint] = useState(true);
  const [installed, setInstalled] = useState(
    () =>
      window.matchMedia?.('(display-mode: standalone)').matches === true ||
      (window.navigator as any).standalone === true,
  );

  useEffect(() => {
    const onBeforeInstall = (e: Event) => {
      e.preventDefault();
      setInstallEvent(e as InstallPromptEvent);
    };
    const onInstalled = () => {
      setInstalled(true);
      setInstallEvent(null);
    };
    window.addEventListener('beforeinstallprompt', onBeforeInstall);
    window.addEventListener('appinstalled', onInstalled);
    return () => {
      window.removeEventListener('beforeinstallprompt', onBeforeInstall);
      window.removeEventListener('appinstalled', onInstalled);
    };
  }, []);

  useEffect(() => {
    let cancelled = false;
    apiClient
      .get('/health/tls')
      .then((res) => {
        if (!cancelled) setInstallHint(res.data?.install_hint !== false);
      })
      .catch(() => {
        /* keep the hint; the browser prompt is still the authoritative check */
      });
    return () => {
      cancelled = true;
    };
  }, []);

  const install = async () => {
    if (!installEvent) return;
    installEvent.prompt();
    await installEvent.userChoice.catch(() => null);
    setInstallEvent(null);
  };

  const showInstallCard = installed || installEvent !== null || installHint === false;

  return (
    <div className="sp-cards">
      <div className="sp-two-col">
        <Card title={t('themeCard', 'Theme')} icon={FiMonitor}>
          <div className="theme-grid" role="group" aria-label={t('themeCard', 'Theme')}>
            {THEMES.map((item) => (
              <button
                key={item.id}
                type="button"
                className={`theme-card${theme === item.id ? ' active' : ''}`}
                onClick={() => setTheme(item.id)}
                aria-pressed={theme === item.id}
              >
                <span className={`theme-thumb theme-thumb--${item.id}`} aria-hidden="true">
                  {item.id === 'system' ? (
                    <FiMonitor size={18} />
                  ) : (
                    <>
                      <span className="theme-thumb-side" />
                      <span className="theme-thumb-body">
                        <span className="theme-thumb-line theme-thumb-line--wide" />
                        <span className="theme-thumb-line" />
                        <span className="theme-thumb-line theme-thumb-line--short" />
                      </span>
                    </>
                  )}
                </span>
                <span className="theme-card-label">
                  <item.icon size={14} aria-hidden="true" />
                  {item.label}
                </span>
                {theme === item.id && <span className="theme-card-tick" aria-hidden="true">✓</span>}
              </button>
            ))}
          </div>
          <p className="sp-hint">{t('themeDesc', 'System follows your operating system preference.')}</p>
        </Card>

        <Card title={t('accentCard', 'Accent color')} icon={FiDroplet}>
          <div className="accent-options" role="group" aria-label={t('accentCard', 'Accent color')}>
            {ACCENTS.map((a) => (
              <button
                key={a.id || 'default'}
                type="button"
                className={`accent-option${accent === a.id ? ' active' : ''}`}
                onClick={() => chooseAccent(a.id)}
                aria-pressed={accent === a.id}
              >
                <span className="accent-dot" style={{ background: a.dot }} aria-hidden="true" />
                {a.label}
              </button>
            ))}
          </div>
          <p className="sp-hint">{t('accentDesc', 'Changes the brand color across the panel. Saved per browser.')}</p>
        </Card>
      </div>

      <div className="sp-two-col">
        <Card title={t('languageCard', 'Language')} icon={FiGlobe}>
          <div className="sp-lang-row" role="group" aria-label={t('languageCard', 'Language')}>
            {SUPPORTED_LANGS.map((id) => (
              <button
                key={id}
                type="button"
                className={`sp-lang-btn${lang === id ? ' active' : ''}`}
                onClick={() => changeLanguage(id)}
                aria-pressed={lang === id}
              >
                {LANG_LABELS[id]}
              </button>
            ))}
          </div>
          <p className="sp-hint">{t('languageDesc', 'Interface language. Persian switches the panel to RTL.')}</p>
        </Card>

        <Card title={t('accessibilityCard', 'Accessibility')} icon={FiSliders}>
          <div className="appearance-switch-row">
            <div>
              <span className="sp-label">{t('reduceMotion', 'Reduce motion')}</span>
              <p className="sp-hint">{t('reduceMotionDesc', 'Turns off interface animations and smooth scrolling.')}</p>
            </div>
            <label className="sp-toggle">
              <input
                type="checkbox"
                checked={reduceMotion}
                onChange={toggleReduceMotion}
                aria-label={t('reduceMotion', 'Reduce motion')}
              />
              <span className="sp-toggle-track"><span className="sp-toggle-thumb" /></span>
            </label>
          </div>
          <button type="button" className="btn btn-secondary btn-sm appearance-reset" onClick={resetAppearance}>
            <FiRotateCcw size={14} aria-hidden="true" />
            <span>{t('resetAppearance', 'Reset appearance')}</span>
          </button>
        </Card>
      </div>

      {showInstallCard && (
        <Card title={t('pwaInstallTitle', 'Install app')} icon={FiDownload}>
          {installed ? (
            <p className="sp-hint" style={{ margin: 0 }}>
              {t('pwaInstalled', 'Installed')}
            </p>
          ) : installHint === false ? (
            <p className="sp-hint" style={{ margin: 0 }}>
              {t('pwaCertRequired', "Install needs a trusted certificate — switch to Let's Encrypt, then reload.")}{' '}
              <Link to="/settings#tls">{t('pwaOpenTls', 'Open TLS settings')}</Link>
            </p>
          ) : (
            <>
              <button type="button" className="btn btn-primary btn-sm" onClick={install}>
                <FiDownload size={14} aria-hidden="true" />
                <span>{t('pwaInstallButton', 'Install app')}</span>
              </button>
              <p className="sp-hint">{t('pwaInstallDesc', 'Install OVManager on this device for a full-screen window.')}</p>
            </>
          )}
        </Card>
      )}
    </div>
  );
};

export default AppearanceSection;
