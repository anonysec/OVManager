# Changelog

## 2.1.0 — 2026-12-08

### Major

- Operations console refresh across login, dashboard, users, nodes, settings,
  logs and notifications, usable from 320 px phones through desktop, in light
  and dark themes and RTL.
- Full node session diagnostics: resolved username, client IP/port, real RX/TX,
  and best-effort device/app identity from OVNode 2.0.24.
- Telegram control plane: one panel administrator with multiple linked Chat
  IDs, customer-safe inline sharing, node/settings/logs/backup management and
  undo.
- One portal administrator, dedicated subscription listener on port 2053,
  opaque subscription tokens and multi-domain ACME.

### Minor

- Users: card list through tablet widths, avatar row selection, floating bulk
  actions, compact add/edit/extend/sessions/download modals, single expiry
  picker with presets, and separate expiry/quota signals.
- Nodes: drawer tabs, resolved session names, real session traffic, device
  identity, compact forms, location removal, live health filters and undo.
- Dashboard: operations-first KPI rail, combined traffic/top-users card,
  24h/7d/30d/all ranges, grouped alerts and dismissal.
- Settings: URL-persisted tabs and deep links, backup/system/interface/display
  sections, log presets and security view.
- PWA install, single toast provider, command palette and shortcut polish,
  i18n/RTL/token guards, unused translation/CSS cleanup, and isolated
  Playwright smoke coverage.

### Hotfix

- Command palette now renders outside the inert app root; add-user deep link
  and the online-user filter work again.
- Toasts stay outside the inert root, and Escape no longer discards an edited
  form.
- Node contract regenerated with peer-device fields; session/device
  pass-through covered by tests.
- Certificate reload without SNI, silent session-401 handling, backup/restore
  cleanup, modal focus and mobile overflow fixes.

### Upgrade notes

- OVNode 2.0.24 or newer is required for device/client chips. Older nodes keep
  working but show no device identity.
- Panel port 2096; subscription port 2053; no 443 listener.
- Updating OVNode restarts OpenVPN and briefly reconnects clients. Make a
  backup first and use a maintenance window.

Older release notes: https://anonysec.github.io/OVManager/wiki/changelog.html
