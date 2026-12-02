// Copyright (c) 2026 anonysec
// SPDX-License-Identifier: MIT

import { useTranslation } from 'react-i18next';
import { StatusBadge } from './Badge';
import { userSignals } from '../../utils/userStatus';

const ACCOUNT_STATUS: Record<string, string> = {
  expired: 'danger',
  disabled: 'offline',
  expiring: 'warning',
};

/** Connection state plus, when relevant, the account state it must not mask. */
const UserStatusBadges = ({ user }: { user: any }) => {
  const { t } = useTranslation();
  const { connection, account } = userSignals(user);

  return (
    <span className="user-status-badges">
      <StatusBadge
        status={connection === 'online' ? 'online' : 'away'}
        label={connection === 'online' ? t('statusOnline', 'Online') : t('statusOffline', 'Offline')}
      />
      {account !== 'active' && (
        <StatusBadge
          status={ACCOUNT_STATUS[account]}
          label={
            account === 'expired'
              ? t('expired', 'Expired')
              : account === 'disabled'
                ? t('disabled', 'Disabled')
                : t('expiringSoon', 'Expiring soon')
          }
        />
      )}
    </span>
  );
};

export default UserStatusBadges;
