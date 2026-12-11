# Changelog

## 2.1.1 — 2026-12-11

### Security and audit

- Audit log rebuilt: severity column/filter, event ID, source IP/user agent,
  readable metadata, collapsible raw event. Failed sign-ins and claim attempts
  are audited; request metadata is attached to auth, user, settings, node and
  backup events. No CSV export.
- Security logs now separate **panel sign-in failures** from **tunnel auth**
  and **TLS failures**, with top source IPs and per-node auth/TLS/blocked/live
  counts.
- Alerts page shows the current 8h security status and links to the security
  log. Panel sign-in failures feed the notification bell.
- Panel systemd unit hardening from the 2.1.01 line.

### UI

- Notification popover anchored below the topbar, full-width sheet on phones,
  RTL margins, Escape restores focus to the bell.
- Add/Edit user expiry is a **days** field with the native calendar picker,
  additive `+1d/+7d/+30d/+90d` chips, **Never** as the only clear action, and a
  single focus ring.
- Users list: mobile filters wrap into view; avatar selectors show a checkbox
  affordance; the disruptive Select page action is removed.
- Field audit in dark/light raised input border contrast while keeping section
  dividers quiet.

### Reliability

- Backend error-handling sweep: ignored errors are handled or logged; backup/
  restore checksum reads and PKI writes fail honestly; management sockets close
  with `quit`; management probe no longer causes recurring resets.
- Dependencies updated (Vite, oxlint, jsdom, x/crypto, x/sys).
- Lint gates preserve tool failures; gosec/deadcode/vet/staticcheck clean.
- Release binaries built with Go 1.27.5, which includes the standard-library
  security fixes that failed the previous 1.27.4 scan.

### Upgrade notes

- Panel-only update. Database schema is unchanged.
- Existing audit rows remain readable; older rows may not carry source IP/UA.
- OVNode **2.0.28** is recommended for exact TLS/auth split and graceful
  management close; older nodes stay compatible with estimated TLS counts.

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
