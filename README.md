# VaultKit

VaultKit is a digital asset manager for East African teams, agencies and creators. It is built for slow and unreliable connections: uploads go in small resumable parts, previews load as a blur first, the mobile app works offline, and clients approve work from a plain link that opens well on WhatsApp.

## What it does

- **Workspaces** with admins, editors and viewers. Sign-in goes through AuthHub (OAuth 2.0 + OpenID Connect with PKCE). Each workspace brings its own AuthHub client.
- **Uploads** in 512 KB chunks with a checksum per chunk and a SHA-256 for the whole file. A dropped connection resumes from the next missing chunk. Uploading to an existing file makes a new version.
- **Previews**: workers make a blur-hash and 100, 400 and 1200 px WebP previews for images, a cover card for PDFs, and read metadata.
- **Folders, tags and search** with cursor pagination, filters by type, tag, uploader, approval state and date.
- **Share links** with expiry, password, single use and download permission. The public page (`/s/:token`) lets a client approve or ask for changes; the team gets notified.
- **Notifications** in the app, by Expo push on phones, and signed webhooks.
- **Plans** (free, pro, agency) with storage, member, share link and rate limits, and quota warnings at 80% and 100%.
- **Mobile app** that works offline: files, folders and search from a local copy, an upload queue that survives restarts, and renames or tags made offline that sync later. The same app runs on the web.

## Layout

| Path | What it is |
| --- | --- |
| `services/api` | Fastify 5 API, Drizzle ORM on Postgres, BullMQ queue, Redis |
| `services/workers` | BullMQ workers (sharp, blurhash) and daily maintenance jobs |
| `apps/web` | Dashboard and the public share page (React 18, Vite) |
| `apps/mobile` | Expo SDK 51 app for iOS, Android and the web |
| `packages/shared` | Types, plan limits and helpers used everywhere |
| `packages/storage-adapter` | Storage for Cloudflare R2, any S3-compatible store (Backblaze B2, AWS) and local disk |
| `scripts/` | Fake AuthHub for local work, end-to-end smoke tests |
| `docs/` | Requirements, architecture, API, schema, AuthHub notes, design system |

## Run it locally

Needs Node 22, pnpm 10, Postgres 16 and Redis 7.

```bash
pnpm install
cp .env.example .env          # then set DATABASE_URL, REDIS_URL, ENCRYPTION_KEY, AUTHHUB_BASE_URL
pnpm build                    # builds shared packages and the API (the workers import from it)
pnpm --filter @vaultkit/api migrate
```

Start what you need, each in its own terminal:

```bash
pnpm --filter @vaultkit/api dev          # http://localhost:3001
pnpm --filter @vaultkit/workers dev
pnpm --filter @vaultkit/web dev          # http://localhost:5173 (proxies /api to the API)
pnpm --filter @vaultkit/mobile web       # mobile app in the browser, http://localhost:8081
pnpm --filter @vaultkit/mobile start     # mobile app on a phone with Expo Go
```

For the mobile app set `EXPO_PUBLIC_API_BASE_URL` in `apps/mobile/.env` (see `.env.example` there). A phone needs your computer's LAN address, not `localhost`.

A database that was set up earlier with `drizzle-kit push` (rather than migrations) should keep using `pnpm --filter @vaultkit/api db:push`.

### AuthHub setup for a workspace

1. In AuthHub, create a **confidential** OAuth client for the workspace.
2. Allow the scopes `openid profile email files:read files:upload files:delete workspace:manage`.
3. Register the redirect URIs: `<WEB_APP_URL>/auth/callback` for the web app, `vaultkit://auth/callback` for the phone app, and `<mobile web URL>/auth/callback` for the mobile app's web build (add that last one to `MOBILE_REDIRECT_URIS` too).
4. Create the workspace with `POST /api/v1/workspaces` (or the web app's "Create workspace" page) using the tenant id, client id and client secret. VaultKit checks the secret with AuthHub and stores it encrypted.

## Tests

```bash
pnpm test        # 94 tests: API (55), workers (6), web (10), mobile sync core (7), shared (11), storage (5)
pnpm typecheck
```

API and worker tests run on an in-process Postgres (PGlite), so they need no database.

The end-to-end check runs the real API, workers, Postgres, Redis and a fake AuthHub, then drives the mobile web build in a DOM:

```bash
pnpm --filter @vaultkit/mobile build:web
DATABASE_URL=postgres://user:pass@localhost:5432/empty_db REDIS_URL=redis://localhost:6379 scripts/e2e.sh
```

## Deploying

- **API**: `pnpm --filter @vaultkit/api build` then `node services/api/dist/server.js`. Run `node services/api/dist/db/migrate.js` on release.
- **Workers**: `node --import tsx services/workers/src/index.ts`, same `.env`, same Redis and database.
- **Web**: `pnpm --filter @vaultkit/web build`, serve `apps/web/dist` and send `/api` to the API (or set `VITE_API_BASE_URL`).
- **Mobile web**: `pnpm --filter @vaultkit/mobile build:web`, serve `apps/mobile/dist-web` as a single-page app with `/api` sent to the API.
- **Phones**: build with EAS (`eas build`). Push notifications need an EAS project id in `app.json`.
- For cold storage, add a lifecycle rule on the bucket. VaultKit marks files untouched for 90 days as cold.

## Docs

- `docs/vaultkit-requirements.md`, `docs/vaultkit-architecture.md`, `docs/vaultkit-api.md`, `docs/vaultkit-schema.md`
- `docs/vaultkit-authhub.md` and `docs/Vaultkit  AUTHHUB_REFERENCE.md` for sign-in
- `docs/Vaultkit  DESIGN_SYSTEM.md` for colours, type and components
- `DONE.md` for what is built and the decisions behind it, `NEXT_STEPS.md` for what is left
