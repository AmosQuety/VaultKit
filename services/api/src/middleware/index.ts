import type { preHandlerHookHandler } from 'fastify';
import type { AppDeps } from '../deps';
import { guard, type GuardOptions } from './auth';
import { idempotency } from './idempotency';
import { rateLimit, type RouteBucket } from './rateLimit';

/** The standard stack for an authenticated route: auth + scope/role, rate limit, idempotency. */
export function protect(deps: AppDeps, opts: GuardOptions & { bucket?: RouteBucket } = {}): preHandlerHookHandler[] {
  return [guard(deps, opts), rateLimit(deps, opts.bucket), idempotency(deps)] as preHandlerHookHandler[];
}

export { guard, requireAuth, assertSameWorkspace } from './auth';
export { parse } from './validate';
