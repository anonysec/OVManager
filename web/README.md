# OVManager Frontend

React SPA for the OVManager panel: user/node management, server stats, audit log, settings, and the Telegram bot configuration UI.

## Stack

- React 19 + Vite 8
- react-router-dom for routing
- i18next (en, fa, ru, cn)
- A small `fetch` wrapper for the panel API (`src/services/api.ts`)
- Vitest for unit tests

## Development

```bash
npm ci
npm run dev        # dev server on http://localhost:5173
npm run lint       # oxlint
npm test           # vitest
npm run build      # production build -> dist/
```

## Notes

- The panel serves at a configurable URL prefix (e.g. `/dashboard/`). The
  backend injects a `<base href>` tag into the served `index.html` at
  runtime, so the build itself is prefix-agnostic (`base: './'`).
- `make build` embeds `dist/` in the panel binary, which serves it. GitHub
  Pages publishes the hand-written site in `.github/docs`, not this app.
