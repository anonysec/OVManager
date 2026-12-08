// Copyright (c) 2026 anonysec
// SPDX-License-Identifier: MIT

import { useState, useEffect, useRef } from 'react';
import { useTranslation } from 'react-i18next';
import { useToast } from '../../context/ToastContext';
import apiClient from '../../services/api';
import { Button, PanelSkeleton } from '../../components/ui';
import ErrorState from '../../components/ui/ErrorState';
import { FiLink, FiEdit2, FiCheck, FiX, FiCopy, FiExternalLink, FiInfo } from 'react-icons/fi';
import { Card, Field } from './shared';
import useInlineEditFocus from './useInlineEditFocus';
import { copyText } from '../../utils/clipboard';

/* ═══════════════════════════════════════════════════════
   GENERAL (advanced) — Panel URL path + subscription prefix
═══════════════════════════════════════════════════════ */
type SharedState = {
  loading?: boolean;
  error?: boolean;
  reload?: () => void;
  data?: any;
};

type GeneralApiError = { response?: { data?: { msg?: string } } };

const GeneralSection = ({ shared, onEditingChange }: { shared?: SharedState; onEditingChange?: (v: boolean) => void }) => {
  const { t } = useTranslation();
  const { addToast } = useToast();
  const [urlPath, setUrlPath] = useState('');
  const [editing, setEditing] = useState(false);
  const [editValue, setEditValue] = useState('');
  const [confirmSaved, setConfirmSaved] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const [subPrefix, setSubPrefix] = useState('');
  const [subPrefixEditing, setSubPrefixEditing] = useState(false);
  const [subPrefixValue, setSubPrefixValue] = useState('');
  const [subPrefixSaving, setSubPrefixSaving] = useState(false);
  const [profile, setProfile] = useState({ title: '', support: '', announce: '', interval: '12' });
  const [profileSaving, setProfileSaving] = useState(false);
  const loading = shared?.loading ?? true;
  const loadError = shared?.error ?? false;
  const load = shared?.reload ?? (() => {});
  const synced = useRef(false);
  const urlInputRef = useRef(null);
  const urlTriggerRef = useRef(null);
  const subInputRef = useRef(null);
  const subTriggerRef = useRef(null);
  useInlineEditFocus(editing, urlInputRef, urlTriggerRef);
  useInlineEditFocus(subPrefixEditing, subInputRef, subTriggerRef);
  useEffect(() => { onEditingChange?.(editing || subPrefixEditing); }, [editing, subPrefixEditing, onEditingChange]);

  useEffect(() => {
    const s = shared?.data;
    if (!s || synced.current) return;
    synced.current = true;
    setUrlPath(s.urlpath || '');
    setSubPrefix(s.subscription_path || 'sub');
    setProfile({
      title: s.sub_profile_title ?? '',
      support: s.sub_support_url ?? '',
      announce: s.sub_announce ?? '',
      interval: String(s.sub_update_interval_hours ?? 12),
    });
  }, [shared]);

  const saveUrlPath = async () => {
    setSaving(true); setError('');
    try {
      const v = editValue.trim().replace(/^\/+|\/+$/g, '');
      if (v && !/^[A-Za-z0-9_-]+$/.test(v)) { setError(t('urlPathInvalid', 'Only letters, numbers, dashes and underscores.')); return; }
      if (v.length > 64) { setError(t('urlPathTooLong', 'Max 64 characters.')); return; }
      const res = await apiClient.put('/settings/urlpath', { urlpath: v });
      // A refused write answers HTTP 200 with {success:false}: report it, and
      // do not navigate the operator off the panel.
      if (res?.data?.success === false) { setError(res.data.msg || t('error', 'Error')); return; }
      const next = (res?.data?.data?.urlpath || (v ? v : 'dashboard')).toString().replace(/^\/+|\/+$/g, '');
      setUrlPath(next); setEditing(false);
      addToast(t('saved', 'Saved.'), 'success');
      const newBase = next ? `/${next}` : '/dashboard';
      setTimeout(() => { window.location.assign(`${window.location.origin}${newBase}/settings`); }, 600);
    } catch (e) { setError((e as GeneralApiError).response?.data?.msg || t('error', 'Error')); }
    finally { setSaving(false); }
  };

  const saveSubPrefix = async () => {
    const v = subPrefixValue.trim().replace(/^\/+|\/+$/g, '');
    if (!v || !/^[A-Za-z0-9_-]+$/.test(v)) {
      addToast(t('urlPathInvalid', 'Only letters, numbers, dashes and underscores.'), 'error');
      return;
    }
    setSubPrefixSaving(true);
    try {
      const res = await apiClient.put('/settings/subscription', { subscription_path: v });
      if (res?.data?.success === false) throw new Error(res.data.msg || 'save failed');
      setSubPrefix(v); setSubPrefixEditing(false);
      addToast(t('saved', 'Saved.'), 'success');
    } catch (e) { addToast((e as GeneralApiError).response?.data?.msg || t('error', 'Error'), 'error'); }
    finally { setSubPrefixSaving(false); }
  };

  const saveProfile = async () => {
    const hours = Number(profile.interval);
    if (!Number.isInteger(hours) || hours < 1 || hours > 168) {
      addToast(t('subIntervalInvalid', 'Update interval must be between 1 and 168 hours.'), 'error');
      return;
    }
    setProfileSaving(true);
    try {
      const res = await apiClient.put('/settings/subscription', {
        sub_profile_title: profile.title.trim(),
        sub_support_url: profile.support.trim(),
        sub_announce: profile.announce.trim(),
        sub_update_interval_hours: hours,
      });
      if (res?.data?.success === false) throw new Error(res.data.msg || 'save failed');
      addToast(t('saved', 'Saved.'), 'success');
    } catch (e) { addToast((e as GeneralApiError).response?.data?.msg || (e as Error).message || t('error', 'Error'), 'error'); }
    finally { setProfileSaving(false); }
  };


  const panelUrl = urlPath ? `${window.location.origin}/${urlPath}/` : `${window.location.origin}/`;
  const subRoot = String(shared?.data?.subscription_url_prefix || `${window.location.origin}/`).replace(/\/+$/, '');
  const subBase = `${subRoot}/${subPrefix || 'sub'}/`;

  const editValueClean = editValue.trim().replace(/^\/+|\/+$/g, '');
  const pathChanged = editValueClean !== urlPath;
  const newPanelUrl = editValueClean ? `${window.location.origin}/${editValueClean}/` : `${window.location.origin}/`;

  if (loading && !shared?.data) return <PanelSkeleton lines={4} label={t('loading', 'Loading…')} />;
  if (loadError) return <ErrorState title={t('settingsLoadError', 'Failed to load settings')} message={t('settingsLoadErrorDetail', 'Could not reach the server.')} onRetry={load} retryLabel={t('retry', 'Retry')} />;

  return (
    <div className="sp-cards">
      <Card title={t('panelUrl', 'Panel URL Path')} icon={FiLink}>
        <div className="sp-url-row">
          <code className="sp-code">{urlPath ? `/${urlPath}/` : '/'}</code>
          {!editing && (
            <button ref={urlTriggerRef} className="sp-icon-btn" onClick={() => { setEditValue(urlPath); setEditing(true); setError(''); setConfirmSaved(false); }} aria-label={t('changePanelPath', 'Change panel URL path')}>
              <FiEdit2 size={14} aria-hidden="true" />
            </button>
          )}
        </div>
        {editing && (
          <div className="sp-inline-edit">
            <label className="sr-only" htmlFor="general-urlpath">{t('panelUrl', 'Panel URL Path')}</label>
            <input
              id="general-urlpath" ref={urlInputRef}
              type="text" value={editValue}
              placeholder={t('enterPath', 'e.g. dashboard')}
              onChange={e => setEditValue(e.target.value)}
              onKeyDown={e => { if (e.key === 'Enter' && (!pathChanged || confirmSaved)) saveUrlPath(); if (e.key === 'Escape') setEditing(false); }}
              className="sp-input"
            />
            {error && <p className="sp-error" role="alert">{error}</p>}
            {pathChanged && (
              <div className="sp-urlpath-confirm">
                <div className="sp-url-preview">
                  <span className="sp-label-xs">{t('urlpathNewUrl', 'Panel will move to')}</span>
                  <code className="sp-code">{newPanelUrl}</code>
                  <button
                    type="button" className="sp-icon-btn" aria-label={t('copy', 'Copy')}
                    onClick={async () => { if (await copyText(newPanelUrl)) addToast(t('copied', 'Copied.'), 'success'); }}
                  >
                    <FiCopy size={12} aria-hidden="true" />
                  </button>
                </div>
                <label className="sp-check">
                  <input type="checkbox" checked={confirmSaved} onChange={e => setConfirmSaved(e.target.checked)} />
                  <span>{t('urlpathConfirmSaved', 'I saved the new URL — the old one stops working immediately.')}</span>
                </label>
              </div>
            )}
            <div className="sp-row-btns">
              <Button size="sm" variant="primary" loading={saving} onClick={saveUrlPath} disabled={pathChanged && !confirmSaved} icon={<FiCheck size={12} aria-hidden="true" />}>{t('save', 'Save')}</Button>
              <Button size="sm" variant="ghost" onClick={() => setEditing(false)} icon={<FiX size={12} aria-hidden="true" />}>{t('cancel', 'Cancel')}</Button>
            </div>
          </div>
        )}
        <div className="sp-url-preview">
          <span className="sp-label-xs">{t('fullUrl', 'Full URL')}</span>
          <a href={panelUrl} target="_blank" rel="noopener noreferrer" className="sp-link">
            {panelUrl} <FiExternalLink size={12} />
          </a>
          <button
            type="button"
            className="sp-icon-btn"
            aria-label={t('copy', 'Copy')}
            onClick={async () => { if (await copyText(panelUrl)) addToast(t('copied', 'Copied!'), 'success'); }}
          >
            <FiCopy size={12} aria-hidden="true" />
          </button>
        </div>
        <p className="sp-hint">{urlPath ? t('urlpathActive', 'Panel served at /{path}/. Clear to serve at root.', { path: urlPath }) : t('urlpathRoot', 'Panel served at root (/).')}</p>
      </Card>

      <Card title={t('subscriptionPathCard', 'Subscription path')} icon={FiLink}>
        <div className="sp-url-row">
          <code className="sp-code sp-code--muted">{subPrefix || t('notSet', '(uses panel origin)')}</code>
          {!subPrefixEditing && (
            <button ref={subTriggerRef} className="sp-icon-btn" onClick={() => { setSubPrefixValue(subPrefix); setSubPrefixEditing(true); }} aria-label={t('changeSubPrefix', 'Change subscription path')}>
              <FiEdit2 size={14} aria-hidden="true" />
            </button>
          )}
        </div>
        {subPrefixEditing && (
          <div className="sp-inline-edit">
            <label className="sr-only" htmlFor="general-subprefix">{t('subscriptionPathCard', 'Subscription path')}</label>
            <input id="general-subprefix" ref={subInputRef} type="text" value={subPrefixValue} placeholder="sub" onChange={e => setSubPrefixValue(e.target.value)} onKeyDown={e => { if (e.key === 'Enter') saveSubPrefix(); if (e.key === 'Escape') setSubPrefixEditing(false); }} className="sp-input" />
            <div className="sp-row-btns">
              <Button size="sm" variant="primary" loading={subPrefixSaving} onClick={saveSubPrefix} icon={<FiCheck size={12} aria-hidden="true" />}>{t('save', 'Save')}</Button>
              <Button size="sm" variant="ghost" onClick={() => setSubPrefixEditing(false)} icon={<FiX size={12} aria-hidden="true" />}>{t('cancel', 'Cancel')}</Button>
            </div>
          </div>
        )}
        <div className="sp-url-preview">
          <span className="sp-label-xs">{t('fullUrl', 'Full URL')}</span>
          <a href={subBase} target="_blank" rel="noopener noreferrer" className="sp-link">
            {subBase} <FiExternalLink size={12} />
          </a>
          <button
            type="button"
            className="sp-icon-btn"
            aria-label={t('copy', 'Copy')}
            onClick={async () => { if (await copyText(subBase)) addToast(t('copied', 'Copied!'), 'success'); }}
          >
            <FiCopy size={12} aria-hidden="true" />
          </button>
        </div>
        <p className="sp-hint">{t('subscriptionLinkDesc', 'Path segment used in user subscription links. Cannot be empty — root serves the panel.')}</p>
      </Card>

      <Card title={t('subProfileCard', 'Subscription Page')} icon={FiInfo}>
        <p className="sp-hint sp-mb-14">{t('subProfileDesc', 'Title, support link, announcement and refresh interval shown on the client subscription page.')}</p>
        <div className="sp-two-col">
          <Field label={t('subProfileTitle', 'Page title')} inputId="sub-profile-title">
            <input id="sub-profile-title" className="sp-input" type="text" maxLength={64} value={profile.title} placeholder="OVManager VPN" onChange={e => setProfile({ ...profile, title: e.target.value })} />
          </Field>
          <Field label={t('subUpdateInterval', 'Update interval (hours)')} hint={t('subUpdateIntervalHint', 'Shown to clients as the refresh cadence (1–168).')} inputId="sub-profile-interval">
            <input id="sub-profile-interval" className="sp-input" type="number" min={1} max={168} value={profile.interval} onChange={e => setProfile({ ...profile, interval: e.target.value })} />
          </Field>
        </div>
        <Field label={t('subSupportUrl', 'Support link')} hint={t('subSupportUrlHint', 'Shown on the subscription page. Must start with http:// or https://. Leave empty to hide.')} inputId="sub-profile-support">
          <input id="sub-profile-support" className="sp-input" type="url" value={profile.support} placeholder="https://t.me/your_support" onChange={e => setProfile({ ...profile, support: e.target.value })} />
        </Field>
        <Field label={t('subAnnounce', 'Announcement')} hint={t('subAnnounceHint', 'Banner shown above the account details. Leave empty to hide.')} inputId="sub-profile-announce">
          <textarea id="sub-profile-announce" className="sp-input" rows={3} maxLength={500} value={profile.announce} onChange={e => setProfile({ ...profile, announce: e.target.value })} />
        </Field>
        <div className="sp-btn-group sp-mt-18">
          <Button size="sm" variant="primary" loading={profileSaving} onClick={saveProfile} icon={<FiCheck size={14} aria-hidden="true" />}>
            {t('save', 'Save')}
          </Button>
        </div>
      </Card>

    </div>
  );
};

export default GeneralSection;
