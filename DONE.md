# Done

## December 2026: VaultKit finished for Phase 1 (branch `feat/finish-vaultkit`)

### What was there before
The API was about half built and had bugs (the Redis client crashed when Redis was not set, the share module was a stub, and four workers listened on one queue and dropped each other's jobs). The web app used fake React type shims and placeholder pages. The mobile app and the workers were stubs. The monorepo did not build.

### What is built now
- **Monorepo**: pnpm 10 + turbo 2, one root `.env`, every package typechecks, builds and tests.
- **API** (`services/api`): AuthHub sign-in with PKCE, state and nonce checks; ID token verified against JWKS; HttpOnly cookies on web, tokens in the body for the phone app; refresh and logout. Workspaces, members, invites, roles and plan limits. Chunked resumable uploads with checksums, versions and quota checks. Folders, tags, search and cursor pagination. Share links with password, expiry, single use and downloads; public approve and request-changes. Notifications (in-app, Expo push, preferences) and signed webhooks. Idempotency keys on every write, per-plan rate limits, signed local file URLs. Fresh migration `0000_init.sql`.
- **Workers** (`services/workers`): one BullMQ worker that runs blur-hash, previews (sm 100, md 400, lg 1200 px WebP), metadata and PDF cover jobs; marks files ready or failed and tells the uploader. Maintenance: expired uploads every 6 hours; daily clean-up, quota recount and cold-file marking.
- **Web app** (`apps/web`): sign-in, workspace creation, dashboard, files with search and bulk actions, folders, file page with versions and previews, share dialog, approvals, share links, members and invites, notifications, settings, and the public share page.
- **Mobile app** (`apps/mobile`): Expo SDK 51 for iOS, Android and the web. Home, files, folders, file page with sharing, upload queue with sync status, notifications and settings. Works offline (SQLite on phones, local storage on the web).
- **Checks**: 94 unit and integration tests; `scripts/e2e.sh` runs the whole stack against real Postgres, Redis and BullMQ, then opens the mobile web build in a DOM and signs in.

### Decisions
- **Workspace in each request**: AuthHub access tokens carry no client id, so the workspace comes from the `X-Workspace-ID` header (phone) or the `vk_workspace` cookie (web), and membership is checked on every request.
- **Scopes**: VaultKit uses the token's scopes limited by the member's role. AuthHub's refresh grant currently returns tokens with no scopes, so VaultKit falls back to the role's scopes. Fixing that in AuthHub would let VaultKit drop the fallback.
- **Confidential AuthHub clients**: each workspace's client secret is stored encrypted (AES-256-GCM with `ENCRYPTION_KEY`) and checked with a client-credentials call when the workspace is created.
- **Invites** give a join link (VaultKit sends no email yet) and are claimed only by a signed-in user with the same verified email.
- **Share link passwords** use scrypt from Node's standard library instead of bcrypt, so there is no native module to build.
- **PDF previews** are a cover card with the page count. A real first-page render needs pdf.js or a sharp build with PDF support.
- **Cold storage** is a flag in the database. Moving the bytes to a cheaper class is a bucket lifecycle rule.
- **Upload completion** joins the chunks in memory (`MAX_UPLOAD_BYTES`, default 500 MB). Very large files would need multipart copy on the store.
- **Deleted files** are soft-deleted; their previews are removed after 7 days and the originals are kept.
- **One React (18.2)** across the repo, because Expo SDK 51 pins it, with pnpm's hoisted layout (`.npmrc`) that Expo needs.
- **Mobile web build** keeps the session in `sessionStorage` and queued files only while the tab is open, because a browser can't reopen a picked file after a reload.

## Earlier work (May 2026)
PKCE sign-in, HttpOnly cookies for the web, PKCE state hardening and the first AuthHub reference notes. All of this was reworked into the code above.
