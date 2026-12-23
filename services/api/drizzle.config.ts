import { defineConfig } from 'drizzle-kit';
import { loadEnvFile } from './src/config';

loadEnvFile();

export default defineConfig({
  schema: './src/db/schema.ts',
  out: './src/db/migrations',
  dialect: 'postgresql',
  dbCredentials: { url: process.env.DATABASE_URL ?? 'postgres://localhost:5432/vaultkit' },
  verbose: true,
  strict: true
});
