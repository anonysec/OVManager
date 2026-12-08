// Copyright (c) 2026 anonysec
// SPDX-License-Identifier: MIT


import { useTranslation } from 'react-i18next';
import { EmptyState, PanelSkeleton } from '../ui';
import { PanelState } from './Panel';
import { formatBytes } from '../../utils/format';

export default function TopUsers({ items, error, loading, onRetry }: { items?: any; error?: any; loading?: any; onRetry?: any }) {
  const { t } = useTranslation();
  const rows: any[] = (items || []).slice(0, 5);
  const max = Math.max(1, ...rows.map((r: any) => r.bytes || 0));

  const title = t('topUsersCard', 'Top traffic — last 30 days');

  return (
    <section className="ds-traffic-side" aria-label={title}>
      <div className="ds-traffic-side-head">
        <h2>{title}</h2>
      </div>
      <div className="ds-traffic-side-body">
      <PanelState
        loading={loading}
        error={error}
        onRetry={onRetry}
        skeleton={<PanelSkeleton lines={5} label={t('loading', 'Loading…')} />}
      >
        {rows.length > 0 ? (
          <div className="ds-topusers">
            {rows.map((r: any) => (
              <div key={r.name} className="ds-topusers-row">
                <span className="ds-topusers-name" title={r.name}>{r.name}</span>
                <span className="ds-topusers-bar" aria-hidden="true">
                  <span
                    className="ds-topusers-fill"
                    style={{ width: `${Math.round(((r.bytes || 0) / max) * 100)}%` }}
                  />
                </span>
                <span className="ds-topusers-bytes">{formatBytes(r.bytes || 0)}</span>
              </div>
            ))}
          </div>
        ) : (
          <div style={{ padding: 20 }}>
            <EmptyState
              title={t('topUsersEmpty', 'No traffic recorded yet')}
              description={t('topUsersEmptyDesc', 'Once users start connecting, the heaviest will show up here.')}
            />
          </div>
        )}
      </PanelState>
      </div>
    </section>
  );
}
