// Copyright (c) 2026 anonysec
// SPDX-License-Identifier: MIT

import { useCallback, useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { FiTrash2, FiUsers } from 'react-icons/fi';
import apiClient from '../../services/api';
import { useAuth } from '../../context/AuthContext';
import { useToast } from '../../context/ToastContext';
import { errorMessageOf } from '../../utils/errorMessage';
import ConfirmModal from '../../components/ConfirmModal';
import { Button } from '../../components/ui';
import { Card, Field } from './shared';
import './AdminsSection.css';

type AdminAccount = { id: number; username: string; is_owner: boolean };

const AdminsSection = () => {
  const { t } = useTranslation();
  const { addToast } = useToast();
  const { username: me } = useAuth();
  const [admins, setAdmins] = useState<AdminAccount[]>([]);
  const [loading, setLoading] = useState(true);
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [saving, setSaving] = useState(false);
  const [confirm, setConfirm] = useState<AdminAccount | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const res = await apiClient.get('/admins');
      setAdmins(Array.isArray(res.data?.data) ? res.data.data : []);
    } catch (e) {
      addToast(errorMessageOf(e, t('adminsLoadFailed', 'Could not load administrators.')), 'error');
    } finally {
      setLoading(false);
    }
  }, [addToast, t]);

  useEffect(() => { load(); }, [load]);

  const add = async () => {
    if (username.trim().length < 3) {
      addToast(t('adminUsernameHint', 'Username must be at least 3 characters.'), 'error');
      return;
    }
    if (password.length < 8) {
      addToast(t('adminPasswordHint', 'Password must be at least 8 characters.'), 'error');
      return;
    }
    setSaving(true);
    try {
      await apiClient.post('/admins', { username: username.trim(), password });
      setUsername('');
      setPassword('');
      addToast(t('adminAdded', 'Administrator added.'), 'success');
      load();
    } catch (e) {
      addToast(errorMessageOf(e, t('adminAddFailed', 'Could not add administrator.')), 'error');
    } finally {
      setSaving(false);
    }
  };

  const remove = async () => {
    if (!confirm) return;
    const target = confirm;
    setConfirm(null);
    try {
      await apiClient.delete(`/admins/${target.id}`);
      addToast(t('adminDeleted', 'Administrator deleted.'), 'success');
      load();
    } catch (e) {
      addToast(errorMessageOf(e, t('adminDeleteFailed', 'Could not delete administrator.')), 'error');
    }
  };

  return (
    <div className="sp-cards">
      <Card title={t('administrators', 'Administrators')} icon={FiUsers}>
        <p className="sp-hint sp-mb-12">{t('administratorsDesc', 'All administrator accounts have the same access to the panel.')}</p>
        <div className="admins-list">
          {loading && <p className="sp-hint">{t('loading', 'Loading…')}</p>}
          {!loading && admins.map((a) => (
            <div className="admins-row" key={a.id}>
              <span className="admins-avatar" aria-hidden="true">{a.username.slice(0, 1).toUpperCase()}</span>
              <span className="admins-name">{a.username}</span>
              {a.is_owner && <span className="sp-badge">{t('primaryAdmin', 'Primary')}</span>}
              {a.username === me && <span className="sp-badge">{t('you', 'You')}</span>}
              <button
                type="button"
                className="sp-icon-btn admins-delete"
                title={a.username === me ? t('adminSelfDelete', 'You cannot delete your own account.') : t('adminDelete', 'Delete administrator')}
                aria-label={`${t('adminDelete', 'Delete administrator')} ${a.username}`}
                disabled={a.username === me || admins.length <= 1}
                onClick={() => setConfirm(a)}
              >
                <FiTrash2 size={14} aria-hidden="true" />
              </button>
            </div>
          ))}
        </div>
        <div className="admins-add">
          <Field label={t('adminUsername', 'Username')} inputId="admin-username">
            <input id="admin-username" className="sp-input" type="text" value={username} onChange={(e) => setUsername(e.target.value)} autoComplete="off" />
          </Field>
          <Field label={t('adminPassword', 'Password')} hint={t('adminPasswordHint', 'Password must be at least 8 characters.')} inputId="admin-password">
            <input id="admin-password" className="sp-input" type="password" value={password} onChange={(e) => setPassword(e.target.value)} autoComplete="new-password" minLength={8} />
          </Field>
          <Button type="button" onClick={add} disabled={saving}>{saving ? t('saving', 'Saving…') : t('adminAdd', 'Add administrator')}</Button>
        </div>
      </Card>
      <ConfirmModal
        open={!!confirm}
        onClose={() => setConfirm(null)}
        onConfirm={remove}
        title={t('adminDelete', 'Delete administrator')}
        message={t('adminDeleteConfirm', 'Delete {{name}}? They will be signed out and cannot log in again.', { name: confirm?.username || '' })}
        danger
        confirmLabel={t('delete', 'Delete')}
        cancelLabel={t('cancel', 'Cancel')}
      />
    </div>
  );
};

export default AdminsSection;
