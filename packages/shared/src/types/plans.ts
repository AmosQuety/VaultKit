import type { PlanLimits } from './api.types';

const GB = 1024 * 1024 * 1024;

/** Plan limits from docs/vaultkit-requirements.md (FR9, NFR7) and docs/vaultkit-api.md. */
export const PLAN_LIMITS: Record<'free' | 'pro' | 'agency', PlanLimits> = {
  free: { storage_bytes: 2 * GB, members: 3, active_share_links: 5, uploads_per_minute: 50, requests_per_minute: 300 },
  pro: { storage_bytes: 50 * GB, members: 20, active_share_links: null, uploads_per_minute: 200, requests_per_minute: 600 },
  agency: { storage_bytes: 500 * GB, members: null, active_share_links: null, uploads_per_minute: 500, requests_per_minute: 2000 }
};

export function limitsForPlan(plan: string): PlanLimits {
  return PLAN_LIMITS[(plan as keyof typeof PLAN_LIMITS)] ?? PLAN_LIMITS.free;
}

/** Monthly prices in UGX (FR9). */
export const PLAN_PRICES_UGX: Record<'free' | 'pro' | 'agency', number> = { free: 0, pro: 35000, agency: 120000 };
