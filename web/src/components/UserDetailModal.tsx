import { useState, useEffect } from 'react';
import { useTranslation } from 'react-i18next';
import {
  FiEdit2, FiActivity, FiDownload, FiCopy, FiCheck, FiWifi, FiHardDrive,
  FiClock, FiUserX, FiUserCheck, FiRefreshCw, FiTrash2, FiGlobe, FiSmartphone, FiSend,
} from 'react-icons/fi';
import Modal from './Modal';
import { Button, UserStatusBadges } from './ui';
import apiClient from '../services/api';
import { formatBytes } from '../utils/format';
import { daysUntil, fmtDate, fmtRelative } from '../utils/time';
import { copyText } from '../utils/clipboard';
import { userApiPath } from '../utils/userIdentifier';

const TrafficHistory = ({ days, loading, t }: { days?: any; loading?: boolean; t?: any }) => {
  const list = Array.isArray(days) ? days : [];
  const max = Math.max(...list.map((d: any) => Number(d.bytes || 0)), 1);
  const hasTraffic = list.some((d: any) => Number(d.bytes) > 0);
  return (
    <div className="ud-hist" aria-label={t('trafficHistory14d', 'Traffic, last 14 days')}>
      <span className="ud-label">{t('trafficHistory14d', 'Traffic, last 14 days')}</span>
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
    }
  }, [isOpen]);

  useEffect(() => {
    setInvitePending(Boolean(user?.invite_pending));
    setInviteLink('');
    setInviteError('');
    setInviteNotice('');
  }, [user?.uuid, user?.invite_pending]);

  if (!user) return null;

  const d = daysUntil(user.expiry_date);
  const used = Number(user.used || 0);
  const total = Number(user.total || 0);
  const unlimited = !total || total <= 0;
  const pct = unlimited ? 0 : Math.min(100, Math.max(0, Math.round((used / total) * 100)));
  const expirySoon = d >= 0 && d <= 7;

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

  return (
    <Modal isOpen={isOpen} onClose={onClose} title={`${t('user')}: ${user.name}`} size="large">
      <div className="ud-page">
        <header className="ud-header">
          <span className="ud-avatar" aria-hidden="true">{String(user?.name || '').slice(0, 1).toUpperCase() || '?'}</span>
          <div className="ud-identity">
            <strong className="ud-name">{user.name}</strong>
            <code className="ud-uuid" title={user.uuid}>{user?.uuid ? `${user.uuid.slice(0, 8)}…` : '—'}</code>
          </div>
          <UserStatusBadges user={user} />
        </header>

        <section className="ud-usage" aria-label={t('totalUsage', 'Total usage')}>
          <div className="ud-usage-head">
            <span className="ud-label">{t('quotaLabel', 'Quota')}</span>
            <span className="ud-usage-value">
              {formatBytes(used)} / {unlimited ? t('unlimited') : formatBytes(total)}
            </span>
          </div>
          <div
            className={`ud-progress${pct >= 85 ? ' ud-progress--warn' : ''}${pct >= 100 ? ' ud-progress--danger' : ''}`}
            role="progressbar"
            aria-valuenow={pct}
            aria-valuemin={0}
            aria-valuemax={100}
            aria-label={t('quotaUsed', '{{pct}}% used', { pct })}
          >
            <span className="ud-progress-fill" style={{ width: unlimited ? '0%' : `${pct}%` }} />
          </div>
          <span className="ud-usage-note">
            {unlimited ? t('unlimited') : t('quotaUsed', '{{pct}}% used', { pct })}
          </span>
        </section>

        <dl className="ud-grid">
          <div className="ud-cell">
            <span className="ud-ico" aria-hidden="true"><FiWifi /></span>
            <div>
              <dt className="ud-label">{t('activeConnections')}</dt>
              <dd className="ud-value">{user.active_connections ?? 0}/{user.max_logins ?? 0}</dd>
            </div>
          </div>
          <div className="ud-cell">
            <span className="ud-ico" aria-hidden="true"><FiHardDrive /></span>
            <div>
              <dt className="ud-label">{t('th_dataUsed', 'Data Used')}</dt>
              <dd className="ud-value">{formatBytes(used)}</dd>
            </div>
          </div>
          <div className="ud-cell">
            <span className="ud-ico" aria-hidden="true"><FiClock /></span>
            <div>
              <dt className="ud-label">{t('th_expiryDate')}</dt>
              <dd className={`ud-value${expirySoon ? ' is-soon' : ''}`}>
                {fmtDate(user.expiry_date)}
                {d !== Infinity && (
                  <small className="ud-subline">
                    {d < 0
                      ? t('expiredAgo', 'Expired {{days}} days ago', { days: Math.abs(d) })
                      : t('expiresIn', 'Expires in {{days}} days', { days: d })}
                  </small>
                )}
              </dd>
            </div>
          </div>
          <div className="ud-cell">
            <span className="ud-ico" aria-hidden="true"><FiActivity /></span>
            <div>
              <dt className="ud-label">{t('th_lastOnline')}</dt>
              <dd className="ud-value">{user.last_online ? fmtRelative(user.last_online) : t('never', 'Never')}</dd>
            </div>
          </div>
          <div className="ud-cell">
            <span className="ud-ico" aria-hidden="true"><FiGlobe /></span>
            <div>
              <dt className="ud-label">{t('lastLoginIp', 'Last login IP')}</dt>
              <dd className="ud-value">{user.last_login_ip || '—'}</dd>
            </div>
          </div>
        </dl>

        <TrafficHistory days={history} loading={history === null} t={t} />

        <section className="ud-sub">
          <span className="ud-label">{t('subscriptionLink')}</span>
          <div className="ud-linkrow">
            <code className="ud-link">{subscriptionLink || '—'}</code>
            <Button
              size="sm"
              variant="secondary"
              onClick={copyLink}
              disabled={!subscriptionLink}
              icon={copied ? <FiCheck aria-hidden="true" /> : <FiCopy aria-hidden="true" />}
              aria-label={t('copyLink')}
            />
          </div>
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
          {showQr && qr && (
            <div className="ud-qr" aria-label={t('qrAlt', 'Subscription link QR code')}>
              <img src={qr} alt={t('qrAlt', 'Subscription link QR code')} width={180} height={180} />
            </div>
          )}
          <p className="ud-note">{t('subIsOpenvpn')}</p>
        </section>

        <section className="ud-sub" aria-label={t('telegramTitle', 'Telegram')}>
          <span className="ud-label">{t('telegramTitle', 'Telegram')}</span>
          {user.telegram_linked ? (
            <p className="ud-note">
              <strong>{t('telegramLinked', 'Linked to Telegram')}</strong>
              {' · '}
              {t('telegramLinkedHint', 'This user receives expiry reminders in the bot.')}
            </p>
          ) : (
            <>
              <p className="ud-note">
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
                  <p className="ud-note">{t('telegramInviteReady', 'One-time link — copy it now. It is shown only once.')}</p>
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
                  {invitePending && <p className="ud-note">{t('telegramInvitePending', 'An invite is active. Reissuing replaces it.')}</p>}
                </>
              )}
              {inviteError && <p className="ud-alert" role="alert">{inviteError}</p>}
              {inviteNotice && <p className="ud-ok" role="status">{inviteNotice}</p>}
            </>
          )}
        </section>

        <div className="ud-actions">
          <div className="ud-actions-group">
            <Button variant="primary" size="sm" icon={<FiDownload aria-hidden="true" />} title={t('downloadConfigHint', "Download this user's OpenVPN profile (.ovpn).")} onClick={() => onDownload?.(user)}>
              {t('downloadConfig')}
            </Button>
            <Button size="sm" icon={<FiEdit2 aria-hidden="true" />} onClick={() => onEdit?.(user)}>
              {t('rowEdit')}
            </Button>
            <Button size="sm" icon={<FiActivity aria-hidden="true" />} onClick={() => onSessions?.(user)}>
              {t('rowSessions')}
            </Button>
            {onExtend && (
              <Button size="sm" icon={<FiClock aria-hidden="true" />} onClick={() => onExtend?.(user)}>
                {t('extend', 'Extend')}
              </Button>
            )}
            {onToggleStatus && (
              <Button
                size="sm"
                variant={user.is_active ? 'secondary' : 'primary'}
                icon={user.is_active ? <FiUserX aria-hidden="true" /> : <FiUserCheck aria-hidden="true" />}
                onClick={() => onToggleStatus(user)}
              >
                {user.is_active ? t('disableUser') : t('enableUser')}
              </Button>
            )}
            {onResetUsage && (
              <Button size="sm" icon={<FiRefreshCw aria-hidden="true" />} onClick={() => onResetUsage?.(user)}>
                {t('resetUsageButton', 'Reset usage')}
              </Button>
            )}
          </div>
          {onDelete && (
            <div className="ud-actions-group ud-actions-group--danger">
              <Button variant="danger" size="sm" icon={<FiTrash2 aria-hidden="true" />} onClick={() => onDelete?.(user)}>
                {t('rowDelete', 'Delete')}
              </Button>
            </div>
          )}
        </div>
      </div>
    </Modal>
  );
};

export default UserDetailModal;
