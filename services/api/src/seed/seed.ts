import { eq } from 'drizzle-orm';
import { loadConfig, loadEnvFile } from '../config';
import { createDb } from '../db/client';
import { subscriptions, workspace_members, workspaces } from '../db/schema';

/**
 * Creates a development workspace and admin member.
 * Set SEED_AUTHHUB_CLIENT_ID, SEED_AUTHHUB_TENANT_ID and SEED_AUTHHUB_USER_ID to the
 * ids of a real AuthHub client and user if you want to sign in to it.
 */
async function main() {
  loadEnvFile();
  const config = loadConfig();
  const { db, close } = createDb(config.databaseUrl);
  const slug = process.env.SEED_WORKSPACE_SLUG ?? 'test-workspace';
  const existing = await db.select().from(workspaces).where(eq(workspaces.slug, slug)).limit(1);
  let ws = existing[0];
  if (!ws) {
    [ws] = await db
      .insert(workspaces)
      .values({
        name: 'Test Workspace',
        slug,
        authhub_tenant_id: process.env.SEED_AUTHHUB_TENANT_ID ?? 'tenant_test_workspace',
        authhub_client_id: process.env.SEED_AUTHHUB_CLIENT_ID ?? 'client_test_workspace',
        plan: 'free'
      })
      .returning();
    await db.insert(subscriptions).values({ workspace_id: ws.id, plan: 'free', currency: 'UGX', amount: 0 });
  }
  await db
    .insert(workspace_members)
    .values({
      workspace_id: ws.id,
      authhub_user_id: process.env.SEED_AUTHHUB_USER_ID ?? 'authhub_user_test_1',
      email: process.env.SEED_EMAIL ?? 'owner@example.com',
      display_name: 'Owner Test',
      role: 'admin',
      joined_at: new Date()
    })
    .onConflictDoNothing();
  console.log(`Seeded workspace "${slug}" (${ws.id})`);
  await close();
}

main().catch((err) => {
  console.error('Seeding failed', err);
  process.exit(1);
});
