# Changelog

## 2.1.13 — 2026-12-11

- Security logs overhaul:
  - Panel sign-in failures are separated from tunnel authentication and TLS
    failures. Panel rows show target, time, source IP and reason; top source
    IPs are summarized.
  - Per-node rows show tunnel auth, TLS, blocked and live counts separately.
  - Added a direct **Configure alerts** link and an Alerts-page security status
    card with the same 8h numbers.
  - Panel sign-in failures now feed the notification bell (under the existing
    Authentication errors preference).
- Backend: `tls_failures` is read from the node and kept separate from auth
  failures; failed panel sign-ins/claim attempts are read from the audit trail
  as `panel_auth_events` with source metadata.
- Added backend and Playwright coverage for panel auth separation and alert
  status.

## 2.1.12 — 2026-12-11

- Removed CSV export from the project entirely. The audit log keeps severity,
  structured source detail and raw event view, but has no export action and no
  CSV i18n key.
- Added an e2e assertion that no Export CSV control exists.

## 2.1.11 — 2026-12-11

- Audit log is now structured and exportable:
  - **Severity** column and filter (info/warning/error/critical).
  - Detail shows the message, source **IP**, **user agent**, event ID and a
    metadata table; raw JSON stays available in a collapsible block.
  - **Export CSV** for the filtered/sorted trail with formula-injection
    protection.
  - Loads the latest 500 events instead of 200.
- Audit rows now carry request source metadata for sign-in, claim/recover,
  user mutations, settings, node create/delete/re-pin/settings and backup
  create/delete. Failed sign-ins and failed claims are recorded with source
  IP/user agent.
- Added backend tests for request metadata and failed-login auditing, plus
  Playwright coverage for detail, severity filter and CSV export.

## 2.1.10 — 2026-12-11

- Removed **Select page** entirely. The filter row now contains only filter
  chips (plus the contextual Clear action); row selection stays on the
  individual avatar checkboxes.
- Added an e2e assertion that no select-page action exists in the filter row.

## 2.1.09 — 2026-12-11

- Users list on phones: all seven filter chips now wrap instead of hiding
  behind a horizontal scroll; no filter is off-screen.
- Avatar row selectors now show a visible empty checkbox ring before selection
  and a filled check when selected, so bulk selection is discoverable.
- **Select page** moved into the filter row and toggles to **Clear**; it works
  on desktop and mobile.
- The rows-per-page select now uses the shared field border token.
- Added Playwright coverage for the mobile filters, avatar affordance and
  select/clear-page flow.

## 2.1.08 — 2026-12-11

- Audited every form field across the app in dark and light themes (104 fields,
  14 views): text and placeholder contrast already pass AA, no horizontal
  overflow, focus indicators present.
- Raised the form-field border contrast from 1.26:1/1.36:1 to **2.08:1**
  (dark) and **2.10:1** (light). Applied to shared inputs, Settings fields,
  Logs filters and the expiry control; section/table dividers keep the quieter
  `--border` token.

## 2.1.07 — 2026-12-11

- Fixed the expiry days field showing a second focus border while typing. The
  inner input no longer draws the global focus halo; only the wrapper draws the
  ring.
- Added a Playwright assertion that the inner input has no box shadow when the
  wrapper is focused.

## 2.1.06 — 2026-12-11

- Removed the expiry clear X; the **Never** chip is the single clear action.
  The days unit hides when the field is empty, so it no longer reads “Never d”.
- Expiry preview is announced to screen readers (`aria-live`).
- Reviewed the Add/Edit user window at 320, 390 and 1440px: no horizontal
  overflow, calendar keeps a visible focus ring, sticky footer intact.
- Updated the unit/e2e checks to clear via **Never**.

## 2.1.05 — 2026-12-11

- Add/Edit user expiry is now a **days** field. The calendar icon still opens
  the native date picker, and the exact date is shown under the field.
- Quick expiry chips (`+1d`, `+7d`, `+30d`, `+90d`) now **add** to the current
  day count instead of replacing it.
- The inline clear X sits inside the days field, so it no longer overlaps the
  calendar picker after the reposition.
- Editing a user without touching expiry keeps the exact stored date.
- Updated the expiry hint/heading in all four locales.

## 2.1.04 — 2026-12-10

- Notification popover: Escape now returns focus to the bell, and the trigger
  exposes `aria-haspopup`/`aria-controls` for assistive technology.
- Fixed the RTL phone sheet collapsing to a narrow box; it now keeps the same
  12px margins as LTR.
- Updated frontend dev dependencies (Vite 8.4.2, oxlint 1.97.0, jsdom 31.1.0)
  and `golang.org/x/crypto` 0.61.0 / `x/sys` 0.51.0. No vulnerabilities.
- Added Playwright coverage for Escape focus return and the RTL mobile sheet.

## 2.1.03 — 2026-12-10

- Reworked the topbar notification window: it now opens below the fixed
  topbar instead of overlapping it, uses a wider desktop panel, keeps the
  header sticky while scrolling, and becomes a full-width sheet on phones.
- Added Playwright coverage for the popover's position on desktop and mobile.

## 2.1.02 — 2026-12-10

- Fixed: Telegram extend and subscription-rotation commands now report a
  failure instead of claiming success when the database write fails.
- Fixed: user updates reject a non-string `expiry_date` instead of silently
  clearing the expiry.
- Fixed: health checks report a failed `PRAGMA quick_check` instead of `ok`;
  TLS/ACME metadata and rollback failures are logged.
- Fixed: node certificate and extra-port persistence failures are surfaced;
  revocation cleanup, policy sync and audit-adjacent writes log failures.
- Changed: `install.sh` is shellcheck-clean.

## 2.1.01 — 2026-12-09

### Hotfix

- User delete is immediate again. The previous 10-second in-page timer made
  the row stay visible and was cancelled if the page was left; the confirmed
  delete now calls the API directly, removes the row, and reports errors in the
  confirmation dialog.

### Security

- Panel and node systemd units hardened via drop-ins and installer templates:
  panel exposure 8.6 → 3.3, node 8.3 → 5.9. OpenVPN, device identity and panel
  login were verified after the restarts.

### Dependencies

- Applied the open Dependabot updates manually: SQLite 1.64.0, x/crypto
  0.60.0, Vite 8.4.1, Vitest 5.1.2, Playwright 1.65.2 and related frontend
  packages.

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
