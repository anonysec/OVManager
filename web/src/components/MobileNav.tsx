import './MobileNav.css';
import { useState } from 'react';
import { NavLink } from 'react-router-dom';
import { FiGrid, FiUsers, FiServer, FiSettings, FiLogOut } from 'react-icons/fi';
import { useAuth } from '../context/AuthContext';
import { useTranslation } from 'react-i18next';
import ConfirmModal from './ConfirmModal';

const MobileNav = () => {
  const { userRole, logout } = useAuth();
  const { t } = useTranslation();
  const [logoutOpen, setLogoutOpen] = useState(false);

  const items = [
    { to: '/', label: t('navHome', 'Home'), icon: FiGrid, end: true },
    { to: '/users', label: t('navUsers', 'Users'), icon: FiUsers },
    ...(Boolean(userRole) ? [
      { to: '/nodes', label: t('navNodes', 'Nodes'), icon: FiServer },
    ] : []),
    { to: '/settings', label: t('navSettings', 'Settings'), icon: FiSettings },
  ];

  return (
    <>
      <nav className={`mobile-nav mobile-nav--${items.length + 1}`} aria-label={t('mobileNavigation', 'Mobile navigation')}>
      {items.map((item) => (
        <NavLink key={item.to} to={item.to} end={item.end} className="mobile-nav-link">
          <item.icon aria-hidden="true" />
          <span>{item.label}</span>
        </NavLink>
      ))}
      <button type="button" className="mobile-nav-link" onClick={() => setLogoutOpen(true)} aria-label={t('logout', 'Logout')}>
        <FiLogOut aria-hidden="true" />
        <span>{t('logout', 'Logout')}</span>
      </button>
      </nav>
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

export default MobileNav;
