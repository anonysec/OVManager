// Copyright (c) 2026 anonysec
// SPDX-License-Identifier: MIT

import { useState, useEffect, useRef } from 'react';
import { useTranslation } from 'react-i18next';
import { useToast } from '../../context/ToastContext';
import apiClient from '../../services/api';
import LoadingButton from '../../components/LoadingButton';
import { PanelSkeleton } from '../../components/ui';
import ErrorState from '../../components/ui/ErrorState';
import { FiSend } from 'react-icons/fi';
import { Card, Field } from './shared';
import { errorMessageOf } from '../../utils/errorMessage';

/* ═══════════════════════════════════════════════════════
   TELEGRAM — ops notification channel (plan Task 4):
   expiry reminders for linked users, quota/node/CPU alerts
   for the owner, and the send-test probe.
════════════════════════════════════════════════════════ */
type SharedState = {
  loading?: boolean;
  error?: boolean;
  reload?: () => void;
  data?: any;
};

const TelegramSection = ({ shared }: { shared?: SharedState }) => {
  const { t } = useTranslation();
  const { addToast } = useToast();
  const [enabled, setEnabled] = useState(false);
  const [token, setToken] = useState('');
  const [chatId, setChatId] = useState('');
  const [saving, setSaving] = useState(false);
  const [testing, setTesting] = useState(false);
  const [testResult, setTestResult] = useState('');
  const loading = shared?.loading ?? true;
  const loadError = shared?.error ?? false;
  const load = shared?.reload ?? (() => {});
  const synced = useRef(false);

  useEffect(() => {
    const d = shared?.data;
    if (!d || synced.current) return;
    synced.current = true;
    setEnabled(d.bot_enabled || false);
    const owner = d.owner_telegram_id != null ? String(d.owner_telegram_id) : '';
    const admins = String(d.telegram_admin_ids || '').split(',').map((v) => v.trim()).filter(Boolean);
    setChatId([owner, ...admins].filter(Boolean).join(', '));
    // bot_token arrives masked (last 4 chars) as a placeholder, never the secret.
  }, [shared]);

  const parseChatIds = () => {
    const parts = chatId.split(/[\s,]+/).map((v) => v.trim()).filter(Boolean);
    if (parts.some((v) => !/^\d+$/.test(v))) return null;
    return [...new Set(parts)];
  };

  const save = async () => {
    const ids = parseChatIds();
    if (!ids) {
      addToast(t('invalidChatIds', 'Chat IDs must be numbers separated by commas.'), 'error');
      return;
    }
    setSaving(true);
    try {
      const payload: Record<string, any> = {
        bot_enabled: enabled,
        owner_telegram_id: ids[0] ? Number(ids[0]) : null,
        telegram_admin_ids: ids.slice(1).join(','),
        ...(token ? { bot_token: token } : {}),
      };
      const r = await apiClient.put('/server/settings/bot', payload);
      if (r.data?.success === false) {
        addToast(r.data?.msg || t('error', 'Error'), 'error');
      } else {
        addToast(t('saved', 'Saved.'), 'success');
        setToken(''); // the token is write-only
        load();
      }
    } catch (e) {
      addToast(errorMessageOf(e, t('error', 'Error')), 'error');
    } finally { setSaving(false); }
  };

  const sendTest = async () => {
    setTesting(true);
    setTestResult('');
    try {
      const r = await apiClient.post('/server/alerts/test', { channel: 'telegram' });
      const ok = r.data?.success !== false;
      const msg = r.data?.msg || (ok ? t('telegramTestOk', 'Test message sent.') : t('telegramTestFail', 'Test failed'));
      setTestResult(msg);
      addToast(msg, ok ? 'success' : 'error');
    } catch (e) {
      const msg = errorMessageOf(e, t('telegramTestFail', 'Test failed'));
      setTestResult(msg);
      addToast(msg, 'error');
    } finally { setTesting(false); }
  };

  if (loading && !shared?.data) return <PanelSkeleton lines={3} label={t('loading', 'Loading…')} />;
  if (loadError) return <ErrorState title={t('settingsLoadError', 'Failed to load settings')} message={t('settingsLoadErrorDetail', 'Could not reach the server.')} onRetry={load} retryLabel={t('retry', 'Retry')} />;

  return (
    <div className="sp-cards">
      <Card title={t('telegramBotCard', 'Bot connection')} icon={FiSend}>
        <Field label={t('botEnabled', 'Enable Bot')} hint={t('telegramEnabledHint', 'Expiry reminders go to linked users. The primary chat gets quota, node and CPU alerts.')} horizontal inputId="telegram-enabled">
          <label className="sp-toggle">
            <input id="telegram-enabled" type="checkbox" checked={enabled} onChange={e => setEnabled(e.target.checked)} aria-label={t('botEnabled', 'Enable Bot')} />
            <span className="sp-toggle-track"><span className="sp-toggle-thumb" /></span>
          </label>
        </Field>

        <Field label={t('botToken', 'Bot Token')} hint={t('telegramTokenMasked', 'From @BotFather, write-only — the saved token shows as ••…last4.')} inputId="telegram-token">
          <input id="telegram-token" className="sp-input" type="password" value={token} onChange={e => setToken(e.target.value)}
            placeholder={shared?.data?.bot_token ? `••${shared.data.bot_token}` : '123456789:ABC…'} />
        </Field>

        <Field label={t('telegramChatIds', 'Chat IDs')} hint={t('telegramChatIdsHint', 'Comma-separated numeric Telegram user IDs for the same administrator. The first ID receives alerts; every ID has the same access.')} inputId="telegram-chat-id">
          <input id="telegram-chat-id" className="sp-input" type="text" autoComplete="off" spellCheck={false} value={chatId} onChange={e => setChatId(e.target.value)} placeholder="123456789, 987654321" />
        </Field>

        <div className="sp-btn-group sp-mt-20">
          <LoadingButton className="btn btn-sm" isLoading={saving} onClick={save}>
            {t('save', 'Save settings')}
          </LoadingButton>
          <LoadingButton className="btn btn-sm btn-secondary" isLoading={testing} onClick={sendTest}>
            {t('telegramSendTest', 'Send test message')}
          </LoadingButton>
        </div>
        {testResult && <p className="sp-hint sp-mt-12" role="status">{testResult}</p>}
      </Card>
    </div >
  );
};

export default TelegramSection;
