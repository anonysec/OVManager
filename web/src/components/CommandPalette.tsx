import { useState, useEffect, useRef, useCallback } from 'react';
import { createPortal } from 'react-dom';
import { useNavigate } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import { FiSearch, FiServer, FiUsers, FiSettings, FiFileText, FiArrowUp, FiPlus } from 'react-icons/fi';
import apiClient from '../services/api';
import { asList } from '../utils/apiData';
import { lockOverlay } from '../utils/overlayLock';

const PAGES = (t: any, isAdmin: any): any[] => [
  { label: t('navDashboard', 'Dashboard'), path: '/', icon: FiServer, group: t('navGroupPages', 'Pages') },
  { label: t('navUsers', 'Users'), path: '/users', icon: FiUsers, group: t('navGroupPages', 'Pages') },
  { label: t('navSettings', 'Settings'), path: '/settings', icon: FiSettings, group: t('navGroupPages', 'Pages') },
  { label: t('settingsTabPanel', 'Settings · Panel'), path: '/settings?tab=panel', icon: FiSettings, group: t('navGroupPages', 'Pages') },
  { label: t('settingsTabNotifications', 'Settings · Notifications'), path: '/settings?tab=notifications', icon: FiSettings, group: t('navGroupPages', 'Pages') },
  { label: t('settingsTabMaintenance', 'Settings · Backup & system'), path: '/settings?tab=maintenance', icon: FiSettings, group: t('navGroupPages', 'Pages') },
  { label: t('settingsTabInterface', 'Settings · Interface'), path: '/settings?tab=interface', icon: FiSettings, group: t('navGroupPages', 'Pages') },
  { label: t('navLogs', 'Logs'), path: '/settings?tab=logs', icon: FiFileText, group: t('navGroupPages', 'Pages') },
  { label: t('addNewUser', 'Add user'), path: '/users?add=1', icon: FiPlus, group: t('navGroupPages', 'Pages') },
  ...(isAdmin ? [
    { label: t('navNodes', 'Nodes'), path: '/nodes', icon: FiServer, group: t('navGroupPages', 'Pages') },
    { label: t('addNewNode', 'Add node'), path: '/nodes?add=1', icon: FiPlus, group: t('navGroupPages', 'Pages') },
  ] : []),
];

const CommandPalette = ({ userRole }: { userRole?: any }) => {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState('');
  const [users, setUsers] = useState<any[]>([]);
  const [nodes, setNodes] = useState<any[]>([]);
  const [cursor, setCursor] = useState(0);

  useEffect(() => { setCursor(0); }, [query]);
  const inputRef = useRef<any>(null);
  const paletteRef = useRef<any>(null);
  const previousFocusRef = useRef<HTMLElement | null>(null);

  const isAdmin = Boolean(userRole);

  useEffect(() => {
    const onKey = (e: any) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        setOpen((o) => !o);
      } else if (e.key === 'Escape') {
        setOpen(false);
      }
    };
    const onOpen = () => setOpen(true);
    window.addEventListener('keydown', onKey);
    window.addEventListener('ovmanager:open-palette', onOpen);
    return () => {
      window.removeEventListener('keydown', onKey);
      window.removeEventListener('ovmanager:open-palette', onOpen);
    };
  }, []);

  const load = useCallback(async () => {
    try {
      const [u, n] = await Promise.all([
        apiClient.get('/users/'),
        ...(isAdmin ? [apiClient.get('/nodes/')] : [Promise.resolve(null)]),
      ]);
      setUsers(asList(u.data, 'users').slice(0, 50));
      setNodes(n ? asList(n.data, 'nodes').slice(0, 50) : []);
    } catch { /* palette stays usable with pages only */ }
  }, [isAdmin]);

  useEffect(() => {
    if (open) {
      setQuery('');
      setCursor(0);
      load();
    }
  }, [open, load]);

  // The palette lives in a portal outside #root; otherwise marking the app
  // root inert would disable the palette's own input and results.
  useEffect(() => {
    if (!open) return undefined;
    previousFocusRef.current = document.activeElement as HTMLElement | null;
    const unlock = lockOverlay();
    const focusTimer = window.setTimeout(() => inputRef.current?.focus(), 30);
    return () => {
      window.clearTimeout(focusTimer);
      unlock();
      previousFocusRef.current?.focus?.();
    };
  }, [open]);

  const q = query.trim().toLowerCase();
  const pages: any[] = PAGES(t, isAdmin);
  const matchedUsers = q ? users.filter((x: any) => `${x.name || ''} ${x.uuid || ''}`.toLowerCase().includes(q)) : [];
  const matchedNodes = q ? nodes.filter((x: any) => `${x.name || ''} ${x.address || ''}`.toLowerCase().includes(q)) : [];
  const matchedPages = q ? pages.filter((x: any) => x.label.toLowerCase().includes(q)) : pages;

  const results: any[] = [
    ...matchedPages.map((p) => ({ ...p, kind: 'page' })),
    ...matchedUsers.map((x) => ({ label: x.name, sub: t('palUser', 'User'), path: `/users?user=${x.uuid}`, icon: FiUsers, kind: 'user' })),
    ...matchedNodes.map((x) => ({ label: x.name, sub: t('palNode', 'Node'), path: `/nodes?node=${x.id}`, icon: FiFileText, kind: 'node' })),
  ];

  const go = (item: any) => {
    setOpen(false);
    navigate(item.path);
  };

  const onKeyDown = (e: any) => {
    if (e.key === 'Tab') {
      const palette = paletteRef.current;
      const focusable: any[] = palette ? Array.from(palette.querySelectorAll('button, [href], input, select, textarea, [tabindex]:not([tabindex="-1"])')).filter((el: any) => !el.disabled) : [];
      if (!focusable.length) { e.preventDefault(); return; }
      const first = focusable[0];
      const last = focusable[focusable.length - 1];
      if (e.shiftKey && document.activeElement === first) { e.preventDefault(); last.focus(); }
      else if (!e.shiftKey && document.activeElement === last) { e.preventDefault(); first.focus(); }
      return;
    }
    if (e.key === 'ArrowDown') { e.preventDefault(); setCursor((c) => results.length ? Math.min(c + 1, results.length - 1) : 0); }
    else if (e.key === 'ArrowUp') { e.preventDefault(); setCursor((c) => results.length ? Math.max(c - 1, 0) : 0); }
    else if (e.key === 'Enter' && results[cursor]) { go(results[cursor]); }
  };

  if (!open) return null;

  return createPortal(
    <div className="palette-overlay" role="presentation" onMouseDown={(e: any) => { if (e.target === e.currentTarget) setOpen(false); }}>
      <div ref={paletteRef} className="palette" role="dialog" aria-modal="true" aria-label={t('palTitle', 'Command palette')}>
        <div className="palette-input-row">
          <FiSearch className="palette-search-icon" aria-hidden="true" />
          <input
            ref={inputRef}
            className="palette-input"
            placeholder={t('palPlaceholder', 'Search pages, users, nodes…')}
            value={query}
            onChange={(e) => { setQuery(e.target.value); setCursor(0); }}
            onKeyDown={onKeyDown}
            aria-label={t('palPlaceholder', 'Search pages, users, nodes…')}
          />
          <kbd className="palette-kbd">{t('escKey', 'ESC')}</kbd>
        </div>
        <div className="palette-results" role="listbox" aria-label={t('palResults', 'Results')}>
          {results.length === 0 && (
            <div className="palette-empty">{t('palEmpty', 'No matches')}</div>
          )}
          {results.map((item: any, i: number) => {
            const Icon: any = item.icon;
            return (
              <button
                type="button"
                key={`${item.kind}-${item.path ?? item.label}`}
                role="option"
                aria-selected={i === cursor}
                className={`palette-item${i === cursor ? ' is-active' : ''}`}
                onMouseEnter={() => setCursor(i)}
                onClick={() => go(item)}
              >
                <span className="palette-item-icon" aria-hidden="true"><Icon /></span>
                <span className="palette-item-label">
                  {item.label}
                  {item.sub && <small>{item.sub}</small>}
                </span>
                <FiArrowUp className="palette-item-go" aria-hidden="true" />
              </button>
            );
          })}
        </div>
        <div className="palette-footer">
          <span><kbd>↑</kbd><kbd>↓</kbd> {t('palNav', 'Navigate')}</span>
          <span><kbd>↵</kbd> {t('palOpen', 'Open')}</span>
          <span><kbd>esc</kbd> {t('palClose', 'Close')}</span>
        </div>
      </div>
    </div>,
    document.body,
  );
};

export default CommandPalette;
