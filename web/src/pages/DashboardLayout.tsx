import '../components/NotificationBell.css';
import '../components/TopBar.css';
import './DashboardLayout.css';
import { Outlet, useLocation, Link, useNavigate } from 'react-router-dom';
import { useEffect, useState, useRef, useCallback } from 'react';
import { useTranslation } from 'react-i18next';
import { loadLanguage, SUPPORTED_LANGS, LANG_LABELS } from '../i18n';
import { LangFlag } from '../components/LangFlag';
import {
  FiBell, FiMoon, FiSun, FiSearch, FiCommand, FiMonitor,
  FiCompass, FiArrowRight, FiX,
} from 'react-icons/fi';
import apiClient from '../services/api';
import { asList } from '../utils/apiData';
import { useAuth } from '../context/AuthContext';
import { useTheme } from '../context/ThemeContext';
import { LiveProvider, useLive } from '../context/LiveContext';
import { ToastProvider } from '../context/ToastContext';
import Sidebar from '../components/Sidebar';
import Logo from '../components/Logo';
import CommandPalette from '../components/CommandPalette';
import ShortcutsHelp from '../components/ShortcutsHelp';
import MobileNav from '../components/MobileNav';
import RouteProgress from '../components/RouteProgress';
import { readPrefs, alertPrefKey, DATA_REFRESH_SEC } from '../utils/notifPrefs';
import { ALERTS_DISMISSED_EVENT, clearDismissedAlerts, dismissAlerts, readDismissedAlerts } from '../utils/alertDismiss';
import { getDisplayTimezone, setDisplayTimezone } from '../utils/displayTimezone';
import { settle } from '../hooks/settle';
// SetupWizard.css is imported by SetupWizard.tsx (the page that owns those styles).

const SETUP_DISMISS_KEY = 'ovmanager-setup-dismissed';
const SETUP_CONFIG_DONE_KEY = 'ovmanager-setup-config-done';

// LiveOnlineStat is the topbar's live user count: it renders the stream's own
// per-user online map, so it costs no request and moves within a second of a
// connect or disconnect. Hidden until the first frame arrives.
const LiveOnlineStat = () => {
  const { t } = useTranslation();
  const { subscribe } = useLive();
  const [online, setOnline] = useState<{ users: number; sessions: number } | null>(null);
  useEffect(() => subscribe('users.live', (data: any) => {
    const map = data?.online;
    if (!map || typeof map !== 'object') return;
    let users = 0;
    let sessions = 0;
    Object.values(map).forEach((count: any) => {
      const n = Number(count) || 0;
      sessions += n;
      if (n > 0) users += 1;
    });
    setOnline({ users, sessions });
  }), [subscribe]);
  if (online === null) return null;
  const label = t('liveUsersOnlineDetail', '{{users}} users, {{sessions}} connections online (live)', {
    users: online.users,
    sessions: online.sessions,
  });
  return (
    <span className="ops-live-stat" title={label} aria-label={label}>
      <span className="ops-live-dot" aria-hidden="true" />
      {online.users}
      {online.sessions !== online.users && (
        <span className="ops-live-sub">({online.sessions})</span>
      )}
    </span>
  );
};

const IS_MAC = typeof navigator !== 'undefined' && /Mac|iPhone|iPad|iPod/.test(navigator.userAgent);

type LayoutNotif = {
  id: string;
  level: string;
  title: string;
  detail: string;
};

const SetupBanner = () => {
  const { t } = useTranslation();
  const { pathname } = useLocation();
  const { userRole } = useAuth();
  const [setup, setSetup] = useState<any>(null);
  const [hidden, setHidden] = useState(() => { try { return localStorage.getItem(SETUP_DISMISS_KEY) === '1'; } catch { return false; } });

  useEffect(() => {
    if (hidden) return undefined;
    let cancelled = false;
    apiClient
      .get('/health/setup')
      .then((res) => { if (!cancelled) setSetup(res.data || null); })
      .catch(() => {});
    return () => { cancelled = true; };
  }, [hidden]);

  const dismiss = () => {
    try { localStorage.setItem(SETUP_DISMISS_KEY, '1'); } catch { /* blocked storage */ }
    setHidden(true);
  };

  if (hidden || pathname !== '/' || !setup) return null;
  const nodeDone = !!setup.has_active_node;
  const userDone = !!setup.has_user;
  const isOwner = userRole === 'owner';
  if (userDone) return null;
  if (!isOwner && !setup.has_node) return null;
  const configDone = (() => { try { return localStorage.getItem(SETUP_CONFIG_DONE_KEY) === '1'; } catch { return false; } })();
  const doneCount = [nodeDone, userDone, configDone].filter(Boolean).length;

  return (
    <div className="setup-banner" role="status">
      <span className="setup-banner-icon" aria-hidden="true"><FiCompass /></span>
      <div className="setup-banner-text">
        <strong>{t('setupBannerTitle', 'Finish setting up OVManager')}</strong>
        <span>
          {isOwner
            ? t('setupBannerBody', '{{done}} of 3 steps done. Add a node, create a user, download a config.', { done: doneCount })
            : t('setupBannerAdminBody', 'Your account has no users yet. Create one to hand out VPN access.')}
        </span>
      </div>
      <Link to="/setup" className="setup-banner-link">
        {t('setupBannerAction', 'Open setup')} <FiArrowRight size={14} aria-hidden="true" />
      </Link>
      <button
        type="button"
        className="setup-banner-dismiss"
        onClick={dismiss}
        aria-label={t('setupDismiss', 'Dismiss')}
        title={t('setupDismiss', 'Dismiss')}
      >
        <FiX size={16} aria-hidden="true" />
      </button>
    </div>
  );
};

const switchLanguage = (lng: string) => { void loadLanguage(lng); };

const DashboardLayout = () => {
  const { userRole, logout } = useAuth();
  const { theme, cycleTheme } = useTheme();
  const { i18n, t } = useTranslation();
  const navigate = useNavigate();
  const [notifications, setNotifications] = useState<LayoutNotif[]>([]);
  const [dismissedAlerts, setDismissedAlerts] = useState<Set<string>>(readDismissedAlerts);
  const [notifOpen, setNotifOpen] = useState(false);

  useEffect(() => {
    const sync = () => setDismissedAlerts(readDismissedAlerts());
    window.addEventListener(ALERTS_DISMISSED_EVENT, sync);
    return () => window.removeEventListener(ALERTS_DISMISSED_EVENT, sync);
  }, []);
  const [langOpen, setLangOpen] = useState(false);
  const [helpOpen, setHelpOpen] = useState(false);
  const langRef = useRef(null);
  const bellRef = useRef<HTMLButtonElement>(null);
  const gPending = useRef(false);
  const location = useLocation();

  const getPageTitle = (pathname: string) => {
    const map: Record<string, string> = {
      '/': t('navHome', 'Home'),
      '/users': t('navUsers', 'Users'),
      '/nodes': t('navNodes', 'Nodes'),
      '/admins': t('navAdmins', 'Admins'),
      '/settings': t('navSettings', 'Settings'),
      '/logs': t('navLogs', 'Logs'),
      '/setup': t('setupTitle', 'Setup wizard'),
    };
    if (map[pathname]) return map[pathname];
    if (pathname.startsWith('/users')) return t('navUsers', 'Users');
    if (pathname.startsWith('/nodes')) return t('navNodes', 'Nodes');
    if (pathname.startsWith('/admins')) return t('navAdmins', 'Admins');
    if (pathname.startsWith('/logs')) return t('navLogs', 'Logs');
    if (pathname.startsWith('/settings')) return t('navSettings', 'Settings');
    if (pathname.startsWith('/setup')) return t('setupTitle', 'Setup wizard');
    return t('navHome', 'Home');
  };

  const [, bumpTz] = useState(0);
  useEffect(() => {
    if (userRole !== 'owner') return;
    let cancelled = false;
    apiClient
      .get('/server/settings')
      .then((res) => {
        const tz = res.data?.data?.timezone;
        if (!cancelled && tz && getDisplayTimezone() !== tz) {
          setDisplayTimezone(tz);
          bumpTz((n) => n + 1);
        }
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [userRole]);

  useEffect(() => {
    if (!notifOpen && !langOpen) return;
    const onDoc = (e: any) => {
      if (window.getSelection()?.toString()) return;
      const target = e?.target as Element | null;
      if (!target?.closest('.notification-wrap')) setNotifOpen(false);
      if (!target?.closest('.lang-picker-wrap')) setLangOpen(false);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') { setNotifOpen(false); setLangOpen(false); }
    };
    document.addEventListener('mousedown', onDoc);
    document.addEventListener('keydown', onKey);
    return () => { document.removeEventListener('mousedown', onDoc); document.removeEventListener('keydown', onKey); }
  }, [notifOpen, langOpen]);

  const skipToContent = () => {
    const main: any = document.querySelector('.ops-main-content');
    if (main) {
      main.setAttribute('tabindex', '-1');
      main.focus();
    }
  };

  const openCommandPalette = () => {
    window.dispatchEvent(new CustomEvent('ovmanager:open-palette'));
  };

  useEffect(() => {
    const isTypingTarget = (el: any) => {
      if (!el) return false;
      const tag = el.tagName;
      return tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || el.isContentEditable;
    };
    const onKey = (e: any) => {
      if (e.defaultPrevented || e.metaKey || e.ctrlKey || e.altKey) {
        if (e.key !== 'g') gPending.current = false;
        return;
      }
      if (isTypingTarget(e.target)) {
        gPending.current = false;
        return;
      }
      const key = e.key;
      if (e.shiftKey && (key === 'Q' || key === 'q')) {
        e.preventDefault();
        logout();
        gPending.current = false;
        return;
      }
      if (key === '?' || (key === '/' && e.shiftKey)) {
        e.preventDefault();
        setHelpOpen(true);
        gPending.current = false;
        return;
      }
      if (key === '/') {
        e.preventDefault();
        const field: any = document.querySelector('.search-input, .search-field input, input[type="search"]');
        if (field) field.focus();
        else openCommandPalette();
        gPending.current = false;
        return;
      }
      if (key === 'Escape') {
        setHelpOpen(false);
        if (notifOpen) {
          setNotifOpen(false);
          bellRef.current?.focus();
        }
        gPending.current = false;
        return;
      }
      const lower = key.toLowerCase();
      if (gPending.current) {
        gPending.current = false;
        const routes: any = { d: '/', u: '/users', s: '/settings' };
        if (userRole === 'owner') routes.n = '/nodes';
        if (routes[lower]) {
          e.preventDefault();
          navigate(routes[lower]);
        }
        return;
      }
      if (lower === 'g') {
        e.preventDefault();
        gPending.current = true;
      }
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [navigate, userRole, logout, notifOpen]);

  const loadNotifications = useCallback(async () => {
    try {
      const res: any = await settle({
        users: apiClient.get('/users/', { silent: true }),
        ...(userRole === 'owner' ? {
          nodes: apiClient.get('/nodes/', { silent: true }),
          security: apiClient.get('/security/summary?hours=8', { silent: true }),
        } : {}),
        serverNotifs: apiClient.get('/notifications/', { silent: true }),
      });

      const users = asList(res.users.ok ? res.users.data : null, 'users');
      const nodes = asList(res.nodes?.ok ? res.nodes.data : null, 'nodes');
      const security = res.security?.ok ? (res.security.data.data?.data || {}) : {};
      const serverItems = res.serverNotifs?.ok
        ? (res.serverNotifs.data.data?.data ?? res.serverNotifs.data.data ?? [])
        : [];
      const out: LayoutNotif[] = [];
      const serverOffline = new Set<string>();
      (Array.isArray(serverItems) ? serverItems : []).forEach((s: any) => {
        if (s?.type === 'node_offline' && s?.target) {
          serverOffline.add(String(s.target));
          out.push({ id: `srv-node-${s.target}`, level: s.level || 'danger', title: s.title || t('notifNodeUnreachable', 'Node {{name}} unreachable', { name: s.target }), detail: t('notifNodeUnreachableDetail', 'No API response from OVNode') });
        }
      });
      nodes.forEach((n: any) => {
        if (!n.status && !serverOffline.has(String(n.name))) {
          out.push({ id: `node-${n.id}`, level: 'warning', title: t('notifNodeDisabled', 'Node {{name}} is disabled', { name: n.name }), detail: t('notifNodeDisabledDetail', 'Marked offline in panel database') });
        }
      });
      // Full users notification removed: a user simply using their allocated device slots is not an alert.
      const overQuota: any[] = [];
      const nearQuota: any[] = [];
      users.forEach((u: any) => {
        const quota = Number(u.total || 0);
        if (quota <= 0) return;
        const pct = Number(u.used || 0) / quota;
        if (pct >= 1) overQuota.push(u);
        else if (pct >= 0.8) nearQuota.push(u);
      });
      if (overQuota.length > 3) {
        out.push({ id: 'quota-over', level: 'danger', title: t('notifUsersOverQuota', '{{count}} users out of data', { count: overQuota.length }), detail: t('notifUsersOverQuotaDetail', 'Open the out-of-data filter') });
      } else {
        overQuota.forEach((u) => out.push({ id: `quota-${u.uuid}`, level: 'danger', title: t('notifUserOverQuota', 'User {{name}} over quota', { name: u.name }), detail: t('notifUserOverQuotaDetail', 'Usage exceeded. It will be disabled on next check') }));
      }
      if (nearQuota.length > 3) {
        out.push({ id: 'quota-near', level: 'warning', title: t('notifUsersNearQuota', '{{count}} users near quota', { count: nearQuota.length }), detail: t('notifUsersNearQuotaDetail', 'Quota almost used up for several users') });
      } else {
        nearQuota.forEach((u) => out.push({ id: `quota-${u.uuid}`, level: 'warning', title: t('notifUserNearQuota', 'User {{name}} at {{pct}}% of quota', { name: u.name, pct: Math.round((Number(u.used || 0) / Number(u.total || 1)) * 100) }), detail: t('notifUserNearQuotaDetail', 'Quota almost used up') }));
      }
      const authFailures = Number(security.auth_failures ?? security.auth_errors ?? 0);
      if (authFailures > 0) out.push({ id: 'auth', level: 'danger', title: t('notifAuthErrors', '{{count}} auth errors (8h)', { count: authFailures }), detail: t('notifAuthErrorsDetail', 'Failed authentications across nodes') });
      const prefs = readPrefs();
      setNotifications(out.filter((n) => {
        const pref = alertPrefKey(n.id);
        return !pref || prefs[pref] !== false;
      }));
    } catch (e) { console.warn('notification build failed', e); /* keep existing */
    }
  }, [t, userRole]);

  useEffect(() => {
    let id: number | null = null;
    const start = (immediate: boolean = false) => {
      if (id) clearInterval(id);
      if (immediate) loadNotifications();
      id = setInterval(() => { if (document.visibilityState === 'visible') loadNotifications(); }, DATA_REFRESH_SEC * 1000);
    };
    start(true);
    const onPrefs = () => start(true);
    window.addEventListener('ovmanager-prefs-changed', onPrefs);
    return () => { if (id) clearInterval(id); window.removeEventListener('ovmanager-prefs-changed', onPrefs); };
  }, [loadNotifications]);

  const activeNotifications = notifications.filter((n) => !dismissedAlerts.has(n.id));
  const notifCount = activeNotifications.length;
  const hiddenNotifCount = notifications.length - activeNotifications.length;
  const dismissAllNotifications = () => {
    setDismissedAlerts(dismissAlerts(activeNotifications.map((n) => n.id)));
  };
  const notifLabel = notifCount
    ? t('youHaveNotif', 'You have {{count}} notifications', { count: notifCount })
    : hiddenNotifCount
      ? t('notifHidden', '{{count}} notifications hidden', { count: hiddenNotifCount })
      : t('noNotif', 'No notifications');
  const levelClass = (lvl: string) => (lvl === 'danger' ? 'danger' : lvl === 'info' ? 'info' : 'warning');
  const ThemeIcon = theme === 'light' ? FiSun : theme === 'dark' ? FiMoon : FiMonitor;
  const themeLabel = theme === 'light'
    ? t('lightMode', 'Light mode')
    : theme === 'dark'
      ? t('darkMode', 'Dark mode')
      : t('systemMode', 'System default');

  const getIsMobile = useCallback(() => (typeof window !== 'undefined' && window.innerWidth < 768), []);
  const computeCollapsed = useCallback(() => { try { return localStorage.getItem('ovmanager-sidebar-collapsed') === 'true' && !getIsMobile(); } catch { return false; } }, [getIsMobile]);
  const [collapsed, setCollapsed] = useState(computeCollapsed);
  const [isMobile, setIsMobile] = useState(getIsMobile);

  useEffect(() => {
    const applyCollapsed = () => setCollapsed(computeCollapsed());
    const onResize = () => {
      const mobile = getIsMobile();
      setIsMobile(mobile);
      applyCollapsed();
    };
    window.addEventListener('resize', onResize);
    window.addEventListener('storage', applyCollapsed);
    window.addEventListener('sidebar-pin-change', applyCollapsed);
    return () => {
      window.removeEventListener('resize', onResize);
      window.removeEventListener('storage', applyCollapsed);
      window.removeEventListener('sidebar-pin-change', applyCollapsed);
    };
  }, [computeCollapsed, getIsMobile]);

  const mainContentClass = [
    'ops-main-content',
    collapsed ? 'ops-main-content--collapsed' : '',
    isMobile ? 'ops-main-content--mobile' : '',
  ].filter(Boolean).join(' ');

  return (
    <LiveProvider>
      <ToastProvider>
        <div className="ops-layout">
          <RouteProgress />
          <a href="#main-content" className="skip-link" onClick={skipToContent}>{t('skipToContent', 'Skip to content')}</a>

          <Sidebar />

          <div className={`ops-main-container${collapsed ? ' ops-main-container--collapsed' : ''}${isMobile ? ' ops-main-container--mobile' : ''}`}>
            <header className="ops-topbar-minimal" role="banner">
              {isMobile && (
                <div className="topbar-brand" aria-label={t('brand', 'OVManager')}>
                  <Logo size={30} />
                  <span>OV<span className="brand-accent">Manager</span></span>
                </div>
              )}
              <nav className="ops-breadcrumb" aria-label={t('breadcrumb', 'Breadcrumb')}>
                <ol>
                  {location.pathname !== '/' && (
                    <>
                      <li><Link to="/" className="ops-breadcrumb-link">{t('navHome', 'Home')}</Link></li>
                      <li className="ops-breadcrumb-separator" aria-hidden="true">/</li>
                    </>
                  )}
                  <li className="ops-current-page" aria-current="page">{getPageTitle(location.pathname)}</li>
                </ol>
              </nav>
              <div className="ops-userbar">
                <LiveOnlineStat />
                <button
                  type="button"
                  className="topbar-search-trigger"
                  onClick={openCommandPalette}
                  aria-label={t('palTriggerLabel', 'Search {{shortcut}} — pages, users, nodes…', { shortcut: IS_MAC ? 'K' : 'Ctrl K' })}
                >
                  <FiSearch aria-hidden="true" />
                  <span>{t('palSearch', 'Search')}</span>{' '}
                  <kbd>{IS_MAC ? <FiCommand aria-hidden="true" /> : 'Ctrl '}K</kbd>
                </button>
                <div className="lang-picker-wrap" ref={langRef}>
                  <button type="button" className={`icon-btn${langOpen ? ' active' : ''}`} onClick={() => setLangOpen(o => !o)} title={t('language', 'Language')} aria-label={t('changeLanguage', 'Change language')} aria-expanded={langOpen} aria-haspopup="menu">
                    <LangIcon size={18} />
                  </button>
                  <div className={`lang-dropdown${langOpen ? ' open' : ''}`} inert={!langOpen}>
                    {SUPPORTED_LANGS.map((code) => (
                          <button key={code} className={`lang-option${i18n.language === code ? ' active' : ''}`} onClick={() => { switchLanguage(code); setLangOpen(false); }} aria-label={t('selectLanguage', 'Select language: {{name}}', { name: LANG_LABELS[code] })}>
                            <LangFlag code={code} />
                            <span>{LANG_LABELS[code]}</span>
                            {i18n.language === code && <span className="lang-check">✓</span>}
                          </button>
                        ))}
                  </div>
                </div>
                <button type="button" className="icon-btn" onClick={cycleTheme} title={`${t('theme', 'Theme')}: ${themeLabel}`} aria-label={`${t('theme', 'Theme')}: ${themeLabel}`}>
                  <ThemeIcon aria-hidden="true" />
                </button>
                <div className="notification-wrap">
                  <button type="button" ref={bellRef} className={`icon-btn${notifCount ? ' has-alerts' : ''}`} aria-label={notifLabel} aria-expanded={notifOpen} onClick={() => setNotifOpen((o) => !o)}>
                    <FiBell />{notifCount > 0 && <span className="icon-btn-badge">{notifCount > 9 ? t('notifCountCapped', '9+') : notifCount}</span>}
                  </button>
                  <div className={`notification-popover ${notifOpen ? 'is-open' : ''}`} role="dialog" aria-hidden={!notifOpen} hidden={!notifOpen} inert={!notifOpen} aria-label={t('notifTitle', 'Notifications')}>
                    <div className="notif-head">
                      <strong>{t('notifTitle')}</strong>
                      <div className="notif-head-actions">
                        {notifCount > 0 && (
                          <button type="button" className="notif-dismiss-all" onClick={dismissAllNotifications}>
                            {t('dismissAll', 'Dismiss all')}
                          </button>
                        )}
                        {notifCount > 0 && <button type="button" className="notif-refresh" onClick={loadNotifications} aria-label={t('notifRefresh', 'Refresh notifications')}>↻</button>}
                      </div>
                    </div>
                    {notifCount === 0 ? (
                      hiddenNotifCount > 0 ? (
                        <p className="notification-empty">
                          {t('notifHiddenSession', 'All notifications are hidden for this session.')}{' '}
                          <button
                            type="button"
                            className="notif-dismiss-all"
                            onClick={() => setDismissedAlerts(clearDismissedAlerts())}
                          >
                            {t('showAlerts', 'Show')}
                          </button>
                        </p>
                      ) : (
                        <p className="notification-empty">{t('notifEmpty')}</p>
                      )
                    ) : (
                      activeNotifications.map((n, i) => {
                        let href = '/logs';
                        if (n.id?.startsWith('node-')) {
                          href = `/nodes?node=${n.id.replace('node-', '')}`;
                        } else if (n.id === 'quota-over') {
                          href = '/users?view=quota';
                        } else if (n.id === 'quota-near') {
                          href = '/users?view=active';
                        } else if (n.id?.startsWith('exp-') || n.id?.startsWith('inact-') || n.id?.startsWith('quota-')) {
                          href = `/users?user=${n.id.replace(/^(exp|inact|quota)-/, '')}`;
                        } else if (n.id === 'auth') {
                          href = '/logs?tab=audit';
                        }
                        return (
                          <Link key={n.id ?? i} to={href} className={`notification-item ${levelClass(n.level)}`} onClick={() => setNotifOpen(false)}>
                            <span className="dot" />
                            <div>
                              <div className="n-title">{n.title}</div>
                              {n.detail && <div className="n-time">{n.detail}</div>}
                            </div>
                          </Link>
                        );
                      })
                    )}
                  </div>
                </div>
              </div>
            </header>

            <main id="main-content" className={mainContentClass} tabIndex={-1}>
              <SetupBanner />
              <Outlet />
            </main>
          </div>

          <MobileNav />
          <CommandPalette userRole={userRole} />
          <ShortcutsHelp open={helpOpen} onClose={() => setHelpOpen(false)} isOwner={userRole === 'owner'} />
        </div>
      </ToastProvider>
    </LiveProvider>
  );
};

const LangIcon = ({ size = 16 }) => (
  <svg xmlns="http://www.w3.org/2000/svg" width={size} height={size} fill="none" viewBox="0 0 24 24" stroke="currentColor">
    <path strokeLinecap="round" strokeLinejoin="round" strokeWidth="2" d="M12 21a9 9 0 100-18 9 9 0 000 18z" />
    <path strokeLinecap="round" strokeLinejoin="round" strokeWidth="2" d="M2 12h20" />
    <path strokeLinecap="round" strokeLinejoin="round" strokeWidth="2" d="M12 2a15.3 15.3 0 014 10 15.3 15.3 0 01-4 10 15.3 15.3 0 01-4-10 15.3 15.3 0 014-10z" />
  </svg>
);



export default DashboardLayout;