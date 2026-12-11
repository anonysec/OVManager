import { describe, expect, it } from 'vitest';
import { formatAuditAction } from './auditLabels';

const t = ((_key: string, opts: { defaultValue: string }) => opts.defaultValue) as any;

describe('formatAuditAction', () => {
  it('uses shared labels for dotted and threshold actions', () => {
    expect(formatAuditAction(t, 'User.Create')).toBe('Create User');
    expect(formatAuditAction(t, 'db_restore')).toBe('DB Restore');
    expect(formatAuditAction(t, 'threshold_usage')).toBe('Usage Alert');
  });

  it('falls back to title-cased words for unknown actions', () => {
    expect(formatAuditAction(t, 'Unknown.Action')).toBe('Unknown Action');
    expect(formatAuditAction(t, null)).toBe('—');
  });
});
