import { useState, useEffect } from 'react';
import apiClient from '../services/api';
import { useTranslation } from 'react-i18next';
import { FiCheck, FiCheckCircle, FiCopy, FiPlus, FiX } from 'react-icons/fi';
import Modal from './Modal';
import { Button, Field } from './ui';
import { copyText } from '../utils/clipboard';
import { userApiPath } from '../utils/userIdentifier';
import { daysUntil } from '../utils/time';

const bytesFromGB = (value: any) => {
  const cleaned = value?.toString().trim();
  if (!cleaned) return null; // empty -> unlimited
  const parsed = parseFloat(cleaned);
  if (Number.isNaN(parsed) || parsed <= 0) return null; // 0 / invalid -> unlimited
  return Math.round(parsed * 1024 * 1024 * 1024);
};

const gbFromBytes = (bytes: any) => {
  if (bytes === null || bytes === undefined) return '';
  const gb = Number(bytes) / 1024 / 1024 / 1024;
  if (!Number.isFinite(gb)) return '';
  return parseFloat(gb.toFixed(2)).toString().replace(/\.00$/, '');
};

const parseError = (err: any, fallback: any) => {
  const detail = err.response?.data?.detail;
  if (Array.isArray(detail)) {
    return detail.map((d: any) => d.msg || JSON.stringify(d)).join(', ');
  }
  if (typeof detail === 'object' && detail !== null) {
    return JSON.stringify(detail);
  }
  return detail || fallback;
};

const localDate = (date = new Date()) =>
  `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`;

const addDaysLocal = (days: number) => {
  const date = new Date();
  date.setDate(date.getDate() + days);
  return localDate(date);
};



const DATE_SHORTCUTS: [string, number][] = [['1d', 1], ['7d', 7], ['30d', 30], ['90d', 90]];

const UserFormModal = ({ user, isOpen, onClose, onSaved, defaults, linkForUser }: { user?: any; isOpen?: any; onClose?: any; onSaved?: any; defaults?: any; linkForUser?: any }) => {
  const isEdit = !!user;
  const days = Number(defaults?.days) || 0;
  const defaultLogins = String(defaults?.maxLogins ?? 0);
  const [name, setName] = useState('');
  const [expiryDate, setExpiryDate] = useState(days > 0 ? addDaysLocal(days) : '');
  const [totalTraffic, setTotalTraffic] = useState('');
  const [maxLogins, setMaxLogins] = useState(defaultLogins);
  const [error, setError] = useState('');
  const [isLoading, setIsLoading] = useState(false);
  const [createdUser, setCreatedUser] = useState<any>(null);
  const [copied, setCopied] = useState(false);
  const { t } = useTranslation();

  useEffect(() => {
    if (isEdit && user) {
      const date = (user.expiry_date || '').slice(0, 10);
      setExpiryDate(date);
      setTotalTraffic(gbFromBytes(user.total));
      setMaxLogins(user.max_logins === null || user.max_logins === undefined ? '0' : user.max_logins.toString());
      setError('');
    } else if (!isEdit && isOpen) {
      setName('');
      setExpiryDate(days > 0 ? addDaysLocal(days) : '');
      setTotalTraffic('');
      setMaxLogins(defaultLogins);
      setCreatedUser(null);
      setCopied(false);
      setError('');
    }
  }, [user, isOpen, isEdit, days, defaultLogins]);

  const reset = () => {
    setName('');
    setExpiryDate(days > 0 ? addDaysLocal(days) : '');
    setTotalTraffic('');
    setMaxLogins(defaultLogins);
    setError('');
    setCreatedUser(null);
    setCopied(false);
  };

  const handleClose = () => {
    onClose();
  };

  const handleSubmit = async (e: any) => {
    if (isLoading) return;
    e.preventDefault();
    setError('');
    setIsLoading(true);
    try {
      const resolvedExpiry = expiryDate;
      const parsedLogins = parseInt(maxLogins, 10);
      const payload = {
        name: isEdit ? user.name : name,
        expiry_date: resolvedExpiry,
        total: bytesFromGB(totalTraffic),
        max_logins: Number.isNaN(parsedLogins) ? 0 : parsedLogins,
      };
      const response = isEdit
        ? await apiClient.put(userApiPath(user), payload)
        : await apiClient.post('/users/', payload);
      if (response.data.success) {
        if (!isEdit) {
          onSaved();
          const created = response.data?.data;
          if (created?.uuid) {
            setCreatedUser(created);
          } else {
            reset();
          }
        } else {
          onSaved();
          onClose();
        }
      } else {
        setError(response.data.msg || t(isEdit ? 'userUpdateFailed' : 'userCreateFailed'));
      }
    } catch (err: any) {
      setError(parseError(err, t(isEdit ? 'userUpdateFailed' : 'userCreateFailed')));
    } finally {
      setIsLoading(false);
    }
  };

  const createdLink = createdUser && linkForUser ? linkForUser(createdUser) : '';
  const pastDate = expiryDate !== '' && expiryDate < localDate();
  const neverExpires = expiryDate === '';

  const handleCopyLink = async () => {
    const ok = createdLink ? await copyText(createdLink) : false;
    setCopied(Boolean(ok));
    setTimeout(() => setCopied(false), 1600);
  };

  return (
    <Modal
      isOpen={isOpen}
      onClose={handleClose}
      title={isEdit ? t('updateUser', 'Update user') : t('addUser', 'Add user')}
      size="medium"
    >
      {createdUser && (
        <div className="uf-created" role="status">
          <FiCheckCircle className="uf-created-icon" aria-hidden="true" />
          <h3 className="uf-created-title">{createdUser.name}</h3>
          <p className="uf-created-note">
            {t('createdNote', 'Hand the profile to the customer — the VPN config is generated on first download.')}
          </p>
          <div className="uf-created-actions">
            <Button
              variant="primary"
              icon={<FiCopy size={14} aria-hidden="true" />}
              onClick={handleCopyLink}
              disabled={!createdLink}
            >
              {copied ? t('createdCopied', 'Link copied') : t('createdCopyLink', 'Copy subscription link')}
            </Button>
          </div>
          <div className="uf-footer">
            <Button variant="ghost" onClick={handleClose}>{t('createdDone', 'Done')}</Button>
          </div>
        </div>
      )}
      {!createdUser && (
      <form onSubmit={handleSubmit} className="uf-form">
        <div className="uf-section">
          <div className="ui-field uf-username-hero">
            <label className="ui-field-label" htmlFor="uf-username">
              {t('username')}
              {!isEdit && <span className="ui-field-required" aria-hidden="true">*</span>}
            </label>
            <div className="ui-field-control uf-name-row">
              <input
                id="uf-username"
                className="ui-input"
                type="text"
                value={isEdit ? (user?.name || '') : name}
                onChange={isEdit ? undefined : (e) => setName(e.target.value)}
                required={!isEdit}
                minLength={isEdit ? undefined : 3}
                maxLength={64}
                disabled={isEdit}
                placeholder={t('usernameHint', '3–64 characters.')}
                aria-invalid={Boolean(error) || undefined}
                aria-describedby={!isEdit ? 'uf-username-hint' : undefined}
              />
            </div>
            {!isEdit && <p className="ui-field-hint" id="uf-username-hint">{t('usernameFootnote', 'Usernames can’t be changed after creation.')}</p>}
          </div>
        </div>

        <section className="uf-section">
          <h3 className="uf-section-title">{t('modal_expiryDate')}</h3>
          <div className="uf-date-field">
            <label className="sr-only" htmlFor="uf-expiry-date">{t('modal_expiryDate')}</label>
            <input
              id="uf-expiry-date"
              className="ui-input"
              type="date"
              value={expiryDate}
              onChange={(e) => setExpiryDate(e.target.value)}
            />
            {expiryDate !== '' && (
              <button
                type="button"
                className="uf-date-clear"
                onClick={() => setExpiryDate('')}
                aria-label={t('expiryNever', 'Never')}
                title={t('expiryNever', 'Never')}
              >
                <FiX size={14} aria-hidden="true" />
              </button>
            )}
          </div>
          <div className="uf-quickrow" role="group" aria-label={t('modal_expiryShortcuts', 'Expiry shortcuts')}>
            {DATE_SHORTCUTS.map(([label, count]) => {
              const target = addDaysLocal(count);
              return (
                <button
                  key={label}
                  type="button"
                  className={`uf-quick${expiryDate === target ? ' is-active' : ''}`}
                  aria-pressed={expiryDate === target}
                  onClick={() => setExpiryDate(target)}
                >
                  +{label}
                </button>
              );
            })}
            <button
              type="button"
              className={`uf-quick${neverExpires ? ' is-active' : ''}`}
              aria-pressed={neverExpires}
              onClick={() => setExpiryDate('')}
            >
              {t('expiryNever', 'Never')}
            </button>
          </div>
          <p className="ui-field-hint">{t('expiryHintDate', 'Pick a date, or leave empty for no expiry.')}</p>
          {expiryDate !== '' && !pastDate && Number.isFinite(daysUntil(expiryDate)) && (
            <p className="uf-expiry-preview">{t('expiresIn', 'Expires in {{days}} days', { days: daysUntil(expiryDate) })}</p>
          )}
          {pastDate && <p className="ui-field-hint uf-expiry-warn">{t('expiryPastDate', 'That date is in the past.')}</p>}
        </section>

        <section className="uf-section">
          <h3 className="uf-section-title">{t('limits', 'Limits')}</h3>
          <div className="uf-limits">
            <Field label={t('modal_totalTraffic')} hint={t('modal_totalTrafficHint')}>
              <input
                type="number"
                value={totalTraffic}
                onChange={(e) => setTotalTraffic(e.target.value)}
                min="0"
                step="0.01"
                placeholder={t('modal_totalTrafficPlaceholder')}
                title={t('modal_totalTrafficHint')}
              />
            </Field>

            <div className="uf-devices">
              <label className="ui-field-label" htmlFor="uf-devices">{t('modal_maxLogins')}</label>
              <div className="uf-devices-row">
                <input
                  id="uf-devices"
                  className="ui-input uf-devices-input"
                  type="number"
                  value={maxLogins}
                  onChange={(e) => setMaxLogins(e.target.value)}
                  min="0"
                  step="1"
                  placeholder={t('modal_maxLoginsPlaceholder')}
                  title={t('modal_maxLoginsHint')}
                  inputMode="numeric"
                />
                <div className="uf-quickrow" role="group" aria-label={t('modal_maxLogins')}>
                  {['1', '2', '0'].map((value) => (
                    <button
                      key={value}
                      type="button"
                      className={`uf-quick${(value === '0' ? (maxLogins === '0' || maxLogins === '') : maxLogins === value) ? ' is-active' : ''}`}
                      aria-pressed={value === '0' ? (maxLogins === '0' || maxLogins === '') : maxLogins === value}
                      aria-label={value === '0' ? t('unlimited', 'Unlimited') : value}
                      onClick={() => setMaxLogins(value)}
                    >
                      {value === '0' ? '∞' : value}
                    </button>
                  ))}
                </div>
              </div>
              <p className="ui-field-hint">{t('modal_maxLoginsHint')}</p>
            </div>
          </div>
        </section>

        {error && <p className="uf-error" role="alert">{error}</p>}

        <div className="uf-footer">
          <Button variant="ghost" onClick={handleClose}>{t('cancelButton')}</Button>
          <Button type="submit" variant="primary" loading={isLoading} icon={isEdit ? <FiCheck size={14} aria-hidden="true" /> : <FiPlus size={14} aria-hidden="true" />}>
            {isEdit ? t('updateUserButton', 'Update User') : t('createUserButton')}
          </Button>
        </div>
      </form>
      )}
    </Modal>
  );
};

export default UserFormModal;
