import path from 'path';
import { Pool } from 'pg';
import { drizzle } from 'drizzle-orm/node-postgres';
import { migrate } from 'drizzle-orm/node-postgres/migrator';
import { loadConfig, loadEnvFile } from '../config';

/**
 * Applies the SQL migrations in src/db/migrations.
 * A database first set up with `drizzle-kit push` (the old `migrate` script) already has
 * the tables: run `pnpm --filter @vaultkit/api db:push` there instead, which diffs the
 * schema and applies only what changed.
 */
async function main() {
  loadEnvFile();
  const { databaseUrl } = loadConfig();
  if (!databaseUrl) throw new Error('DATABASE_URL must be set');
  const local = /localhost|127\.0\.0\.1/.test(databaseUrl);
  const pool = new Pool({ connectionString: databaseUrl, ssl: local ? undefined : { rejectUnauthorized: false } });
  await migrate(drizzle(pool), { migrationsFolder: path.resolve(__dirname, 'migrations') });
  await pool.end();
  console.log('Migrations applied');
}

main().catch((err) => {
  console.error('Migration failed:', err);
  process.exit(1);
});
