import type { FastifyReply, FastifyRequest } from 'fastify';
import type { PageMeta } from '@vaultkit/shared';

export function ok<T>(data: T, meta?: PageMeta) {
  return meta ? { success: true as const, data, meta } : { success: true as const, data };
}

export interface CookieOptions {
  maxAge?: number;
  httpOnly?: boolean;
  secure?: boolean;
  sameSite?: 'Lax' | 'Strict' | 'None';
  path?: string;
}

export function serializeCookie(name: string, value: string, opts: CookieOptions = {}): string {
  let out = `${name}=${encodeURIComponent(value)}`;
  if (opts.maxAge !== undefined) out += `; Max-Age=${Math.floor(opts.maxAge)}`;
  out += `; Path=${opts.path ?? '/'}`;
  if (opts.httpOnly ?? true) out += '; HttpOnly';
  if (opts.secure) out += '; Secure';
  out += `; SameSite=${opts.sameSite ?? 'Lax'}`;
  return out;
}

export function parseCookies(header: string | undefined): Record<string, string> {
  const out: Record<string, string> = {};
  if (!header) return out;
  for (const part of header.split(';')) {
    const idx = part.indexOf('=');
    if (idx === -1) continue;
    const key = part.slice(0, idx).trim();
    const raw = part.slice(idx + 1).trim();
    try {
      out[key] = decodeURIComponent(raw);
    } catch {
      out[key] = raw;
    }
  }
  return out;
}

export function appendCookies(reply: FastifyReply, cookies: string[]) {
  const existing = reply.getHeader('set-cookie');
  const list = Array.isArray(existing) ? existing.map(String) : existing ? [String(existing)] : [];
  reply.header('set-cookie', [...list, ...cookies]);
}

export function clientIp(request: FastifyRequest): string {
  return request.ip;
}

export function headerValue(request: FastifyRequest, name: string): string | undefined {
  const v = request.headers[name.toLowerCase()];
  if (Array.isArray(v)) return v[0];
  return v ?? undefined;
}
