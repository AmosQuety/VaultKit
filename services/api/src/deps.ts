import type { StorageAdapter } from '@vaultkit/storage-adapter';
import type { AppConfig } from './config';
import type { Db } from './db/client';
import type { KeyValueStore } from './lib/kv';
import type { JobQueue } from './lib/queue';
import type { SecretBox } from './lib/crypto';
import type { TokenVerifier } from './auth/tokens';
import type { AuthHubClient } from './modules/auth/authhub.client';
import type { Notifier } from './modules/notifications/notifier';

/** Everything the API talks to. `server.ts` wires the real ones; tests pass fakes. */
export interface AppDeps {
  config: AppConfig;
  db: Db;
  kv: KeyValueStore;
  storage: StorageAdapter;
  queue: JobQueue;
  verifyToken: TokenVerifier;
  authhub: AuthHubClient;
  secrets: SecretBox;
  notifier: Notifier;
}
