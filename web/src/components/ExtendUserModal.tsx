import { useState, useEffect } from 'react';
import { useTranslation } from 'react-i18next';
import Modal from './Modal';
import { Button, Field } from './ui';
import { errorMessageOf } from '../utils/errorMessage';
import { fmtDate } from '../utils/time';
import { formatBytes } from '../utils/format';
import './ExtendUserModal.css';

const ExtendUserModal = ({ user, isOpen, onClose, onExtend }: { user?: any; isOpen?: any; onClose?: any; onExtend?: any }) => {
  const { t } = useTranslation();
  const [days, setDays] = useState('30');
  const [extraGb, setExtraGb] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  useEffect(() => {
    if (isOpen) {
      setDays('30');
      setExtraGb('');
      setError('');
      setBusy(false);
    }
  }, [isOpen, user]);

  if (!user) return null;

  const handleSubmit = async (e: any) => {
    if (busy) return;
    e.preventDefault();
    setError('');
    const d = Number(days || 0);
    const gb = extraGb.trim() === '' ? 0 : Number(extraGb);
    if ((!Number.isFinite(d) || d < 0) || (!Number.isFinite(gb) || gb < 0)) {
      setError(t('invalidExtendInput', 'Enter valid non-negative numbers.'));
      return;
    }
    if (d > 3650) {
      setError(t('daysTooLarge', 'Days cannot exceed 3650.'));
      return;
    }
    const bytes = Math.round(gb * 1024 * 1024 * 1024);
    if (d === 0 && bytes === 0) {
      setError(t('extendEmpty', 'Enter days or traffic to add.'));
      return;
    }
    setBusy(true);
    try {
      await onExtend?.(user, { days: Math.floor(d), bytes });
      onClose();
    } catch (err: any) {
      setError(errorMessageOf(err, t('error')));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Modal isOpen={isOpen} onClose={busy ? undefined : onClose} title={`${t('extend', 'Extend')} — ${user.name}`} size="small">
      <form onSubmit={handleSubmit} className="xu-form">
        <div className="xu-summary">
          <div className="xu-fact">
            <span className="xu-label">{t('th_expiryDate', 'Expiry Date')}</span>
            <strong>{user.expiry_date ? fmtDate(user.expiry_date) : t('never', 'Never')}</strong>
          </div>
          <div className="xu-fact">
            <span className="xu-label">{t('quotaLabel', 'Quota')}</span>
            <strong>{Number(user.total) > 0 ? formatBytes(user.total) : t('unlimited', 'Unlimited')}</strong>
          </div>
        </div>

        <div className="xu-fields">
          <Field label={t('extendDays', 'Add days')} hint={t('extendDaysHint', 'Added to the current expiry date.')}>
            <input
              id="extend-days"
              type="number"
              min="0"
              max="3650"
              step="1"
              value={days}
              onChange={(e) => setDays(e.target.value)}
            />
          </Field>
          <Field label={t('extendTrafficGb', 'Add traffic (GB)')} hint={t('extendTrafficHint', 'Added to the current quota. Leave 0 to keep quota.')}>
            <input
              id="extend-gb"
              type="number"
              min="0"
              step="0.1"
              value={extraGb}
              onChange={(e) => setExtraGb(e.target.value)}
              placeholder="0"
            />
          </Field>
        </div>

        <div className="xu-chips" role="group" aria-label={t('quickExtend', 'Quick extend')}>
          {[7, 30, 90].map((d) => (
            <button
              key={d}
              type="button"
              className={`xu-chip${String(d) === String(days) ? ' is-active' : ''}`}
              aria-pressed={String(d) === String(days)}
              onClick={() => setDays(String(d))}
            >
              +{d}d
            </button>
          ))}
        </div>

        {error && <p className="xu-error" role="alert">{error}</p>}

        <div className="xu-footer">
          <Button variant="ghost" onClick={onClose} disabled={busy}>{t('cancelButton')}</Button>
          <Button type="submit" variant="primary" loading={busy}>{t('extend', 'Extend')}</Button>
        </div>
      </form>
    </Modal>
  );
};

export default ExtendUserModal;
