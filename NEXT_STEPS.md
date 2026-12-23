# Next steps

## Needs Nabasa
1. **AuthHub client per workspace**: allow the VaultKit scopes and register the redirect URIs (see README, "AuthHub setup").
2. **Production `.env`**: set `ENCRYPTION_KEY` (required), `DATABASE_URL`, `REDIS_URL`, R2 keys and `STORAGE_PROVIDER=r2`.
3. **AuthHub refresh bug**: the refresh grant returns access tokens with empty `scopes`. VaultKit works around it, but it is better fixed in AuthHub.
4. **Phone testing**: run `pnpm --filter @vaultkit/mobile start` and open it in Expo Go on Android and iPhone: sign-in, upload in airplane mode then reconnect, offline rename.
5. **Push notifications**: create an EAS project and put its id in `apps/mobile/app.json` under `extra.eas.projectId`.
6. **Hosting**: decide where the workers run (they need the same Redis and database as the API).

## Not built yet (later phases)
- GraphQL API (plan item 4-E).
- Payments and plan upgrades (5-A); plans are set in the database for now.
- Invite emails (invites give a link to send yourself).
- AI auto-tagging, OpenTelemetry tracing.
- Real first-page PDF previews and video thumbnails.
- Multipart upload completion for files over 500 MB.
- A browser test run with Playwright (the checks use a DOM in Node today).
