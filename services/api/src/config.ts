import path from 'path';
import dotenv from 'dotenv';

/** Loads the single root `.env` (README: "Use the root .env file for local development"). */
/** services/api/src (or dist) -> repo root. */
const REPO_ROOT = path.resolve(__dirname, '../../..');

export function loadEnvFile() {
  const candidates = [path.resolve(process.cwd(), '.env'), path.resolve(process.cwd(), '../../.env'), path.resolve(__dirname, '../../../.env')];
  for (const file of candidates) dotenv.config({ path: file });
}

export interface AppConfig {
  nodeEnv: string;
  port: number;
  apiBaseUrl: string;
  webAppUrl: string;
  /** Extra origins allowed by CORS, e.g. an Expo web dev server. */
  corsOrigins: string[];
  publicShareBaseUrl: string;
  mobileRedirectUri: string;
  databaseUrl: string;
  redisUrl: string | null;
  authhub: {
    baseUrl: string;
    jwksUrl: string;
    issuer: string | null;
    developerToken: string;
    scopes: string;
    verifyClientOnCreate: boolean;
  };
  encryptionKey: string | undefined;
  storageSigningSecret: string;
  storage: {
    provider: string;
    localDir: string;
    r2: { accountId: string; accessKeyId: string; secretAccessKey: string; bucket: string; publicUrl: string };
    s3: { endpoint: string; region: string; accessKeyId: string; secretAccessKey: string; bucket: string };
  };
  presignExpirySeconds: number;
  rateLimitWindowSeconds: number;
  allowWorkspaceCreation: boolean;
  workspaceCreationToken: string;
  expoPushAccessToken: string;
}

function list(v: string | undefined): string[] {
  return (v ?? '').split(',').map((s) => s.trim()).filter(Boolean);
}

function bool(v: string | undefined, fallback: boolean): boolean {
  if (v === undefined || v === '') return fallback;
  return ['1', 'true', 'yes', 'on'].includes(v.toLowerCase());
}

/**
 * AuthHub's docs give its base URL with or without `/api/v1`. VaultKit always builds
 * full paths like `/api/v1/oauth/token`, so the base is kept to the origin.
 */
export function authhubOrigin(raw: string): string {
  try {
    return new URL(raw).origin;
  } catch {
    return raw.replace(/\/api\/v1\/?$/, '').replace(/\/+$/, '');
  }
}

export function loadConfig(env: NodeJS.ProcessEnv = process.env): AppConfig {
  const nodeEnv = env.NODE_ENV ?? 'development';
  const production = nodeEnv === 'production';
  const apiBaseUrl = (env.API_BASE_URL ?? `http://localhost:${env.PORT ?? 3001}`).replace(/\/+$/, '');
  const webAppUrl = (env.WEB_APP_URL ?? 'http://localhost:5173').replace(/\/+$/, '');
  const authhubBase = env.AUTHHUB_BASE_URL ?? env.AUTHHUB_URL ?? 'https://authhub-npym.onrender.com/api/v1';
  const origin = authhubOrigin(authhubBase);

  const databaseUrl = env.DATABASE_URL ?? '';
  if (!databaseUrl && production) throw new Error('DATABASE_URL must be set');
  const encryptionKey = env.ENCRYPTION_KEY || env.VAULTKIT_ENCRYPTION_KEY || undefined;
  if (!encryptionKey && production) throw new Error('ENCRYPTION_KEY must be set in production (openssl rand -hex 32)');
  const storageSigningSecret = env.STORAGE_SIGNING_SECRET || encryptionKey || 'dev-only-storage-signing-secret';

  return {
    nodeEnv,
    port: Number(env.PORT ?? 3001),
    apiBaseUrl,
    webAppUrl,
    corsOrigins: [webAppUrl, ...list(env.CORS_ORIGINS)],
    publicShareBaseUrl: (env.PUBLIC_SHARE_BASE_URL || webAppUrl).replace(/\/+$/, ''),
    mobileRedirectUri: env.MOBILE_REDIRECT_URI ?? 'vaultkit://auth/callback',
    databaseUrl,
    redisUrl: env.REDIS_URL || null,
    authhub: {
      baseUrl: origin,
      jwksUrl: env.AUTHHUB_JWKS_URL || `${origin}/api/v1/oidc/.well-known/jwks.json`,
      issuer: env.AUTHHUB_ISSUER || null,
      developerToken: env.AUTHHUB_DEVELOPER_ACCESS_TOKEN || env.AUTHHUB_ADMIN_TOKEN || '',
      scopes: env.AUTHHUB_SCOPES || 'openid profile email files:read files:upload files:delete workspace:manage',
      verifyClientOnCreate: bool(env.AUTHHUB_VERIFY_CLIENT_ON_CREATE, true)
    },
    encryptionKey,
    storageSigningSecret,
    storage: {
      provider: (env.STORAGE_PROVIDER ?? 'local').toLowerCase(),
      // One folder for the API and the workers: relative paths count from the repo root.
      localDir: path.resolve(REPO_ROOT, env.LOCAL_STORAGE_DIR || 'storage'),
      r2: {
        accountId: env.R2_ACCOUNT_ID ?? '',
        accessKeyId: env.R2_ACCESS_KEY_ID ?? '',
        secretAccessKey: env.R2_SECRET_ACCESS_KEY ?? env.R2_ACCESS_KEY_SECRET ?? '',
        bucket: env.R2_BUCKET ?? env.R2_BUCKET_NAME ?? '',
        publicUrl: env.R2_PUBLIC_URL ?? ''
      },
      s3: {
        endpoint: env.S3_ENDPOINT ?? env.B2_ENDPOINT ?? env.BACKBLAZE_ENDPOINT ?? '',
        region: env.S3_REGION ?? env.B2_REGION ?? env.BACKBLAZE_REGION ?? 'us-east-1',
        accessKeyId: env.S3_ACCESS_KEY_ID ?? env.B2_ACCESS_KEY_ID ?? env.BACKBLAZE_KEY_ID ?? '',
        secretAccessKey: env.S3_SECRET_ACCESS_KEY ?? env.B2_SECRET_ACCESS_KEY ?? env.BACKBLAZE_APPLICATION_KEY ?? '',
        bucket: env.S3_BUCKET ?? env.B2_BUCKET ?? env.BACKBLAZE_BUCKET ?? ''
      }
    },
    presignExpirySeconds: Math.min(Number(env.PRESIGN_EXPIRY_SECONDS ?? 3600), 3600),
    rateLimitWindowSeconds: Math.max(1, Math.round(Number(env.RATE_LIMIT_WINDOW_MS ?? 60000) / 1000)),
    allowWorkspaceCreation: bool(env.ALLOW_WORKSPACE_CREATION, true),
    workspaceCreationToken: env.WORKSPACE_CREATION_TOKEN ?? '',
    expoPushAccessToken: env.EXPO_PUSH_ACCESS_TOKEN ?? ''
  };
}
