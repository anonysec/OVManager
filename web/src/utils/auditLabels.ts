// Shared audit action names so Logs and My activity read the same way.
import type { TFunction } from 'i18next';

export const AUDIT_ACTION_LABELS: Record<string, string> = {
  'Auth.Login': 'Sign In',
  'Auth.Claim': 'Administrator Claim',
  'Auth.Recover': 'Account Recovery',
  'User.Create': 'Create User',
  'User.Update': 'Update User',
  'User.Delete': 'Delete User',
  'User.Status': 'Toggle User Status',
  'User.Restore': 'Restore User',
  'User.ResetUsage': 'Reset User Usage',
  'Node.Create': 'Add Node',
  'Node.Update': 'Update Node',
  'Node.Delete': 'Delete Node',
  'Admin.Create': 'Add Administrator',
  'Admin.Delete': 'Delete Administrator',
  'Admin.Settings': 'Change Settings',
  'Admin.UrlPath': 'Change URL Path',
  'db_restore': 'DB Restore',
  'Backup.Create': 'Create Backup',
  'Backup.Restore': 'Restore Backup',
  'Setting.Update': 'Change Settings',
  'threshold_usage': 'Usage Alert',
  'threshold_expiry': 'Expiry Alert',
  'threshold_cpu': 'CPU Alert',
  'tls_acme.renew': 'Renew Certificate',
  'User.ActivationIssue': 'Issue Invite',
  'User.ActivationRevoke': 'Revoke Invite',
  'User.RotateSubscription': 'Rotate Subscription',
  'TelegramAdmin.Add': 'Add Telegram Admin',
  'TelegramAdmin.Remove': 'Remove Telegram Admin',
};

export const formatAuditAction = (t: TFunction, action?: string | null) => {
  const raw = String(action || '').trim();
  if (!raw) return '—';
  return t(`auditAction_${raw}`, {
    defaultValue: AUDIT_ACTION_LABELS[raw] || raw.replace(/[._]/g, ' ').replace(/\b\w/g, (c) => c.toUpperCase()),
  });
};
