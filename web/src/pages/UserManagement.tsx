import { useState, useEffect, useMemo, useCallback, useRef } from 'react';
import { createPortal } from 'react-dom';
import type { MouseEvent as ReactMouseEvent } from 'react';
import { useSearchParams } from 'react-router-dom';
import {
  FiDownload, FiSearch, FiPlus, FiUsers,
  FiEdit2, FiActivity, FiTrash2, FiClock, FiUserCheck, FiUserX, FiRefreshCw, FiMoreHorizontal, FiWifiOff,
  FiSend, FiCopy, FiX, FiChevronDown, FiChevronUp,
} from 'react-icons/fi';
import apiClient from '../services/api';
import { asList } from '../utils/apiData';
import { useToast } from '../context/ToastContext';
import { useLive } from '../context/LiveContext';
import { useTranslation } from 'react-i18next';
import { daysUntil, fmtRelative, fmtDate } from '../utils/time';
import { userSignals, userStatusSortValue } from '../utils/userStatus';
import { setDisplayTimezone } from '../utils/displayTimezone';
import { formatBytesCompact } from '../utils/format';
import { buildSubscriptionLink } from '../utils/subscriptionLink';
import { errorMessageOf } from '../utils/errorMessage';
import { copyText } from '../utils/clipboard';
import { createQueuedRefresh } from '../utils/queuedRefresh';
import { userApiPath } from '../utils/userIdentifier';
import UserFormModal from '../components/UserFormModal';
import ExtendUserModal from '../components/ExtendUserModal';
import SelectNodeForDownloadModal from '../components/SelectNodeForDownloadModal';
import UserSessionsModal from '../components/UserSessionsModal';
import UserDetailModal from '../components/UserDetailModal';
import ConfirmModal from '../components/ConfirmModal';
import { Button, DataTable, EmptyState, ErrorState, PageHeader, UserStatusBadges } from '../components/ui';
import './UserManagement.css';

const PAGE_SIZE_KEY = 'ovmanager-ui-users-pagesize';
const SORT_KEY = 'ovmanager-ui-users-sort-v2';

const isExpiredAccount = (u: any) => userSignals(u).account === 'expired';
const AvatarSelect = ({ name, checked, onToggle }: { name: string; checked: boolean; onToggle: () => void }) => {
  const { t } = useTranslation();
  const label = t('selectUser', 'Select {{name}}', { name });
  return (
    <button
      type="button"
      role="checkbox"
      aria-checked={checked}
      aria-label={label}
      title={label}
      className={`um-avatar-select${checked ? ' is-selected' : ''}`}
      onClick={onToggle}
    >
      <span className="dt-avatar" aria-hidden="true">{String(name || '?').slice(0, 1).toUpperCase()}</span>
      <span className="um-avatar-checkmark" aria-hidden="true">✓</span>
    </button>
  );
};


const UserManagement = () => {
  const { t } = useTranslation();
  const { addToast } = useToast();
  const [searchParams, setSearchParams] = useSearchParams();
  const [users, setUsers] = useState<any[]>([]);
  const [isMobile, setIsMobile] = useState(() => typeof window !== 'undefined' && window.innerWidth < 768);
  const usersRef = useRef(users);
  const sessionsReqRef = useRef(0);
  useEffect(() => { usersRef.current = users; }, [users]);
  useEffect(() => {
    const onResize = () => setIsMobile(window.innerWidth < 768);
    window.addEventListener('resize', onResize);
    return () => window.removeEventListener('resize', onResize);
  }, []);
  const [subSettings, setSubSettings] = useState<any>(null);
  const [isAddModalOpen, setIsAddModalOpen] = useState(false);
  const [isEditModalOpen, setIsEditModalOpen] = useState(false);
  const [isExtendModalOpen, setIsExtendModalOpen] = useState(false);
  const [isDownloadModalOpen, setIsDownloadModalOpen] = useState(false);
  const [isSessionsModalOpen, setIsSessionsModalOpen] = useState(false);
  const [sessionDiagnostics, setSessionDiagnostics] = useState<any>(null);
  const [sessionLoading, setSessionLoading] = useState(false);
  const [sessionDisconnecting, setSessionDisconnecting] = useState(false);
  const isDisconnectingRef = useRef(false);
  const [sessionError, setSessionError] = useState('');
  const [isDetailModalOpen, setIsDetailModalOpen] = useState(false);
  const [selectedUser, setSelectedUser] = useState<any>(null);
  const [isLoading, setIsLoading] = useState(true);
  const [loadError, setLoadError] = useState(false);
  const [selected, setSelected] = useState(() => new Set<string>());
  const [bulkBusy, setBulkBusy] = useState(false);
  const [bulkMenuOpen, setBulkMenuOpen] = useState(false);
  const [lastDeleted, setLastDeleted] = useState<{ uuid: string; name: string } | null>(null);
  // Live payloads from the node event streams: per-user session counts and
  // the node's usage counters between billing passes. Rendering prefers these
  // over the last fetched row, so a badge flips or the bar moves without a
  // refetch.
  const [liveUsers, setLiveUsers] = useState<{ online: Record<string, number>; usage: Record<string, number> }>({ online: {}, usage: {} });
  const [rowMenu, setRowMenu] = useState<{ uuid: string; user: any; left: number; top?: number; bottom?: number } | null>(null);
  const rowMenuRef = useRef<HTMLDivElement | null>(null);

  const [sort, setSort] = useState<{ key: string; dir: string }>(() => {
    try {
      let raw = null;
      try { raw = JSON.parse(localStorage.getItem(SORT_KEY) || 'null'); } catch { raw = null; }
      if (raw?.key) return raw;
    } catch { /* ignore */ }
    return { key: 'id', dir: 'desc' };
  });
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(() => { try { return Number(localStorage.getItem(PAGE_SIZE_KEY) || 25) || 25; } catch { return 25; } });

  type UserConfirm = { open: boolean; title: string; message: string; onConfirm: (() => void | Promise<void>) | null; danger: boolean; confirmLabel: string | null };
  const [confirm, setConfirm] = useState<UserConfirm>({ open: false, title: '', message: '', onConfirm: null, danger: true, confirmLabel: null });
  const openConfirm = (title: string, message: string, onConfirm: () => void | Promise<void>, danger: boolean = true, confirmLabel: string | null = null) =>
    setConfirm({ open: true, title, message, onConfirm, danger, confirmLabel });
  const closeConfirm = () => setConfirm((c) => ({ ...c, open: false }));

  const fetchUsersWork = useCallback(async ({ background = false } = {}) => {
    setLoadError(false);
    if (!background) setIsLoading((prev) => (usersRef.current.length === 0 ? true : prev));
    try {
      const response = await apiClient.get('/users/', { silent: true });
      const list = asList(response.data, 'users');
      setUsers(list);
      setLoadError(false);
    } catch {
      setLoadError(true);
      if (!background) addToast(t('loadError', 'Failed to load users'), 'error');
    } finally {
      setIsLoading(false);
    }
  }, [addToast, t]);
  const fetchUsers = useMemo(() => createQueuedRefresh(fetchUsersWork), [fetchUsersWork]);

  const fetchSubSettings = useCallback(async () => {
    try {
      const res = await apiClient.get('/settings');
      const data = res.data?.data || res.data;
      // Store the settings even when there is no external subscription
      // prefix: the link falls back to the panel's own subscription page, and
      // the other fields here (expiry defaults) are needed either way.
      if (data) setSubSettings(data);
      if (data?.timezone) setDisplayTimezone(data.timezone);
    } catch { /* subscription links degrade to hidden, table still works */ }
  }, []);

  const { subscribe, streamConnected } = useLive();
  useEffect(() => {
    const u1 = subscribe('users.changed', () => fetchUsers({ background: true }));
    const u2 = subscribe('users.created', () => fetchUsers({ background: true }));
    const u3 = subscribe('users.deleted', () => fetchUsers({ background: true }));
    const u4 = subscribe('tick', () => fetchUsers({ background: true }));
    const u5 = subscribe('users.live', (data: any) => {
      setLiveUsers({
        online: (data?.online && typeof data.online === 'object') ? data.online : {},
        usage: (data?.usage && typeof data.usage === 'object') ? data.usage : {},
      });
    });
    const u6 = subscribe('users.session', (data: any) => {
      if (data?.op !== 'session') return;
      const name = typeof data?.name === 'string' ? data.name.trim() : '';
      // An unresolved CN can arrive as a placeholder or a raw id; the panel
      // backend now drops those, this keeps an older node quiet too.
      if (!name || /^(undefined|undef|undf)$/i.test(name)) return;
      if (data.action === 'connect') {
        addToast(t('liveConnectToast', '{{name}} connected', { name }), 'success');
      } else if (data.action === 'disconnect') {
        addToast(t('liveDisconnectToast', '{{name}} disconnected', { name }), 'info');
      } else if (data.action === 'reject') {
        addToast(t('liveRejectToast', '{{name}} connection rejected', { name }), 'warning');
      }
    });
    return () => { u1(); u2(); u3(); u4(); u5(); u6(); };
  }, [subscribe, fetchUsers, addToast, t]);

  // When the stream is healthy, keep this page fresh for older writers that do
  // not yet publish CRUD events. During an outage, LiveProvider's shared tick
  // already performs the fallback refresh, so don't run a second timer here.
  useEffect(() => {
    if (!streamConnected) return undefined;
    const id = setInterval(() => {
      if (document.visibilityState === 'visible') fetchUsers({ background: true });
    }, 10000);
    return () => clearInterval(id);
  }, [fetchUsers, streamConnected]);

  useEffect(() => { fetchUsers(); fetchSubSettings(); }, [fetchUsers, fetchSubSettings]);

  useEffect(() => {
    if (!lastDeleted) return undefined;
    const id = setTimeout(() => setLastDeleted(null), 10000);
    return () => clearTimeout(id);
  }, [lastDeleted]);

  useEffect(() => {
    if (selected.size === 0) setBulkMenuOpen(false);
  }, [selected.size]);

  const filterCounts = useMemo(() => {
    const c = (fn: (u: any) => boolean) => users.filter(fn).length;
    const notExpired = (u: any) => daysUntil(u.expiry_date) >= 0;
    return {
      all: users.length,
      active: c((u: any) => Boolean(u.is_active) && !userSignals(u).blocked),
      disabled: c((u: any) => !u.is_active && notExpired(u)),
      expiring: c((u: any) => { const d = daysUntil(u.expiry_date); return d > 0 && d <= 7; }),
      expired: c((u: any) => isExpiredAccount(u)),
      quota: c((u: any) => userSignals(u).outOfData),
    };
  }, [users]);

  const searchTerm = searchParams.get('q') || '';
  const view = searchParams.get('view') || 'all';
  const patchParams = useCallback((mutate: (p: URLSearchParams) => void) => {
    const next = new URLSearchParams(searchParams);
    mutate(next);
    setSearchParams(next, { replace: true });
  }, [searchParams, setSearchParams]);
  const [draft, setDraft] = useState(searchTerm);
  useEffect(() => { setDraft(searchTerm); }, [searchTerm]);
  useEffect(() => {
    if (draft === searchTerm) return undefined;
    const id = setTimeout(() => {
      setPage(1);
      patchParams((p) => { if (draft) p.set('q', draft); else p.delete('q'); });
    }, 275);
    return () => clearTimeout(id);
  }, [draft, searchTerm, patchParams]);
  const setSearchTerm = (value: string) => { setDraft(value); };
  const clearFilters = useCallback(() => {
    setDraft('');
    setPage(1);
    patchParams((p) => { p.delete('q'); p.delete('view'); });
  }, [patchParams]);
  const setView = (value: string) => { setPage(1); patchParams((p) => { if (value && value !== 'all') p.set('view', value); else p.delete('view'); }); };

  const filteredUsers = useMemo(() => {
    const term = searchTerm.trim().toLowerCase();
    return users.filter((user) => {
      if (term) {
        const hay = `${user.name || ''} ${user.uuid || ''} #${user.id || ''}`.toLowerCase();
        if (!hay.includes(term)) return false;
      }
      const remaining = daysUntil(user.expiry_date);
      if (view === 'active' && !(user.is_active && !userSignals(user).blocked)) return false;
      if (view === 'expiring') { if (!(remaining > 0 && remaining <= 7)) return false; }
      if (view === 'expired' && !isExpiredAccount(user)) return false;
      if (view === 'quota' && !userSignals(user).outOfData) return false;
      if (view === 'disabled' && !(!user.is_active && remaining >= 0)) return false;
      return true;
    });
  }, [users, searchTerm, view]);

  const sortedUsers = useMemo(() => {
    const arr = [...filteredUsers];
    const { key, dir } = sort;
    const mul = dir === 'desc' ? -1 : 1;
    const val = (u: any) => {
      switch (key) {
        case 'name': return (u.name || '').toLowerCase();
        case 'expiry_date': return u.expiry_date || '9999';
        case 'used': return Number(u.used || 0);
        case 'total': return u.total == null ? Infinity : Number(u.total);
        case 'active_connections': return Number(u.active_connections || 0);
        case 'last_online': return u.last_online || '';
        case 'status': return userStatusSortValue(u);
        default: return u[key];
      }
    };
    arr.sort((a, b) => {
      const va = val(a); const vb = val(b);
      if (va < vb) return -1 * mul;
      if (va > vb) return 1 * mul;
      return String(a.name || '').localeCompare(String(b.name || ''));
    });
    return arr;
  }, [filteredUsers, sort]);

  const pagedUsers = useMemo(() => {
    const start = (page - 1) * pageSize;
    return sortedUsers.slice(start, start + pageSize);
  }, [sortedUsers, page, pageSize]);

  useEffect(() => {
    const totalPages = Math.max(1, Math.ceil(sortedUsers.length / pageSize));
    if (page > totalPages) setPage(totalPages);
  }, [sortedUsers.length, pageSize, page]);

  useEffect(() => {
    setSelected((prev) => {
      const ids = new Set(sortedUsers.map((u) => String(u.uuid)));
      const next = new Set([...prev].filter((k) => ids.has(k)));
      return next.size === prev.size ? prev : next;
    });
  }, [sortedUsers]);

  const onSort = useCallback((key: string) => {
    setSort((prev) => {
      const next = prev.key === key
        ? { key, dir: prev.dir === 'asc' ? 'desc' : 'asc' }
        : { key, dir: 'asc' };
      try { localStorage.setItem(SORT_KEY, JSON.stringify(next)); } catch { /* blocked storage */ }
      return next;
    });
  }, []);

  useEffect(() => {
    const uuid = searchParams.get('user');
    if (!uuid || users.length === 0) return;
    const found = users.find((u) => String(u.uuid) === String(uuid));
    if (found) {
      setSelectedUser(found);
      setIsDetailModalOpen(true);
      patchParams((p) => p.delete('user'));
    }
  }, [searchParams, users, patchParams]);

  const getSubscriptionLink = useCallback((user: any) => {
    if (!user?.sub_token || !subSettings) return '';
    return buildSubscriptionLink(
      window.location.origin,
      subSettings.subscription_url_prefix || '',
      subSettings.subscription_path || 'sub',
      user.sub_token,
    );
  }, [subSettings]);

  const handleToggleStatus = useCallback(async (user: any) => {
    const next = !user.is_active;
    try {
      const res = await apiClient.put(`${userApiPath(user)}/status`, { name: user.name, status: next });
      if (res.data?.success) {
        addToast(t(next ? 'userEnabled' : 'userDisabled', next ? 'User {{name}} enabled.' : 'User {{name}} disabled.', { name: user.name }), 'success');
      } else {
        addToast(res.data?.msg || t('error'), 'error');
      }
      fetchUsers({ background: true });
    } catch (e) {
      addToast(errorMessageOf(e, t('error')), 'error');
    }
  }, [addToast, fetchUsers, t]);

  const handleKick = useCallback((user: any) => {
    openConfirm(
      t('kick', 'Kick'),
      t('confirmKick', 'Disconnect {{name}} from all nodes now?', { name: user.name }),
      async () => {
        try {
          const res = await apiClient.post(`${userApiPath(user)}/kick`);
          const kicked = res.data?.data?.kicked ?? 0;
          addToast(t('kickedDone', '{{count}} session(s) terminated.', { count: kicked }), 'success');
        } catch (e) {
          addToast(errorMessageOf(e, t('error')), 'error');
        }
      },
      false,
      t('kick', 'Kick')
    );
  }, [addToast, t]);

  const deleteTimer = useRef<any>(null);
  const handleDelete = useCallback((user: any) => {
    openConfirm(
      t('deleteUser', 'Delete user'),
      t('confirmDelete', 'Delete {{name}} and all their data?', { name: user.name }),
      () => {
        setLastDeleted({ uuid: user.uuid, name: user.name });
        setSelected((prev) => { const n = new Set(prev); n.delete(String(user.uuid)); return n; });
        // Defer the actual delete by 10s so the user can undo.
        if (deleteTimer.current) clearTimeout(deleteTimer.current);
        deleteTimer.current = setTimeout(async () => {
          try {
            await apiClient.delete(userApiPath(user));
          } catch (e) { addToast(errorMessageOf(e, t('error')), 'error'); }
          setLastDeleted(null);
          fetchUsers({ background: true });
        }, 10000);
      },
      true,
      t('deleteUser')
    );
  }, [addToast, fetchUsers, t]);

  const handleUndoDelete = useCallback(() => {
    if (deleteTimer.current) { clearTimeout(deleteTimer.current); deleteTimer.current = null; }
    setLastDeleted(null);
    fetchUsers({ background: true });
  }, [fetchUsers]);

  const handleDismissDelete = useCallback(async () => {
    if (!lastDeleted) return;
    if (deleteTimer.current) { clearTimeout(deleteTimer.current); deleteTimer.current = null; }
    try {
      // Find the user to delete (by uuid) — re-fetch path from lastDeleted
      await apiClient.delete(`/users/${lastDeleted.uuid}`);
    } catch (e) { addToast(errorMessageOf(e, t('error')), 'error'); }
    setLastDeleted(null);
    fetchUsers({ background: true });
  }, [lastDeleted, addToast, fetchUsers, t]);



  const handleExtend = useCallback(async (user: any, { days, bytes }: { days: any; bytes: any }) => {
    const res = await apiClient.post(`${userApiPath(user)}/extend`, { days, bytes });
    if (res.data?.success) {
      addToast(t('extended', 'User {{name}} extended.', { name: user.name }), 'success');
      fetchUsers({ background: true });
    } else {
      throw new Error(res.data?.msg || t('error'));
    }
  }, [addToast, fetchUsers, t]);

  const handleShowSessions = useCallback(async (user: any) => {
    setSelectedUser(user);
    setSessionLoading(true);
    setSessionError('');
    setSessionDiagnostics(null);
    setIsSessionsModalOpen(true);
    const reqId = ++sessionsReqRef.current;
    try {
      const res = await apiClient.get(`${userApiPath(user)}/sessions`);
      if (reqId !== sessionsReqRef.current) return;
      setSessionDiagnostics(res.data?.data || res.data);
    } catch (e) {
      if (reqId !== sessionsReqRef.current) return;
      setSessionError(errorMessageOf(e, t('error')));
    } finally {
      if (reqId === sessionsReqRef.current) setSessionLoading(false);
    }
  }, [t]);

  const handleDisconnect = useCallback(async () => {
    if (!selectedUser || isDisconnectingRef.current) return;
    isDisconnectingRef.current = true;
    setSessionDisconnecting(true);
    try {
      const res = await apiClient.post(`${userApiPath(selectedUser)}/kick`);
      if (res.data?.success === false) throw new Error(res.data?.msg || t('error'));
      const kicked = res.data?.data?.kicked ?? 0;
      addToast(t('kickedDone', '{{count}} session(s) terminated.', { count: kicked }), 'success');
      const refreshed = await apiClient.get(`${userApiPath(selectedUser)}/sessions`).catch(() => null);
      if (refreshed) setSessionDiagnostics(refreshed.data?.data || refreshed.data);
      fetchUsers({ background: true });
    } catch (e) {
      addToast(errorMessageOf(e, t('error')), 'error');
    } finally {
      isDisconnectingRef.current = false;
      setSessionDisconnecting(false);
    }
  }, [selectedUser, addToast, fetchUsers, t]);

  const handleEdit = useCallback((user: any) => {
    setSelectedUser(user);
    setIsEditModalOpen(true);
  }, []);

  const handleOpenDownloadModal = useCallback((user: any) => {
    setSelectedUser(user);
    setIsDownloadModalOpen(true);
  }, []);

  const handleUserClick = useCallback((user: any) => {
    setSelectedUser(user);
    setIsDetailModalOpen(true);
  }, []);

  const handleResetUsage = useCallback(async (user: any) => {
    openConfirm(
      t('resetUsage'),
      t('confirmResetUsage', 'Reset all usage data for "{{name}}"? This cannot be undone.', { name: user.name }),
      async () => {
        try {
          const res = await apiClient.post(`${userApiPath(user)}/reset-usage`);
          addToast(res.data?.success ? t('usageResetSuccess', 'Usage for {{name}} has been reset.', { name: user.name }) : (res.data?.msg || t('error')), res.data?.success ? 'success' : 'error');
          fetchUsers({ background: true });
        } catch (e) { addToast(errorMessageOf(e, t('error')), 'error'); fetchUsers({ background: true }); }
      },
      false,
      t('resetUsage')
    );
  }, [addToast, fetchUsers, t]);

  const runBulk = useCallback(async (op: string, label: string) => {
    if (selected.size === 0) return;
    setBulkBusy(true);
    const ids = [...selected];
    let ok = 0; let fail = 0;
    const byUuid = new Map(users.map((u) => [String(u.uuid), u]));
    if (op === 'purge') {
      // Server-side bulk delete through the panel's own delete path (session
      // revoke + node fan-out included); one request instead of a per-row loop.
      try {
        const res = await apiClient.post('/users/purge', { user_ids: ids });
        ok = res.data?.data?.deleted ?? 0;
        fail = ids.length - ok;
      } catch { fail = ids.length; }
      setSelected(new Set());
      setBulkBusy(false);
      fetchUsers({ background: true });
      addToast(
        fail === 0
          ? t('purgeDone', 'Deleted {{count}} user(s).', { count: ok })
          : t('bulkPartial', '{{label}}: {{ok}} done, {{fail}} failed.', { label, ok, fail }),
        fail === 0 ? 'success' : 'warning'
      );
      return;
    }
    for (const uuid of ids) {
      const u = byUuid.get(String(uuid));
      if (!u) { fail += 1; continue; }
      try {
        let res: any;
        if (op === 'delete') res = await apiClient.delete(userApiPath(u));
        else if (op === 'enable') res = await apiClient.put(`${userApiPath(u)}/status`, { name: u.name, status: true });
        else if (op === 'disable') res = await apiClient.put(`${userApiPath(u)}/status`, { name: u.name, status: false });
        else if (op === 'reset') res = await apiClient.post(`${userApiPath(u)}/reset-usage`);
        else if (op === 'extend30') res = await apiClient.post(`${userApiPath(u)}/extend`, { days: 30, bytes: 0 });
        // A refused change answers HTTP 200 with {success:false}: that is a
        // failure, not a done.
        if (res?.data?.success === false) { fail += 1; } else { ok += 1; }
      } catch { fail += 1; }
    }
    setBulkBusy(false);
    if (op === 'delete') setSelected(new Set());
    fetchUsers({ background: true });
    addToast(
      fail === 0
        ? t('bulkDone', '{{label}}: {{ok}} done.', { label, ok })
        : t('bulkPartial', '{{label}}: {{ok}} done, {{fail}} failed.', { label, ok, fail }),
      fail === 0 ? 'success' : 'warning'
    );
  }, [selected, users, fetchUsers, addToast, t]);

  const confirmBulk = (op: string, titleKey: string, msgKey: string, label: string) => {
    setBulkMenuOpen(false);
    openConfirm(
      t(titleKey, label) as string,
      t(msgKey, `${label} {{count}} selected users?`, { count: selected.size }) as string,
      () => runBulk(op, label),
      op === 'delete',
      label
    );
  };

  const anySelectedDisabled = useMemo(
    () => users.some((u) => selected.has(String(u.uuid)) && u.is_active === false),
    [users, selected],
  );

  const selectedExpiredCount = useMemo(
    () => users.filter((u) => selected.has(String(u.uuid)) && isExpiredAccount(u)).length,
    [users, selected],
  );

  const keepOneUser = users.length <= 1;
  const bulkDeletesAll = users.length > 0 && selected.size >= users.length;

  const openRowMenu = useCallback((e: ReactMouseEvent<HTMLButtonElement>, user: any) => {
    if (rowMenu?.uuid === String(user.uuid)) { setRowMenu(null); return; }
    const rect = e.currentTarget.getBoundingClientRect();
    const width = 200;
    const openUp = rect.bottom + 240 + 8 > window.innerHeight;
    setRowMenu({
      uuid: String(user.uuid),
      user,
      left: Math.max(8, Math.min(rect.left, window.innerWidth - width - 8)),
      ...(openUp ? { bottom: window.innerHeight - rect.top + 4 } : { top: rect.bottom + 4 }),
    });
  }, [rowMenu]);

  useEffect(() => {
    if (!rowMenu) return undefined;
    const close = (e: Event) => {
      // A drag that selects text can end outside the menu; that is not a
      // dismiss gesture.
      if (window.getSelection()?.toString()) return;
      const el = e.target as HTMLElement | null;
      if (el && (el.closest('.um-rowmenu-panel') || el.closest('.um-rowmenu-trigger'))) return;
      setRowMenu(null);
    };
    const items = () => Array.from(rowMenuRef.current?.querySelectorAll<HTMLButtonElement>('[role="menuitem"]') || []);
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') { setRowMenu(null); return; }
      const list = items();
      if (!list.length) return;
      const idx = list.indexOf(document.activeElement as HTMLButtonElement);
      if (e.key === 'ArrowDown') { e.preventDefault(); list[(idx + 1) % list.length].focus(); }
      else if (e.key === 'ArrowUp') { e.preventDefault(); list[(idx - 1 + list.length) % list.length].focus(); }
      else if (e.key === 'Home') { e.preventDefault(); list[0].focus(); }
      else if (e.key === 'End') { e.preventDefault(); list[list.length - 1].focus(); }
    };
    document.addEventListener('mousedown', close);
    document.addEventListener('keydown', onKey);
    window.addEventListener('resize', close);
    window.addEventListener('scroll', close, true);
    const focusTimer = window.setTimeout(() => items()[0]?.focus(), 0);
    return () => {
      window.clearTimeout(focusTimer);
      document.removeEventListener('mousedown', close);
      document.removeEventListener('keydown', onKey);
      window.removeEventListener('resize', close);
      window.removeEventListener('scroll', close, true);
    };
  }, [rowMenu]);

  const selectUser = useCallback((uuid: string, checked: boolean) => {
    setSelected((prev) => {
      const next = new Set(prev);
      if (checked) next.add(uuid);
      else next.delete(uuid);
      return next;
    });
  }, []);

  const columns = useMemo(() => [
    {
      key: 'name', label: t('th_username', 'Username'), sortable: true,
      render: (u: any) => {
        const uuid = String(u.uuid);
        return (
          <span className="um-name-cell">
            <AvatarSelect name={u.name} checked={selected.has(uuid)} onToggle={() => selectUser(uuid, !selected.has(uuid))} />
            <button
              type="button"
              className="dt-rowlink"
              onClick={() => handleUserClick(u)}
              title={`${u.name ?? ''} · ${u.uuid}`}
            >
              <span className="dt-cell-main">
                <span className="um-cell-main-text">
              <span className="dt-cell-title">
                {u.name}
                {u.telegram_linked && (
                  <FiSend
                    className="um-tg-badge"
                    size={12}
                    aria-label={t('telegramLinked', 'Linked to Telegram')}
                    title={t('telegramLinked', 'Linked to Telegram')}
                  />
                )}
              </span>
                  <span className="dt-cell-sub um-cell-id">#{u.id}</span>
                </span>
              </span>
            </button>
          </span>
        );
      },
    },
    {
      key: 'status', label: t('th_status', 'Status'), sortable: true,
      render: (u: any) => <UserStatusBadges user={u} />,
    },
    {
      key: 'used', label: t('th_dataUsed', 'Data used'), sortable: true,
      render: (u: any) => {
        // The node's live counter is authoritative between billing passes;
        // never let it move the bar backwards (the panel may bill more than
        // the node reports after a node-side usage reset).
        const used = Math.max(Number(u.used || 0), Number(liveUsers.usage[u.name] || 0));
        const total = u.total == null || Number(u.total) === 0 ? null : Number(u.total);
        const pct = total ? Math.min(100, Math.round((used / total) * 100)) : 0;
        return (
          <span className="dt-usage">
            <span className="dt-usage-bar" aria-hidden="true">
              <span className={`dt-usage-fill${pct >= 95 ? ' is-danger' : pct >= 85 ? ' is-warn' : ''}`} style={{ width: `${total ? pct : 0}%` }} />
            </span>
            <span className="dt-num">
              {formatBytesCompact(used)}{total ? ` / ${formatBytesCompact(total)}` : <>{' / '}<span className="um-data-total">∞</span></>}
            </span>
          </span>
        );
      },
    },
    {
      key: 'active_connections', label: t('th_sessions', 'Sessions'), sortable: true, className: 'dt-num', hideOnMobile: true,
      render: (u: any) => {
        const active = Number(u.active_connections || 0);
        const max = Number(u.max_logins ?? 0);
        // A failed/expired session stays in the node's status file until
        // keepalive reaps it. Showing "3/2" reads like a broken limit, so
        // display the admitted count and mark the extra rows as pending.
        if (max > 0 && active > max) {
          return (
            <span className="dt-num um-limit-cell" title={t('limitPendingHint', '{{count}} extra session(s) are still registered by the node (failed or expired connections). They are released automatically; new connections are admitted up to the limit.', { count: active - max })}>
              {max}/{max}{' '}
              <span className="um-limit-over">{t('limitPendingCount', '+{{count}} pending', { count: active - max })}</span>
            </span>
          );
        }
        return `${active}/${u.max_logins === 0 ? '∞' : (u.max_logins ?? '—')}`;
      },
    },
    {
      key: 'expiry_date', label: t('th_expiryDate', 'Expiry'), sortable: true,
      render: (u: any) => {
        const d = daysUntil(u.expiry_date);
        return (
          <span className={d >= 0 && d <= 7 ? 'expiry-soon' : ''} title={fmtDate(u.expiry_date)}>
            {fmtDate(u.expiry_date)}
            {d !== Infinity && (
              <span className="dt-cell-sub" style={{ display: 'block' }}>
                {d < 0 ? t('expiredAgoShort', '{{days}}d ago', { days: Math.abs(d) }) : t('expiresInShort', '{{days}}d left', { days: d })}
              </span>
            )}
          </span>
        );
      },
    },
    {
      key: 'last_online', label: t('th_lastOnline', 'Last online'), sortable: true, hideOnMobile: true,
      render: (u: any) => {
        // Live session count wins when the streams have reported it; the
        // fetched row is the initial fallback until the first frame arrives.
        const liveCount = liveUsers.online[u.name];
        const isOnline = liveCount != null
          ? Number(liveCount) > 0
          : Boolean(u.online) || Number(u.active_connections || 0) > 0;
        return (
          <span className="dt-num um-last-online">
            <span className={`um-live-dot${isOnline ? ' is-on' : ''}`} aria-hidden="true" />
            {isOnline ? (
              <span className="um-status-online">{t('statusOnline', 'Online')}</span>
            ) : u.last_online ? (
              fmtRelative(u.last_online)
            ) : (
              t('never', 'Never')
            )}
          </span>
        );
      },
    },
    {
      key: 'actions', label: t('th_actions', 'Actions'),
      render: (u: any) => (
        <span className="dt-actions" role="group" aria-label={`${u.name} ${t('actions', 'Actions')}`}>
          <button type="button" className="dt-icon-btn" title={t('rowEdit', 'Edit')} aria-label={`${t('rowEdit', 'Edit')} ${u.name}`} onClick={() => handleEdit(u)}><FiEdit2 size={16} /></button>
          <button type="button" className="dt-icon-btn is-danger" title={keepOneUser ? t('keepOneUser', 'You must keep at least one user') : t('rowDelete', 'Delete')} aria-label={`${t('rowDelete', 'Delete')} ${u.name}`} disabled={keepOneUser} onClick={() => handleDelete(u)}><FiTrash2 size={16} /></button>
          <button
            type="button"
            className="dt-icon-btn um-rowmenu-trigger"
            aria-haspopup="menu"
            aria-expanded={rowMenu?.uuid === String(u.uuid)}
            title={t('moreActions', 'More actions')}
            aria-label={`${t('moreActions', 'More actions')} ${u.name}`}
            onClick={(e) => openRowMenu(e, u)}
          >
            <FiMoreHorizontal size={16} />
          </button>
        </span>
      ),
    },
  ], [t, rowMenu, openRowMenu, handleUserClick, handleEdit, handleDelete, keepOneUser, liveUsers, selected, selectUser]);

  const allPageKeys = pagedUsers.map((u) => String(u.uuid));
  const allSelected = allPageKeys.length > 0 && allPageKeys.every((k) => selected.has(k));
  const totalPages = Math.max(1, Math.ceil(sortedUsers.length / pageSize));

  const renderMobileUser = (u: any) => {
    const used = Math.max(Number(u.used || 0), Number(liveUsers.usage[u.name] || 0));
    const total = u.total == null || Number(u.total) === 0 ? null : Number(u.total);
    const d = daysUntil(u.expiry_date);
    const sig = userSignals(u);
    const liveCount = liveUsers.online[u.name];
    const isOnline = liveCount != null
      ? Number(liveCount) > 0
      : Boolean(u.online) || Number(u.active_connections || 0) > 0;
    const lastSeen = isOnline
      ? t('statusOnline', 'Online')
      : u.last_online ? fmtRelative(u.last_online) : t('never', 'Never');
    const state = sig.account === 'expired'
      ? { tone: 'danger', label: t('expired', 'Expired') }
      : sig.outOfData
        ? { tone: 'warn', label: t('outOfData', 'Out of data') }
        : sig.account === 'disabled'
          ? { tone: 'muted', label: t('disabled', 'Disabled') }
          : sig.account === 'expiring'
            ? { tone: 'warn', label: t('expiringSoon', 'Expiring soon') }
            : isOnline
              ? { tone: 'ok', label: t('statusOnline', 'Online') }
              : { tone: 'muted', label: t('statusOffline', 'Offline') };
    const uuid = String(u.uuid);
    return (
      <article className={`um-mobile-card${selected.has(uuid) ? ' is-selected' : ''}`} key={uuid}>
        <div className="um-mobile-head">
          <AvatarSelect name={u.name} checked={selected.has(uuid)} onToggle={() => selectUser(uuid, !selected.has(uuid))} />
          <button type="button" className="um-mobile-id" onClick={() => handleUserClick(u)} title={`${u.name ?? ''} · ${u.uuid}`}>
            <span className="um-mobile-name-wrap">
              <span className="um-mobile-name">
                {u.name}
                {u.telegram_linked && (
                  <FiSend className="um-tg-badge" size={12} aria-label={t('telegramLinked', 'Linked to Telegram')} />
                )}
              </span>
              <span className="um-mobile-id-sub">#{u.id}</span>
            </span>
          </button>
          <span className={`um-mobile-state is-${state.tone}`} title={lastSeen}>
            <span className="um-mobile-state-dot" aria-hidden="true" />
            {state.label}
          </span>
          <button
            type="button"
            className="dt-icon-btn um-rowmenu-trigger um-mobile-more"
            aria-haspopup="menu"
            aria-expanded={rowMenu?.uuid === uuid}
            title={t('moreActions', 'More actions')}
            aria-label={`${t('moreActions', 'More actions')} ${u.name}`}
            onClick={(e) => openRowMenu(e, u)}
          >
            <FiMoreHorizontal size={16} />
          </button>
        </div>

        <button type="button" className="um-mobile-summary" onClick={() => handleUserClick(u)}>
          <span className="um-mobile-usage-row">
            <span className="um-mobile-usage-numbers">
              {formatBytesCompact(used)}{total ? ` / ${formatBytesCompact(total)}` : <>{' / '}<span className="um-data-total">∞</span></>}
            </span>
            <span className={`um-mobile-expiry${d >= 0 && d <= 7 ? ' expiry-soon' : ''}`} title={fmtDate(u.expiry_date)}>
              {d === Infinity
                ? t('unlimited', 'Unlimited')
                : d < 0
                  ? t('expiredAgoShort', '{{days}}d ago', { days: Math.abs(d) })
                  : t('expiresInShort', '{{days}}d left', { days: d })}
            </span>
            <span className="um-mobile-last" title={`${t('th_lastOnline', 'Last online')}: ${lastSeen}`}>
              <span className={`um-live-dot${isOnline ? ' is-on' : ''}`} aria-hidden="true" />
              {lastSeen}
            </span>
          </span>
        </button>
      </article>
    );
  };

  const renderBulkActions = (sheet: boolean) => (
    <>
      <Button size="sm" disabled={bulkBusy || anySelectedDisabled} icon={<FiClock size={14} aria-hidden="true" />} onClick={() => confirmBulk('extend30', 'extend', 'confirmBulkExtend', t('extend30d', 'Extend +30 days'))}>{t('extend30d', 'Extend +30 days')}</Button>
      <Button size="sm" disabled={bulkBusy} icon={<FiUserCheck size={14} aria-hidden="true" />} onClick={() => confirmBulk('enable', 'enableUsers', 'confirmBulkEnable', t('enable', 'Enable'))}>{t('enable', 'Enable')}</Button>
      <Button size="sm" disabled={bulkBusy} icon={<FiUserX size={14} aria-hidden="true" />} onClick={() => confirmBulk('disable', 'disableUsers', 'confirmBulkDisable', t('disable', 'Disable'))}>{t('disable', 'Disable')}</Button>
      <Button size="sm" disabled={bulkBusy} icon={<FiRefreshCw size={14} aria-hidden="true" />} onClick={() => confirmBulk('reset', 'resetUsage', 'confirmBulkReset', t('resetUsageButton', 'Reset usage'))}>{t('resetUsageButton', 'Reset usage')}</Button>
      {selectedExpiredCount > 0 && (
        <Button size="sm" variant="danger" disabled={bulkBusy} icon={<FiTrash2 size={14} aria-hidden="true" />} onClick={() => confirmBulk('purge', 'purgeExpired', 'confirmPurgeExpired', t('purgeExpired', 'Delete expired'))}>{t('purgeExpired', 'Delete expired')} ({selectedExpiredCount})</Button>
      )}
      <Button className={sheet ? 'um-bulkbar-delete' : undefined} size="sm" variant="danger" disabled={bulkBusy || bulkDeletesAll} title={bulkDeletesAll ? t('keepOneUser', 'You must keep at least one user') : undefined} icon={<FiTrash2 size={14} aria-hidden="true" />} onClick={() => confirmBulk('delete', 'deleteUsers', 'confirmBulkDelete', t('delete', 'Delete'))}>{t('delete', 'Delete')}</Button>
    </>
  );

  return (
    <div id="users-view" className={`view um-page${selected.size > 0 ? ' has-selection' : ''}`}>
      <PageHeader
        title={t('users')}
        icon={<FiUsers aria-hidden="true" />}
        meta={(
          <span className="um-meta">
            <strong>{filteredUsers.length}</strong> {filteredUsers.length === 1 ? t('resultOne', 'result') : t('resultsMany', 'results')}
          </span>
        )}
        actions={(
          <Button variant="primary" icon={<FiPlus size={14} aria-hidden="true" />} onClick={() => setIsAddModalOpen(true)}>
            {t('addUser')}
          </Button>
        )}
      />

      <div className="um-toolbar">
        <label className="um-search">
          <FiSearch className="um-search-icon" aria-hidden="true" />
          <input
            type="search"
            className="ui-input um-search-input"
            placeholder={t('searchByUsername')}
            value={draft}
            onChange={(e) => setSearchTerm(e.target.value)}
            aria-label={t('searchByUsername')}
          />
        </label>
        <div className="um-filters" role="group" aria-label={t('userFilters', 'User filters')}>
          {[
            { id: 'all', label: t('filterAll', 'All') },
            { id: 'active', label: t('filterActive', 'Active') },
            { id: 'disabled', label: t('filterDisabled', 'Disabled') },
            { id: 'expiring', label: t('filterExpiring', 'Expiring') },
            { id: 'expired', label: t('filterExpired', 'Expired') },
            { id: 'quota', label: t('filterOutOfData', 'Out of data') },
          ].map((f) => (
            <button key={f.id} type="button" className={`um-chip${view === f.id ? ' is-active' : ''}`} aria-pressed={view === f.id} onClick={() => setView(f.id)}>
              {f.label} <span className="um-chip-count">{(filterCounts as Record<string, number>)[f.id] ?? 0}</span>
            </button>
          ))}
          {(searchTerm || view !== 'all') && (
            <button type="button" className="um-clear" onClick={clearFilters}>
              {t('clear', 'Clear')}
            </button>
          )}
          {!isMobile && pagedUsers.length > 0 && !allSelected && (
            <button
              type="button"
              className="um-clear um-select-page"
              onClick={() => setSelected((prev) => {
                const next = new Set(prev);
                allPageKeys.forEach((k) => next.add(k));
                return next;
              })}
            >
              {t('selectPage', 'Select page')}
            </button>
          )}
        </div>
      </div>

      {lastDeleted && (
        <div className="um-bulkbar" role="status" aria-live="polite">
          <span>{t('userDeletedUndo', 'User {{name}} deleted', { name: lastDeleted.name })}</span>
          <Button size="sm" onClick={handleUndoDelete}>{t('undo', 'Undo')}</Button>
          <Button size="sm" variant="ghost" onClick={handleDismissDelete} aria-label={t('dismiss', 'Dismiss')}>✕</Button>
        </div>
      )}

      {selected.size > 0 && createPortal(
        <div className="um-bulkbar um-bulkbar--floating" role="toolbar" aria-label={t('bulkActions', 'Bulk actions')}>
          {isMobile ? (
            <>
              <div className="um-bulkbar-head">
                <strong>{t('selectedCount', '{{count}} selected', { count: selected.size })}</strong>
                <Button
                  size="sm"
                  iconRight={bulkMenuOpen ? <FiChevronDown size={14} aria-hidden="true" /> : <FiChevronUp size={14} aria-hidden="true" />}
                  aria-expanded={bulkMenuOpen}
                  aria-controls={bulkMenuOpen ? 'um-bulk-actions' : undefined}
                  onClick={() => setBulkMenuOpen((v) => !v)}
                >
                  {t('actions', 'Actions')}
                </Button>
                <button type="button" className="um-bulkbar-clear" onClick={() => setSelected(new Set())} aria-label={t('clear', 'Clear')} title={t('clear', 'Clear')}>
                  <FiX size={16} aria-hidden="true" />
                </button>
              </div>
              {bulkMenuOpen && (
                <div id="um-bulk-actions" className="um-bulkbar-sheet">
                  {renderBulkActions(true)}
                </div>
              )}
            </>
          ) : (
            <>
              <strong>{t('selectedCount', '{{count}} selected', { count: selected.size })}</strong>
              <div className="um-bulkbar-actions">
                {renderBulkActions(false)}
              </div>
              <button type="button" className="um-bulkbar-clear" onClick={() => setSelected(new Set())} aria-label={t('clear', 'Clear')} title={t('clear', 'Clear')}>
                <FiX size={16} aria-hidden="true" />
              </button>
            </>
          )}
        </div>,
        document.body,
      )}

      {keepOneUser && !isLoading && (
        <p className="um-note" role="note">
          {t('keepOneUserHint', 'Delete is disabled until another user exists — the panel must keep at least one.')}
        </p>
      )}

      {isLoading && users.length === 0 ? (
        isMobile ? (
          <div className="um-mobile-list um-mobile-list--loading" role="status" aria-busy="true">{t('loading', 'Loading…')}</div>
        ) : (
          <DataTable columns={columns} rows={[]} loading />
        )
      ) : loadError ? (
        <ErrorState title={t('loadError')} message={t('loadErrorDetail')} onRetry={() => fetchUsers()} retryLabel={t('retry')} />
      ) : users.length === 0 ? (
        <EmptyState title={t('noUsersTitle')} description={t('noUsersBody')} actionLabel={t('addNewUser')} onAction={() => setIsAddModalOpen(true)} />
      ) : filteredUsers.length === 0 ? (
        <EmptyState
          title={t('noMatchesTitle', 'No matching users')}
          description={t('noMatchesBody', 'Try a different search term or clear the active filter.')}
          actionLabel={t('clearFilters', 'Clear filters')}
          onAction={clearFilters}
        />
      ) : isMobile ? (
        <div className="um-mobile-list">
          {pagedUsers.map(renderMobileUser)}
          {totalPages > 1 && (
            <div className="um-mobile-pager">
              <button type="button" className="btn btn-sm btn-secondary" disabled={page <= 1} onClick={() => setPage((p) => Math.max(1, p - 1))}>{t('prev', 'Previous')}</button>
              <span>{t('pageOf', 'Page {{page}} of {{total}}', { page, total: totalPages })}</span>
              <button type="button" className="btn btn-sm btn-secondary" disabled={page >= totalPages} onClick={() => setPage((p) => Math.min(totalPages, p + 1))}>{t('next', 'Next')}</button>
            </div>
          )}
        </div>
      ) : (
        <div className="um-desktop-table">
            <DataTable
              columns={columns}
              rows={pagedUsers}
              rowKey={(r) => String(r.uuid)}
              sortKey={sort.key}
              sortDir={sort.dir}
              onSort={onSort}
              selectedKeys={selected}
              onRowClick={(row) => handleUserClick(row)}
              page={page}
              pageSize={pageSize}
              total={sortedUsers.length}
              onPageChange={setPage}
              onPageSizeChange={(n) => { setPageSize(n); try { localStorage.setItem(PAGE_SIZE_KEY, String(n)); } catch { /* blocked storage */ } setPage(1); }}
              caption={t('users', 'Users')}
            />
        </div>
      )}

      {rowMenu && createPortal(
        <div
          ref={rowMenuRef}
          className="um-rowmenu-panel"
          role="menu"
          aria-label={t('moreActions', 'More actions')}
          style={{ left: rowMenu.left, top: rowMenu.top, bottom: rowMenu.bottom }}
        >
          {isMobile && (
            <>
              <button type="button" role="menuitem" className="um-rowmenu-item" onClick={() => { setRowMenu(null); handleEdit(rowMenu.user); }}><FiEdit2 size={14} aria-hidden="true" /> {t('rowEdit', 'Edit')}</button>
              <button type="button" role="menuitem" className="um-rowmenu-item is-danger" disabled={keepOneUser} onClick={() => { setRowMenu(null); handleDelete(rowMenu.user); }}><FiTrash2 size={14} aria-hidden="true" /> {t('rowDelete', 'Delete')}</button>
            </>
          )}
          <button type="button" role="menuitem" className="um-rowmenu-item" onClick={() => { setRowMenu(null); handleOpenDownloadModal(rowMenu.user); }}><FiDownload size={14} aria-hidden="true" /> {t('downloadConfig', 'Get Config')}</button>
          <button type="button" role="menuitem" className="um-rowmenu-item" onClick={() => { setRowMenu(null); setSelectedUser(rowMenu.user); setIsExtendModalOpen(true); }}><FiClock size={14} aria-hidden="true" /> {t('extend', 'Extend')}</button>
          <button type="button" role="menuitem" className="um-rowmenu-item" onClick={() => { setRowMenu(null); handleShowSessions(rowMenu.user); }}><FiActivity size={14} aria-hidden="true" /> {t('rowSessions', 'Sessions')}</button>
          <button type="button" role="menuitem" className="um-rowmenu-item" onClick={() => { setRowMenu(null); handleToggleStatus(rowMenu.user); }}>
            {rowMenu.user.is_active ? <FiUserX size={14} aria-hidden="true" /> : <FiUserCheck size={14} aria-hidden="true" />} {rowMenu.user.is_active ? t('disableUser', 'Disable') : t('enableUser', 'Enable')}
          </button>
          {getSubscriptionLink(rowMenu.user) && (
            <button type="button" role="menuitem" className="um-rowmenu-item" onClick={async () => {
              const ok = await copyText(getSubscriptionLink(rowMenu.user));
              setRowMenu(null);
              addToast(ok ? t('copied', 'Copied!') : t('copyFailed', 'Copy failed'), ok ? 'success' : 'error');
            }}><FiCopy size={14} aria-hidden="true" /> {t('copySubscriptionLink', 'Copy subscription link')}</button>
          )}
          <button type="button" role="menuitem" className="um-rowmenu-item" onClick={() => { setRowMenu(null); handleKick(rowMenu.user); }}><FiWifiOff size={14} aria-hidden="true" /> {t('kick', 'Kick')}</button>
          <button type="button" role="menuitem" className="um-rowmenu-item" onClick={() => { setRowMenu(null); handleResetUsage(rowMenu.user); }}><FiRefreshCw size={14} aria-hidden="true" /> {t('resetUsageButton', 'Reset usage')}</button>
        </div>,
        document.body,
      )}

      <ConfirmModal
        open={confirm.open}
        onClose={closeConfirm}
        onConfirm={confirm.onConfirm as () => void}
        title={confirm.title}
        message={confirm.message}
        danger={confirm.danger}
        confirmLabel={confirm.confirmLabel ?? undefined}
      />
      <UserFormModal
        isOpen={isAddModalOpen}
        onClose={() => setIsAddModalOpen(false)}
        user={null}
        onSaved={async () => {
          addToast(t('userCreated', 'User created'), 'success');
          fetchUsers();
        }}
        defaults={{ days: 0, maxLogins: 0 }}
        linkForUser={getSubscriptionLink}
      />
      <UserFormModal
        isOpen={isEditModalOpen}
        onClose={() => { setIsEditModalOpen(false); setSelectedUser(null); }}
        user={selectedUser}
        defaults={undefined}
        linkForUser={undefined}
        onSaved={async () => {
          addToast(t('userUpdated', 'User updated'), 'success');
          setIsEditModalOpen(false);
          setSelectedUser(null);
          fetchUsers();
        }}
      />
      <ExtendUserModal
        user={selectedUser}
        isOpen={isExtendModalOpen}
        onClose={() => { setIsExtendModalOpen(false); }}
        onExtend={handleExtend}
      />
      <SelectNodeForDownloadModal
        isOpen={isDownloadModalOpen}
        onClose={() => { setIsDownloadModalOpen(false); setSelectedUser(null); }}
        user={selectedUser}
      />
      <UserSessionsModal
        isOpen={isSessionsModalOpen}
        onClose={() => setIsSessionsModalOpen(false)}
        user={selectedUser}
        data={sessionDiagnostics}
        loading={sessionLoading}
        disconnecting={sessionDisconnecting}
        error={sessionError}
        onRefresh={() => selectedUser && handleShowSessions(selectedUser)}
        onDisconnect={handleDisconnect}
      />
      <UserDetailModal
        isOpen={isDetailModalOpen}
        onClose={() => { setIsDetailModalOpen(false); setSelectedUser(null); }}
        user={selectedUser}
        onEdit={(u: any) => { setIsDetailModalOpen(false); handleEdit(u); }}
        onDelete={(u: any) => { setIsDetailModalOpen(false); handleDelete(u); }}
        onSessions={(u: any) => { setIsDetailModalOpen(false); handleShowSessions(u); }}
        onExtend={(u: any) => { setIsDetailModalOpen(false); setSelectedUser(u); setIsExtendModalOpen(true); }}
        onDownload={(u: any) => { setIsDetailModalOpen(false); handleOpenDownloadModal(u); }}
        onResetUsage={(u: any) => { setIsDetailModalOpen(false); handleResetUsage(u); }}
        onToggleStatus={(u: any) => { handleToggleStatus(u); setSelectedUser((prev: any) => prev && prev.uuid === u.uuid ? { ...prev, is_active: !u.is_active } : prev); }}
        subscriptionLink={selectedUser ? getSubscriptionLink(selectedUser) : ''}
      />
    </div>
  );
};

export default UserManagement;
