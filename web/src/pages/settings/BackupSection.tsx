// Copyright (c) 2026 anonysec
// SPDX-License-Identifier: MIT

import { useState, useEffect, useCallback, useRef } from 'react';
import { useTranslation } from 'react-i18next';
import { useToast } from '../../context/ToastContext';
import { useLive } from '../../context/LiveContext';
import apiClient from '../../services/api';
import ConfirmModal from '../../components/ConfirmModal';
import Modal from '../../components/Modal';
import ErrorState from '../../components/ui/ErrorState';
import EmptyState from '../../components/ui/EmptyState';
import { FiArchive, FiDatabase, FiUpload, FiDownload, FiRefreshCw, FiClock, FiShield, FiX, FiTrash2 } from 'react-icons/fi';
import { Card, Field, Stat } from './shared';
import { formatBytes } from '../../utils/format';
import { errorMessageOf } from '../../utils/errorMessage';
import { downloadBlob } from '../../utils/downloadBlob';
import './BackupSection.css';

const MIN_KEEP = 1;
const MAX_KEEP = 500;
const DEFAULT_TIME = '03:30';
const LIST_PREVIEW = 5;

interface BackupItem {
  name: string;
  modified?: string;
  size?: number;
}

const clampKeep = (value: string | number) => {
  const n = Math.round(Number(value));
  if (!Number.isFinite(n)) return 50;
  return Math.max(MIN_KEEP, Math.min(MAX_KEEP, n));
};

const formatAge = (iso: string, locale: string) => {
  const then = Date.parse(iso);
  if (!Number.isFinite(then)) return null;
  const diffSec = Math.round((then - Date.now()) / 1000);
  const abs = Math.abs(diffSec);
  try {
    const rtf = new Intl.RelativeTimeFormat(locale || 'en', { numeric: 'auto' });
    if (abs < 3600) return rtf.format(Math.round(diffSec / 60), 'minute');
    if (abs < 86400) return rtf.format(Math.round(diffSec / 3600), 'hour');
    return rtf.format(Math.round(diffSec / 86400), 'day');
  } catch {
    return new Date(then).toLocaleString();
  }
};

const formatWhen = (iso: string | undefined, locale: string) => {
  if (!iso) return '—';
  const then = Date.parse(iso);
  if (!Number.isFinite(then)) return '—';
  try {
    return new Date(then).toLocaleString(locale || 'en', { dateStyle: 'medium', timeStyle: 'short' });
  } catch {
    return new Date(then).toLocaleString();
  }
};

const backupKind = (name: string) => {
  if (name.includes('-pre-restore-')) return 'safety';
  if (name.includes('-auto-')) return 'auto';
  return 'manual';
};

/* ═══════════════════════════════════════════════════════
   BACKUP (advanced) — Create, download, restore
═══════════════════════════════════════════════════════ */
const BackupSection = () => {
  const { t, i18n } = useTranslation();
  const { refreshTick } = useLive();
  const { addToast } = useToast();
  const [backups, setBackups] = useState<BackupItem[]>([]);
  const [busy, setBusy] = useState('');
  const [restoreFile, setRestoreFile] = useState<File | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const [loadError, setLoadError] = useState(false);
  const [allOpen, setAllOpen] = useState(false);
  const [confirm, setConfirm] = useState<{ open: boolean; title: string; message: string; confirmLabel?: string; onConfirm: (() => void) | null }>({ open: false, title: '', message: '', onConfirm: null });
  const closeConfirm = () => setConfirm((c) => ({ ...c, open: false }));

  const [autoEnabled, setAutoEnabled] = useState(false);
  const [autoTime, setAutoTime] = useState(DEFAULT_TIME);
  const [autoKeep, setAutoKeep] = useState('50');
  const [offsiteTarget, setOffsiteTarget] = useState('');
  const [telegramBackup, setTelegramBackup] = useState(false);
  const [telegramBackupAvailable, setTelegramBackupAvailable] = useState(false);
  const [autoSaving, setAutoSaving] = useState(false);
  const [autoMsg, setAutoMsg] = useState<{ type: string; text: string } | null>(null);

  useEffect(() => {
    let cancelled = false;
    apiClient.get('/settings')
      .then((res) => {
        if (cancelled) return;
        const d = res?.data?.data || {};
        setAutoEnabled(d.auto_backup_enabled === true);
        if (typeof d.auto_backup_time === 'string' && d.auto_backup_time) {
          setAutoTime(d.auto_backup_time.slice(0, 5));
        }
        if (d.auto_backup_keep !== undefined && d.auto_backup_keep !== null) {
          setAutoKeep(String(clampKeep(d.auto_backup_keep)));
        }
        if (typeof d.offsite_backup_target === 'string') {
          setOffsiteTarget(d.offsite_backup_target);
        }
        setTelegramBackup(d.telegram_backup_enabled === true);
        setTelegramBackupAvailable(d.telegram_backup_available === true);
      })
      .catch(() => { /* keep the defaults; the card still renders */ });
    return () => { cancelled = true; };
  }, []);

  const saveAuto = async () => {
    setAutoSaving(true);
    setAutoMsg(null);
    const keep = clampKeep(autoKeep);
    try {
      const r = await apiClient.put('/settings/bot', {
        auto_backup_enabled: autoEnabled,
        auto_backup_time: autoTime || DEFAULT_TIME,
        auto_backup_keep: keep,
        offsite_backup_target: offsiteTarget.trim(),
        telegram_backup_enabled: telegramBackup,
      });
      if (r?.data?.success === false) {
        setAutoMsg({ type: 'error', text: r.data?.msg || t('error', 'Failed') });
      } else {
        setAutoKeep(String(keep));
        setOffsiteTarget((r?.data?.data?.offsite_backup_target ?? offsiteTarget.trim()));
        setTelegramBackup(r?.data?.data?.telegram_backup_enabled === true);
        setTelegramBackupAvailable(r?.data?.data?.telegram_backup_available === true);
        setAutoMsg({ type: 'success', text: r?.data?.msg || t('backupAutoSaved', 'Automatic backup settings saved.') });
      }
    } catch (e) {
      setAutoMsg({ type: 'error', text: errorMessageOf(e, t('error', 'Failed')) });
    } finally {
      setAutoSaving(false);
    }
  };

  const load = useCallback(async () => {
    try {
      setLoadError(false);
      const r = await apiClient.get('/maintenance/backup/list');
      if (Array.isArray(r.data?.data)) setBackups(r.data.data);
    }
    catch { setLoadError(true); }
  }, []);

  useEffect(() => { load(); }, [load, refreshTick]);

  const create = async () => {
    setBusy('create');
    try {
      const r = await apiClient.post('/maintenance/backup');
      if (r?.data?.success === false) throw new Error(r.data?.msg || 'backup failed');
      addToast(r.data?.msg || t('backupCreated', 'Backup created.'), 'success');
      load();
    } catch (e) { addToast(errorMessageOf(e, t('error', 'Failed')), 'error'); }
    finally { setBusy(''); }
  };

  const download = async (name?: string) => {
    try {
      const r = await apiClient.get('/maintenance/backup/download', {
        responseType: 'blob',
        ...(name ? { params: { name } } : {}),
      });
      const safeName = String(name || backups[0]?.name || 'ovmanager-backup.db').replace(/[^a-zA-Z0-9._-]/g, '_');
      downloadBlob(new Blob([r.data]), safeName);
    } catch { addToast(t('backupDownloadFailed', 'Download failed'), 'error'); }
  };

  const doRestore = async () => {
    if (!restoreFile) return;
    if (!restoreFile.name.toLowerCase().endsWith('.db')) {
      addToast(t('backupMustBeDb', 'Backup file must be a .db file.'), 'error');
      return;
    }
    setBusy('restore');
    try {
      const fd = new FormData(); fd.append('file', restoreFile);
      const r = await apiClient.post('/maintenance/backup/restore', fd, { headers: { 'Content-Type': 'multipart/form-data' } });
      if (r.data?.success) {
        addToast(r.data.msg || t('restored', 'Restored successfully'), 'success');
        setRestoreFile(null);
        load();
      } else {
        addToast(r.data?.msg || t('backupRestoreFailed', 'Restore failed'), 'error');
      }
    } catch (e) { addToast(errorMessageOf(e, t('backupRestoreFailed', 'Restore failed')), 'error'); }
    finally { setBusy(''); }
  };

  const removeBackup = async (name: string) => {
    setBusy('delete');
    try {
      const r = await apiClient.delete('/maintenance/backup', { params: { name } });
      if (r.data?.success) {
        addToast(r.data.msg || t('backupDeleted', 'Backup deleted.'), 'success');
        load();
      } else {
        addToast(r.data?.msg || t('backupDeleteFailed', 'Could not delete the backup.'), 'error');
      }
    } catch (e) { addToast(errorMessageOf(e, t('backupDeleteFailed', 'Could not delete the backup.')), 'error'); }
    finally { setBusy(''); }
  };

  const doRestoreStored = async (name: string) => {
    setBusy('restore');
    try {
      const fd = new FormData();
      fd.append('restore_from_server', name);
      const r = await apiClient.post('/maintenance/backup/restore', fd, { headers: { 'Content-Type': 'multipart/form-data' } });
      if (r.data?.success) {
        addToast(r.data.msg || t('restored', 'Restored successfully'), 'success');
        load();
      } else {
        addToast(r.data?.msg || t('backupRestoreFailed', 'Restore failed'), 'error');
      }
    } catch (e) { addToast(errorMessageOf(e, t('backupRestoreFailed', 'Restore failed')), 'error'); }
    finally { setBusy(''); }
  };

  const askRestore = () => {
    if (!restoreFile) return;
    setConfirm({
      open: true,
      title: t('restoreButton', 'Restore'),
      message: t('confirmRestoreFile', 'Restore from "{{name}}"? OVManager will verify it and create a safety backup before replacing current data.', { name: restoreFile.name }),
      confirmLabel: t('restoreButton', 'Restore'),
      onConfirm: doRestore,
    });
  };

  const askRestoreStored = (backup: BackupItem) => {
    setConfirm({
      open: true,
      title: t('restoreButton', 'Restore'),
      message: t('confirmRestoreStored', 'Restore "{{name}}"? OVManager will verify it and create a safety backup before replacing current data.', { name: backup.name }),
      confirmLabel: t('restoreButton', 'Restore'),
      onConfirm: () => doRestoreStored(backup.name),
    });
  };

  const askDelete = (backup: BackupItem) => {
    setConfirm({
      open: true,
      title: t('backupDelete', 'Delete backup'),
      message: t('backupDeleteConfirm', 'Delete "{{name}}"? This cannot be undone.', { name: backup.name }),
      confirmLabel: t('delete', 'Delete'),
      onConfirm: () => removeBackup(backup.name),
    });
  };

  const newestBackup = backups[0];
  const newestAge = newestBackup?.modified ? formatAge(newestBackup.modified, i18n.language) : null;
  const totalSize = backups.reduce((sum, b) => sum + (b.size || 0), 0);
  const visibleBackups = backups.slice(0, LIST_PREVIEW);

  const kindLabel = (name: string) => {
    const kind = backupKind(name);
    if (kind === 'safety') return t('backupKindSafety', 'Safety backup');
    if (kind === 'auto') return t('backupKindAuto', 'Automatic backup');
    return t('backupKindManual', 'Manual backup');
  };

  const renderBackup = (b: BackupItem) => (
    <div key={b.name} className="sp-backup-row bs-backup-row" title={b.name}>
      <FiDatabase size={14} aria-hidden="true" />
      <div className="bs-backup-main">
        <span className="bs-backup-title">{kindLabel(b.name)}</span>
        <span className="bs-backup-meta">
          <span>{formatWhen(b.modified, i18n.language)}</span>
          {!!b.size && <span>{formatBytes(b.size)}</span>}
        </span>
      </div>
      <div className="bs-backup-actions">
        <button
          type="button"
          className="sp-icon-btn"
          title={t('downloadBackup', 'Download')}
          aria-label={`${t('downloadBackup', 'Download')} ${b.name}`}
          onClick={() => download(b.name)}
        >
          <FiDownload size={14} aria-hidden="true" />
        </button>
        <button
          type="button"
          className="sp-icon-btn"
          title={t('restoreFromStored', 'Restore')}
          aria-label={`${t('restoreFromStored', 'Restore')} ${b.name}`}
          disabled={!!busy}
          onClick={() => askRestoreStored(b)}
        >
          <FiRefreshCw size={14} aria-hidden="true" />
        </button>
        <button
          type="button"
          className="sp-icon-btn bs-delete"
          title={t('backupDelete', 'Delete backup')}
          aria-label={`${t('backupDelete', 'Delete backup')} ${b.name}`}
          disabled={!!busy}
          onClick={() => askDelete(b)}
        >
          <FiTrash2 size={14} aria-hidden="true" />
        </button>
      </div>
    </div>
  );

  return (
    <div className="sp-cards">
      <Card title={t('backupTitle', 'Database Backup')} icon={FiDatabase}>
        <div className="sp-stats-grid bs-summary">
          <Stat label={t('backupLast', 'Last backup')} value={newestAge || t('backupNever', 'Never')} tone={newestBackup ? 'ok' : null} />
          <Stat label={t('backupStored', 'Stored backups')} value={String(backups.length)} />
          <Stat label={t('backupTotalSize', 'Total size')} value={totalSize ? formatBytes(totalSize) : '—'} />
        </div>

        <div className="bs-toolbar">
          <div className="sp-btn-group">
            <button className="btn btn-sm btn-primary" disabled={!!busy} aria-busy={busy === 'create'} onClick={create}>
              {busy === 'create' ? <span className="button-spinner" aria-hidden="true" /> : <><FiUpload size={14} aria-hidden="true" /> {t('createBackup', 'Create backup')}</>}
            </button>
            {backups.length > 0 && (
              <button className="btn btn-sm btn-secondary" onClick={() => download()}>
                <FiDownload size={14} aria-hidden="true" /> {t('downloadLatest', 'Download latest')}
              </button>
            )}
          </div>
          <button
            type="button"
            className="sp-icon-btn"
            title={t('backupRefresh', 'Refresh backup list')}
            aria-label={t('backupRefresh', 'Refresh backup list')}
            onClick={load}
          >
            <FiRefreshCw size={15} aria-hidden="true" />
          </button>
        </div>

        {loadError && backups.length === 0 ? (
          <ErrorState title={t('loadError', 'Could not load data')} message={t('loadErrorDetail', 'Could not reach backup list.')} onRetry={load} retryLabel={t('retry', 'Retry')} />
        ) : backups.length === 0 ? (
          <EmptyState title={t('noBackups', 'No backups yet')} description={t('noBackupsBody', 'Create your first backup to protect panel data.')} />
        ) : (
          <>
            <div className="sp-backup-list">
              {visibleBackups.map(renderBackup)}
            </div>
            {backups.length > LIST_PREVIEW && (
              <button type="button" className="btn btn-sm btn-secondary bs-show-all" onClick={() => setAllOpen(true)}>
                {t('backupShowAll', 'Show all ({{count}})', { count: backups.length })}
              </button>
            )}
          </>
        )}
      </Card>

      <Card title={t('backupAutoTitle', 'Automatic backups')} icon={FiClock}>
        <p className="sp-hint sp-mb-12">
          {t('backupAutoHint', 'Off by default. When enabled, the panel writes a database backup every day at this time and keeps only the newest N.')}
        </p>

        <Field label={t('backupAutoToggle', 'Enable automatic backups')} horizontal inputId="backup-auto-enabled">
          <label className="sp-toggle">
            <input
              id="backup-auto-enabled"
              type="checkbox"
              checked={autoEnabled}
              disabled={autoSaving}
              aria-label={t('backupAutoToggle', 'Enable automatic backups')}
              onChange={(e) => setAutoEnabled(e.target.checked)}
            />
            <span className="sp-toggle-track"><span className="sp-toggle-thumb" /></span>
          </label>
        </Field>

        <div className="sp-two-col">
          <Field label={t('backupAutoTime', 'Backup time')} inputId="backup-auto-time">
            <input
              id="backup-auto-time"
              className="sp-input"
              type="time"
              value={autoTime}
              disabled={!autoEnabled || autoSaving}
              onChange={(e) => setAutoTime(e.target.value)}
            />
          </Field>
          <Field
            label={t('backupAutoKeep', 'Keep newest backups')}
            hint={t('backupAutoKeepHint', 'How many daily backups to keep (1–500). Older ones are removed.')}
            inputId="backup-auto-keep"
          >
            <input
              id="backup-auto-keep"
              className="sp-input"
              type="number"
              min={MIN_KEEP}
              max={MAX_KEEP}
              value={autoKeep}
              disabled={autoSaving}
              onChange={(e) => setAutoKeep(e.target.value)}
            />
          </Field>
        </div>

        <Field
          label={t('offsiteTarget', 'Offsite copy target')}
          hint={t('offsiteTargetHint', 'Optional. After each run, copy the newest backup to user@server:/path. The folder must exist and SSH key login must work.')}
          inputId="backup-offsite-target"
        >
          <input
            id="backup-offsite-target"
            className="sp-input"
            type="text"
            dir="ltr"
            placeholder={t('offsiteTargetPlaceholder', 'backup@server:/backups/panel')}
            value={offsiteTarget}
            disabled={autoSaving}
            autoComplete="off"
            spellCheck="false"
            onChange={(e) => setOffsiteTarget(e.target.value)}
          />
        </Field>

        <Field
          label={t('telegramBackup', 'Telegram copy')}
          hint={telegramBackupAvailable
            ? t('telegramBackupHint', 'Send each scheduled backup to the configured primary chat.')
            : t('telegramBackupUnavailable', 'Configure the Telegram bot token and primary chat before enabling Telegram backups.')}
          horizontal
          inputId="backup-telegram-enabled"
        >
          <label className="sp-toggle" htmlFor="backup-telegram-enabled">
            <input
              id="backup-telegram-enabled"
              type="checkbox"
              aria-label={t('telegramBackup', 'Telegram copy')}
              checked={telegramBackup}
              disabled={autoSaving || !telegramBackupAvailable}
              onChange={(e) => setTelegramBackup(e.target.checked)}
            />
            <span className="sp-toggle-track"><span className="sp-toggle-thumb" /></span>
          </label>
        </Field>

        <div className="bs-notice" role="note">
          <FiShield size={16} aria-hidden="true" />
          <p>{t('backupSecurityNotice', 'Treat every backup as secret material. Offsite copies are sent unencrypted; protect the destination.')}</p>
        </div>

        <div className="sp-btn-group sp-mt-18">
          <button className="btn btn-sm btn-primary" disabled={autoSaving} aria-busy={autoSaving} onClick={saveAuto}>
            {autoSaving ? <span className="button-spinner" aria-hidden="true" /> : t('backupAutoSave', 'Save')}
          </button>
        </div>

        {autoMsg && (
          <p className={`bs-auto-msg bs-auto-msg--${autoMsg.type}`} role={autoMsg.type === 'error' ? 'alert' : 'status'}>
            {autoMsg.text}
          </p>
        )}
      </Card>

      <Card title={t('restoreSection', 'Restore Database')} icon={FiArchive}>
        <p className="sp-hint sp-mb-12">{t('restoreHint', 'Select a .db backup file to restore. This overwrites current data and asks for confirmation.')}</p>
        <input
          ref={fileInputRef}
          id="sp-restore-file"
          type="file"
          accept=".db"
          className="sr-only"
          aria-label={t('selectBackupFile', 'Select backup file')}
          onChange={(e) => setRestoreFile(e.target.files?.[0] || null)}
        />
        <div className="bs-file-row">
          <button type="button" className="btn btn-sm btn-secondary" onClick={() => fileInputRef.current?.click()}>
            <FiUpload size={14} aria-hidden="true" />
            {t('backupChooseFile', 'Choose backup file')}
          </button>
          <span className={`bs-file-name${restoreFile ? '' : ' bs-file-name--empty'}`}>
            {restoreFile ? restoreFile.name : t('backupNoFile', 'No file chosen')}
          </span>
          {restoreFile && (
            <button
              type="button"
              className="sp-icon-btn"
              title={t('backupRemoveFile', 'Remove selected file')}
              aria-label={t('backupRemoveFile', 'Remove selected file')}
              onClick={() => {
                setRestoreFile(null);
                if (fileInputRef.current) fileInputRef.current.value = '';
              }}
            >
              <FiX size={14} aria-hidden="true" />
            </button>
          )}
        </div>
        {restoreFile && <p className="sp-hint sp-mb-12">{formatBytes(restoreFile.size)}</p>}
        <button className="btn btn-sm btn-danger" disabled={!restoreFile || !!busy} aria-busy={busy === 'restore'} onClick={askRestore}>
          {busy === 'restore' ? <span className="button-spinner" aria-hidden="true" /> : <><FiRefreshCw size={14} aria-hidden="true" /> {t('restoreButton', 'Restore')}</>}
        </button>
      </Card>
      <Modal isOpen={allOpen} onClose={() => setAllOpen(false)} title={t('backupAllTitle', 'All backups ({{count}})', { count: backups.length })} size="large">
        {backups.length === 0 ? (
          <p className="sp-hint">{t('noBackups', 'No backups yet')}</p>
        ) : (
          <div className="sp-backup-list">{backups.map(renderBackup)}</div>
        )}
      </Modal>
      <ConfirmModal open={confirm.open} onClose={closeConfirm} onConfirm={confirm.onConfirm || (() => {})} title={confirm.title} message={confirm.message} danger confirmLabel={confirm.confirmLabel || t('restoreButton', 'Restore')} cancelLabel={t('cancelButton', 'Cancel')} />
    </div>
  );
};

export default BackupSection;
