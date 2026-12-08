import './Sidebar.css';
import { NavLink, useLocation } from 'react-router-dom';
import { useState, useEffect, useCallback, useMemo } from 'react';
import type { IconType } from 'react-icons';
import { useTranslation } from 'react-i18next';
import {
  FiHome, FiUsers, FiServer, FiSettings, FiLogOut,
  FiBarChart2,
} from 'react-icons/fi';
import { useAuth } from '../context/AuthContext';
import { useLive } from '../context/LiveContext';
import apiClient from '../services/api';
import { asList } from '../utils/apiData';
import { createQueuedRefresh } from '../utils/queuedRefresh';
import Logo from './Logo';
import ConfirmModal from './ConfirmModal';

type NavItem = {
  to: string;
  label: string;
  icon: IconType;
  end?: boolean;
  group: string;
};

const Sidebar = () => {
  const { userRole, logout } = useAuth();
  const { t } = useTranslation();
  const location = useLocation();
  const { subscribe } = useLive();
  const [stats, setStats] = useState({ totalUsers: 0, totalUsage: 0 });

  const [logoutOpen, setLogoutOpen] = useState(false);

  const username = useMemo(() => {
    try { return localStorage.getItem('username') || ''; }
    catch { return ''; }
  }, []);

  const fetchStatsWork = useCallback(async () => {
    try {
      const usersRes = await apiClient.get('/users/');
      const payload = (usersRes.data as any)?.data ?? usersRes.data;
      const users = asList(usersRes.data, 'users');
      const totalUsage = users.reduce((sum: number, u: any) => sum + Number(u.used || 0), 0);
      const totalUsers = Number(payload?.total ?? users.length);
      setStats({ totalUsers: Number.isFinite(totalUsers) ? totalUsers : users.length, totalUsage });
    } catch { /* ignore */ }
  }, []);
  const fetchStats = useMemo(() => createQueuedRefresh(fetchStatsWork), [fetchStatsWork]);
  const refreshStatsForUserEvent = useCallback((data?: any) => {
    const op = data?.op;
    if (op && !['create', 'delete', 'restore', 'reset-usage'].includes(op)) return;
    fetchStats();
  }, [fetchStats]);

  useEffect(() => {
    if (!userRole) {
      setStats({ totalUsers: 0, totalUsage: 0 });
      return undefined;
    }
    fetchStats();
    const u1 = subscribe('users.changed', refreshStatsForUserEvent);
    const u2 = subscribe('users.created', fetchStats);
    const u3 = subscribe('users.deleted', fetchStats);
    const u4 = subscribe('tick', fetchStats);
    return () => { u1(); u2(); u3(); u4(); };
  }, [subscribe, fetchStats, refreshStatsForUserEvent, userRole]);

  const isActive = (item: NavItem) => {
    if (item.end) return location.pathname === item.to;
    return location.pathname.startsWith(item.to);
  };
  const isActiveClass = (item: NavItem) => isActive(item) ? 'sidebar-nav-link active' : 'sidebar-nav-link';

  const isAdmin = Boolean(userRole);

  const navItems: NavItem[] = [
    { to: '/',          label: t('navHome',     'Home'),     icon: FiHome,     end: true, group: t('navGroupOverview', 'Overview') },
    { to: '/users',     label: t('navUsers',    'Users'),    icon: FiUsers,              group: t('navGroupManage',   'Manage')   },
    ...(isAdmin ? [
      { to: '/nodes',   label: t('navNodes',    'Nodes'),    icon: FiServer,             group: t('navGroupManage',   'Manage')   },
    ] : []),
    { to: '/settings',  label: t('navSettings', 'Settings'), icon: FiSettings,           group: t('navGroupSystem',   'System')   },
  ];

  const renderNavItem = (item: NavItem, index: number) => (
    <li key={item.to} className="sidebar-nav-item">
      {(index === 0 || navItems[index - 1].group !== item.group) && (
        <span className="sidebar-section-label" >{item.group}</span>
      )}
      <NavLink
        to={item.to}
        end={item.end}
        className={isActiveClass(item)}
        aria-label={item.label}
      >
        <item.icon className="sidebar-nav-icon" aria-hidden="true" />
        <span className="sidebar-nav-label" >{item.label}</span>
      </NavLink>
    </li>
  );

  const avatarInitial = (username.trim()[0] || 'A').toUpperCase();

  const formatUsage = (bytes: number) => {
    if (bytes >= 1024 * 1024 * 1024) return `${(bytes / (1024 * 1024 * 1024)).toFixed(1)} GB`;
    if (bytes >= 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
    if (bytes >= 1024) return `${(bytes / 1024).toFixed(1)} KB`;
    return `${bytes} B`;
  };

  return (
    <>
      {/* Sidebar — full height: the brand lives here, so the top-left corner
          is never an empty notch beside the topbar. */}
      <aside id="ops-sidebar" className="ops-sidebar" aria-label={t('mainNavigation', 'Main navigation')}>
        <div className="sidebar-brand">
          <Logo size={30} />
          <span className="sidebar-brand-text">OV<span className="brand-accent">Manager</span></span>
        </div>

        <nav className="sidebar-nav" aria-label={t('sidebarSections', 'Sections')}>
          <ul className="sidebar-nav-list">
            {navItems.map(renderNavItem)}
          </ul>
        </nav>

        <div className="sidebar-footer">
          <div className="sidebar-user">
            <span className="sidebar-avatar" title={username || undefined} aria-hidden="true">{avatarInitial}</span>
            <div className="sidebar-user-copy">
              <strong className="sidebar-username" title={username || undefined}>{username || '—'}</strong>
              <span className="sidebar-role">{t('roleAdministrator', 'Administrator')}</span>
            </div>
            <button
              type="button"
              className="sidebar-logout-btn"
              onClick={() => setLogoutOpen(true)}
              aria-label={t('logout', 'Logout')}
              title={t('logout', 'Logout')}
            >
              <FiLogOut aria-hidden="true" />
            </button>
          </div>

          <div className="sidebar-footer-meta">
            <span className="sidebar-stat" title={t('totalUsers', 'Total users')}>
              <FiUsers className="sidebar-stat-icon" aria-hidden="true" />
              <span><strong>{stats.totalUsers}</strong> {t('navUsers', 'Users').toLowerCase()}</span>
            </span>
            <span className="sidebar-stat" title={t('totalUsage', 'Total usage')}>
              <FiBarChart2 className="sidebar-stat-icon" aria-hidden="true" />
              <span>{formatUsage(stats.totalUsage)}</span>
            </span>
          </div>
        </div>
      </aside>
      <ConfirmModal
        open={logoutOpen}
        onClose={() => setLogoutOpen(false)}
        onConfirm={logout}
        title={t('logoutConfirm', 'Sign out?')}
        message={t('logoutConfirmDetail', 'You will be returned to the login page.')}
        confirmLabel={t('logout', 'Logout')}
        danger={false}
      />
    </>
  );
};

export default Sidebar;
