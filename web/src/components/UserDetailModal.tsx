import { useState, useEffect, useRef } from 'react';
import { useTranslation } from 'react-i18next';
import {
  FiEdit2, FiActivity, FiDownload, FiCopy, FiCheck, FiClock, FiUserX,
  FiUserCheck, FiRefreshCw, FiTrash2, FiSmartphone, FiSend, FiMoreHorizontal,
} from 'react-icons/fi';
import Modal from './Modal';
import { Button, UserStatusBadges } from './ui';
import apiClient from '../services/api';
import { formatBytes } from '../utils/format';
import { daysUntil, fmtDate, fmtRelative } from '../utils/time';
import { copyText } from '../utils/clipboard';
import { userApiPath } from '../utils/userIdentifier';
import './UserDetailModal.css';

const TrafficHistory = ({ days, loading, t }: { days?: any; loading?: boolean; t?: any }) => {
  const list = Array.isArray(days) ? days : [];
  const max = Math.max(...list.map((d: any) => Number(d.bytes || 0)), 1);
  const hasTraffic = list.some((d: any) => Number(d.bytes) > 0);
  return (
    <div className="ud-hist" aria-label={t('trafficHistory14d', 'Traffic, last 14 days')}>
      {loading ? (
        <div className="ud-hist-skeleton" aria-hidden="true" />
      ) : hasTraffic ? (
        <div className="ud-hist-bars">
          {list.map((d: any) => (
            <span
              key={d.day}
              className="ud-hist-bar"
              title={`${d.day}: ${formatBytes(d.bytes)}`}
              style={{ height: `${Math.max(3, Math.round((Number(d.bytes || 0) / max) * 100))}%` }}
            />
          ))}
        </div>
      ) : (
        <p className="ud-hist-empty">{t('noTrafficYet', 'No traffic in the last 14 days.')}</p>
      )}
    </div>
  );
};

const UserDetailModal = ({ user, isOpen, onClose, subscriptionLink, onEdit, onSessions, onDownload, onToggleStatus, onDelete, onExtend, onResetUsage }: { user?: any; isOpen?: any; onClose?: any; subscriptionLink?: any; onEdit?: any; onSessions?: any; onDownload?: any; onToggleStatus?: any; onDelete?: any; onExtend?: any; onResetUsage?: any }) => {
  const { t } = useTranslation();
  const [copied, setCopied] = useState(false);
  const [inviteLink, setInviteLink] = useState('');
  const [invitePending, setInvitePending] = useState(false);
  const [inviteBusy, setInviteBusy] = useState(false);
  const [inviteCopied, setInviteCopied] = useState(false);
  const [inviteError, setInviteError] = useState('');
  const [inviteNotice, setInviteNotice] = useState('');
  const [qr, setQr] = useState('');
  const [showQr, setShowQr] = useState(false);
  const [history, setHistory] = useState<any>(null);
  const [actionsOpen, setActionsOpen] = useState(false);
  const actionsRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (!isOpen || !user?.uuid) {
      setHistory(null);
      return;
    }
    let cancelled = false;
    apiClient
      .get(`${userApiPath({ id: user?.id, uuid: user?.uuid })}/traffic`, { params: { days: 14 } })
      .then((r) => {
        if (cancelled) return;
        const list = r.data?.data?.days;
        setHistory(Array.isArray(list) ? list : []);
      })
      .catch(() => {
        if (!cancelled) { setHistory([]); }
      });
    return () => {
      cancelled = true;
    };
  }, [isOpen, user?.id, user?.uuid]);

  useEffect(() => {
    if (!subscriptionLink || !isOpen) return;
    let cancelled = false;
    import('qrcode').then(({ default: QRLib }) => {
      QRLib.toDataURL(subscriptionLink, { margin: 1, width: 240, color: { dark: '#0f1115', light: '#ffffff' } })
        .then((dataUrl: string) => { if (!cancelled) setQr(dataUrl); })
        .catch(() => { if (!cancelled) setQr(''); });
    }).catch(() => { if (!cancelled) setQr(''); });
    return () => { cancelled = true; };
  }, [subscriptionLink, isOpen]);

  useEffect(() => {
    if (!isOpen) {
      setQr('');
      setShowQr(false);
      setInviteLink('');
      setInviteCopied(false);
      setInviteError('');
      setInviteNotice('');
      setActionsOpen(false);
    }
  }, [isOpen]);

  useEffect(() => {
    setInvitePending(Boolean(user?.invite_pending));
    setInviteLink('');
    setInviteError('');
    setInviteNotice('');
  }, [user?.uuid, user?.invite_pending]);

  useEffect(() => {
    if (!actionsOpen) return undefined;
    const onPointerDown = (e: PointerEvent) => {
      if (!actionsRef.current?.contains(e.target as Node)) setActionsOpen(false);
    };
    document.addEventListener('pointerdown', onPointerDown);
    return () => document.removeEventListener('pointerdown', onPointerDown);
  }, [actionsOpen]);

  if (!user) return null;

  const d = daysUntil(user.expiry_date);
  const used = Number(user.used || 0);
  const total = Number(user.total || 0);
  const unlimited = !total || total <= 0;
  const pct = unlimited ? 0 : Math.min(100, Math.max(0, Math.round((used / total) * 100)));
  const expirySoon = d >= 0 && d <= 7;
  const initial = String(user?.name || '').slice(0, 1).toUpperCase() || '?';
  const shortUuid = user?.uuid ? `${user.uuid.slice(0, 8)}…` : '—';
  const trafficTotal = Array.isArray(history)
    ? history.reduce((sum: number, day: any) => sum + Number(day?.bytes || 0), 0)
    : 0;

  const copyLink = async () => {
    if (!subscriptionLink) return;
    try {
      const ok = await copyText(subscriptionLink);
      setCopied(ok);
      const timer = setTimeout(() => setCopied(false), 1600);
      void timer;
    } catch { /* ignore */ }
  };

  const createInvite = async () => {
    if (!user?.uuid) return;
    setInviteBusy(true);
    setInviteError('');
    setInviteNotice('');
    try {
      const r = await apiClient.post(`/users/${user.uuid}/activation`, {});
      const link = r.data?.data?.link || '';
      setInvitePending(true);
      if (link) setInviteLink(link);
      else setInviteError(t('telegramInviteNoLink', 'Invite created, but the bot username could not be resolved. Check the bot token and reissue.'));
    } catch {
      setInviteError(t('telegramInviteFailed', 'Could not create an invite link.'));
    } finally {
      setInviteBusy(false);
    }
  };

  const revokeInvite = async () => {
    if (!user?.uuid) return;
    setInviteBusy(true);
    setInviteError('');
    setInviteNotice('');
    try {
      await apiClient.post(`/users/${user.uuid}/activation/revoke`);
      setInvitePending(false);
      setInviteLink('');
      setInviteNotice(t('telegramRevoked', 'Invite revoked.'));
    } catch {
      setInviteError(t('telegramRevokeFailed', 'Could not revoke the invite.'));
    } finally {
      setInviteBusy(false);
    }
  };

  const copyInvite = async () => {
    if (!inviteLink) return;
    try {
      setInviteCopied(await copyText(inviteLink));
      const timer = setTimeout(() => setInviteCopied(false), 1600);
      void timer;
    } catch { /* ignore */ }
  };

  const runAction = (fn?: (u: any) => void) => {
    setActionsOpen(false);
    fn?.(user);
  };

  return (
    <Modal isOpen={isOpen} onClose={onClose} title={t('userDetails', 'User details')} size="large">
      <div className="ud-page">
        <header className="ud-header">
          <span className="ud-avatar" aria-hidden="true">{initial}</span>
          <div className="ud-identity">
            <span className="ud-name-row">
              <strong className="ud-name">{user.name || '—'}</strong>
              {user.telegram_linked && (
                <FiSend className="ud-tg-mark" size={13} aria-label={t('telegramLinked', 'Linked to Telegram')} />
              )}
            </span>
            <span className="ud-meta">
              <span className="ud-id">#{user.id ?? '—'}</span>
              <code className="ud-uuid" title={user.uuid}>{shortUuid}</code>
            </span>
          </div>
          <span className="ud-status"><UserStatusBadges user={user} /></span>
        </header>

        <section className="ud-overview" aria-label={t('totalUsage', 'Total usage')}>
          <div className="ud-quota">
            <div className="ud-quota-head">
              <span className="ud-label">{t('quotaLabel', 'Quota')}</span>
              {!unlimited && (
                <span className={`ud-quota-badge${pct >= 100 ? ' is-danger' : pct >= 85 ? ' is-warn' : ''}`}>
                  {t('quotaUsed', '{{pct}}% used', { pct })}
                </span>
              )}
            </div>
            <div className="ud-quota-value">
              <strong className="ud-used">{formatBytes(used)}</strong>
              <span className="ud-quota-total">/ {unlimited ? t('unlimited') : formatBytes(total)}</span>
            </div>
            {!unlimited && (
              <div
                className={`ud-progress${pct >= 85 ? ' ud-progress--warn' : ''}${pct >= 100 ? ' ud-progress--danger' : ''}`}
                role="progressbar"
                aria-valuenow={pct}
                aria-valuemin={0}
                aria-valuemax={100}
                aria-label={t('quotaUsed', '{{pct}}% used', { pct })}
              >
                <span className="ud-progress-fill" style={{ width: `${pct}%` }} />
              </div>
            )}
          </div>
          <dl className="ud-facts">
            <div className="ud-fact">
              <dt className="ud-label">{t('th_expiryDate')}</dt>
              <dd className={`ud-fact-value${expirySoon ? ' is-soon' : ''}`}>
                {fmtDate(user.expiry_date)}
                {d !== Infinity && (
                  <small className="ud-fact-sub">
                    {d < 0
                      ? t('expiredAgo', 'Expired {{days}} days ago', { days: Math.abs(d) })
                      : t('expiresIn', 'Expires in {{days}} days', { days: d })}
                  </small>
                )}
              </dd>
            </div>
            <div className="ud-fact">
              <dt className="ud-label">{t('activeConnections')}</dt>
              <dd className="ud-fact-value">{user.active_connections ?? 0}<span className="ud-fact-sub-inline"> / {user.max_logins ?? 0}</span></dd>
            </div>
            <div className="ud-fact">
              <dt className="ud-label">{t('th_lastOnline')}</dt>
              <dd className="ud-fact-value">{user.last_online ? fmtRelative(user.last_online) : t('never', 'Never')}</dd>
            </div>
            <div className="ud-fact">
              <dt className="ud-label">{t('lastLoginIp', 'Last login IP')}</dt>
              <dd className="ud-fact-value ud-fact-value--ip" title={user.last_login_ip || undefined}>{user.last_login_ip || '—'}</dd>
            </div>
          </dl>
        </section>

        <section className="ud-card" aria-label={t('trafficHistory14d', 'Traffic, last 14 days')}>
          <div className="ud-card-head">
            <span className="ud-label">{t('trafficHistory14d', 'Traffic, last 14 days')}</span>
            {history !== null && trafficTotal > 0 && (
              <span className="ud-card-total">{formatBytes(trafficTotal)}</span>
            )}
          </div>
          <TrafficHistory days={history} loading={history === null} t={t} />
        </section>

        <section className="ud-card" aria-label={t('subscriptionLink')}>
          <div className="ud-card-head">
            <span className="ud-label">{t('subscriptionLink')}</span>
            {qr && (
              <button
                type="button"
                className="ud-qr-toggle"
                onClick={() => setShowQr((v) => !v)}
                aria-expanded={showQr}
              >
                <FiSmartphone aria-hidden="true" />
                {showQr ? t('hideQr', 'Hide QR') : t('showQr', 'Show QR')}
              </button>
            )}
          </div>
          <div className="ud-linkrow">
            <code className="ud-link" title={subscriptionLink || undefined}>{subscriptionLink || '—'}</code>
            <Button
              size="sm"
              variant="secondary"
              onClick={copyLink}
              disabled={!subscriptionLink}
              icon={copied ? <FiCheck aria-hidden="true" /> : <FiCopy aria-hidden="true" />}
              aria-label={t('copyLink')}
            />
          </div>
          {showQr && qr && (
            <div className="ud-qr" aria-label={t('qrAlt', 'Subscription link QR code')}>
              <img src={qr} alt={t('qrAlt', 'Subscription link QR code')} width={180} height={180} />
            </div>
          )}
          <p className="ud-hint">{t('subIsOpenvpn')}</p>
        </section>

        <section className="ud-card" aria-label={t('telegramTitle', 'Telegram')}>
          <div className="ud-card-head">
            <span className="ud-label">{t('telegramTitle', 'Telegram')}</span>
            {user.telegram_linked && (
              <span className="ud-chip is-ok">
                <FiCheck size={11} aria-hidden="true" />
                {t('telegramLinked', 'Linked to Telegram')}
              </span>
            )}
          </div>
          {user.telegram_linked ? (
            <p className="ud-hint">{t('telegramLinkedHint', 'This user receives expiry reminders in the bot.')}</p>
          ) : (
            <>
              <p className="ud-hint">
                {t('telegramNotLinked', 'Not linked to Telegram.')}{' '}
                {t('telegramInviteHelp', "Create a one-time link to bind this user's Telegram chat. It has no date expiry and stops working after use, revoke, or a reissue.")}
              </p>
              {inviteLink ? (
                <>
                  <div className="ud-linkrow">
                    <code className="ud-link">{inviteLink}</code>
                    <Button
                      size="sm"
                      variant="secondary"
                      onClick={copyInvite}
                      icon={inviteCopied ? <FiCheck aria-hidden="true" /> : <FiCopy aria-hidden="true" />}
                      aria-label={t('telegramCopyInvite', 'Copy invite link')}
                    />
                  </div>
                  <p className="ud-hint">{t('telegramInviteReady', 'One-time link — copy it now. It is shown only once.')}</p>
                  <div className="ud-tg-actions">
                    <Button size="sm" variant="danger" onClick={revokeInvite} disabled={inviteBusy}>
                      {t('telegramRevokeInvite', 'Revoke invite')}
                    </Button>
                  </div>
                </>
              ) : (
                <>
                  <div className="ud-tg-actions">
                    <Button size="sm" icon={<FiSend aria-hidden="true" />} onClick={createInvite} disabled={inviteBusy}>
                      {invitePending
                        ? t('telegramReissueInvite', 'Reissue invite link')
                        : t('telegramCreateInvite', 'Create invite link')}
                    </Button>
                    {invitePending && (
                      <Button size="sm" variant="danger" onClick={revokeInvite} disabled={inviteBusy}>
                        {t('telegramRevokeInvite', 'Revoke invite')}
                      </Button>
                    )}
                  </div>
                  {invitePending && <p className="ud-hint">{t('telegramInvitePending', 'An invite is active. Reissuing replaces it.')}</p>}
                </>
              )}
              {inviteError && <p className="ud-alert" role="alert">{inviteError}</p>}
              {inviteNotice && <p className="ud-ok" role="status">{inviteNotice}</p>}
            </>
          )}
        </section>
      </div>

      <div className="ud-actions">
        <div className="ud-actions-main">
          <Button
            variant="primary"
            size="sm"
            icon={<FiDownload aria-hidden="true" />}
            title={t('downloadConfigHint', "Download this user's OpenVPN profile (.ovpn).")}
            onClick={() => onDownload?.(user)}
          >
            {t('downloadConfig')}
          </Button>
          <Button size="sm" icon={<FiEdit2 aria-hidden="true" />} onClick={() => onEdit?.(user)}>
            {t('rowEdit')}
          </Button>
        </div>
        <div
          className="ud-more-wrap"
          ref={actionsRef}
          onKeyDown={(e) => {
            if (e.key === 'Escape' && actionsOpen) {
              e.stopPropagation();
              setActionsOpen(false);
            }
          }}
        >
          <Button
            size="sm"
            icon={<FiMoreHorizontal aria-hidden="true" />}
            aria-haspopup="menu"
            aria-expanded={actionsOpen}
            aria-label={t('moreActions', 'More actions')}
            onClick={() => setActionsOpen((v) => !v)}
          >
            {t('more', 'More')}
          </Button>
          {actionsOpen && (
            <div className="ud-actionmenu" role="menu">
              {onSessions && (
                <button type="button" role="menuitem" onClick={() => runAction(onSessions)}>
                  <FiActivity size={14} aria-hidden="true" /> {t('rowSessions')}
                </button>
              )}
              {onExtend && (
                <button type="button" role="menuitem" onClick={() => runAction(onExtend)}>
                  <FiClock size={14} aria-hidden="true" /> {t('extend', 'Extend')}
                </button>
              )}
              {onToggleStatus && (
                <button type="button" role="menuitem" onClick={() => runAction(onToggleStatus)}>
                  {user.is_active ? <FiUserX size={14} aria-hidden="true" /> : <FiUserCheck size={14} aria-hidden="true" />}
                  {' '}{user.is_active ? t('disableUser') : t('enableUser')}
                </button>
              )}
              {onResetUsage && (
                <button type="button" role="menuitem" onClick={() => runAction(onResetUsage)}>
                  <FiRefreshCw size={14} aria-hidden="true" /> {t('resetUsageButton', 'Reset usage')}
                </button>
              )}
              {onDelete && (
                <>
                  <span className="ud-actionmenu-sep" role="separator" />
                  <button type="button" role="menuitem" className="is-danger" onClick={() => runAction(onDelete)}>
                    <FiTrash2 size={14} aria-hidden="true" /> {t('rowDelete', 'Delete')}
                  </button>
                </>
              )}
            </div>
          )}
        </div>
      </div>
    </Modal>
  );
};

export default UserDetailModal;
