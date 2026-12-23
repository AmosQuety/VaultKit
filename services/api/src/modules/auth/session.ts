import type { FastifyReply } from 'fastify';
import type { AppConfig } from '../../config';
import { appendCookies, serializeCookie } from '../../lib/http';
import { ACCESS_COOKIE, REFRESH_COOKIE, WORKSPACE_COOKIE } from '../../middleware/auth';

const REFRESH_MAX_AGE = 7 * 24 * 60 * 60; // AuthHub refresh tokens last 7 days

function cookieBase(config: AppConfig) {
  const production = config.nodeEnv === 'production';
  // The web app and API usually live on different sites in production, which needs SameSite=None + Secure.
  const crossSite = production && new URL(config.webAppUrl).hostname !== new URL(config.apiBaseUrl).hostname;
  return { httpOnly: true, secure: production, sameSite: (crossSite ? 'None' : 'Lax') as 'None' | 'Lax', path: '/' };
}

export function setSessionCookies(reply: FastifyReply, config: AppConfig, tokens: { access: string; refresh?: string; expiresIn: number; workspaceId: string }) {
  const base = cookieBase(config);
  const cookies = [
    serializeCookie(ACCESS_COOKIE, tokens.access, { ...base, maxAge: tokens.expiresIn }),
    serializeCookie(WORKSPACE_COOKIE, tokens.workspaceId, { ...base, maxAge: REFRESH_MAX_AGE })
  ];
  if (tokens.refresh) cookies.push(serializeCookie(REFRESH_COOKIE, tokens.refresh, { ...base, maxAge: REFRESH_MAX_AGE, path: '/api/v1/auth' }));
  appendCookies(reply, cookies);
}

export function clearSessionCookies(reply: FastifyReply, config: AppConfig) {
  const base = cookieBase(config);
  appendCookies(reply, [
    serializeCookie(ACCESS_COOKIE, '', { ...base, maxAge: 0 }),
    serializeCookie(WORKSPACE_COOKIE, '', { ...base, maxAge: 0 }),
    serializeCookie(REFRESH_COOKIE, '', { ...base, maxAge: 0, path: '/api/v1/auth' })
  ]);
}
