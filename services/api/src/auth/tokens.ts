import { createPublicKey, verify as verifySignature, KeyObject, JsonWebKey } from 'crypto';

export interface VerifiedToken {
  sub: string;
  claims: Record<string, unknown>;
}

/** Verifies an AuthHub-issued JWT and returns its claims. Throws on any problem. */
export type TokenVerifier = (token: string, opts?: { audience?: string }) => Promise<VerifiedToken>;

interface Jwk extends JsonWebKey {
  kid?: string;
  alg?: string;
}

function b64urlJson(part: string): Record<string, any> {
  return JSON.parse(Buffer.from(part, 'base64url').toString('utf8'));
}

const ALGORITHMS: Record<string, string> = { RS256: 'RSA-SHA256', RS384: 'RSA-SHA384', RS512: 'RSA-SHA512' };

/**
 * Verifies RS256 JWTs against a JWKS. Keys are cached for 10 minutes (workplan 1-C);
 * an unknown `kid` triggers one early refresh so AuthHub key rotation works without
 * a restart, and a JWKS outage falls back to the last good key set.
 */
export function createJwksVerifier(opts: {
  jwksUrl: string;
  issuer?: string | null;
  cacheMs?: number;
  clockToleranceSec?: number;
  fetchImpl?: typeof fetch;
}): TokenVerifier {
  const cacheMs = opts.cacheMs ?? 10 * 60 * 1000;
  const tolerance = opts.clockToleranceSec ?? 30;
  const doFetch = opts.fetchImpl ?? fetch;
  let keys = new Map<string, KeyObject>();
  let fetchedAt = 0;
  let inflight: Promise<void> | null = null;

  async function refresh() {
    if (inflight) return inflight;
    inflight = (async () => {
      try {
        const res = await doFetch(opts.jwksUrl);
        if (!res.ok) throw new Error(`JWKS fetch failed with status ${res.status}`);
        const body = (await res.json()) as { keys?: Jwk[] };
        const next = new Map<string, KeyObject>();
        for (const jwk of body.keys ?? []) {
          if (jwk.kty !== 'RSA') continue;
          next.set(jwk.kid ?? '', createPublicKey({ key: jwk, format: 'jwk' }));
        }
        keys = next;
        fetchedAt = Date.now();
      } catch (err) {
        if (keys.size === 0) throw err;
        // Keep serving with the cached keys; try again on the next request.
        fetchedAt = Date.now() - cacheMs + 30_000;
      } finally {
        inflight = null;
      }
    })();
    return inflight;
  }

  async function keyFor(kid: string | undefined): Promise<KeyObject | undefined> {
    if (Date.now() - fetchedAt > cacheMs || keys.size === 0) await refresh();
    let key = kid !== undefined ? keys.get(kid) : keys.size === 1 ? [...keys.values()][0] : undefined;
    if (!key && kid !== undefined) {
      await refresh();
      key = keys.get(kid);
    }
    return key;
  }

  return async (token, verifyOpts) => {
    const parts = token.split('.');
    if (parts.length !== 3) throw new Error('Malformed token');
    const [h, p, s] = parts;
    const header = b64urlJson(h);
    const alg = ALGORITHMS[header.alg];
    if (!alg) throw new Error(`Unsupported token algorithm ${header.alg}`);
    const key = await keyFor(header.kid);
    if (!key) throw new Error('Token signing key not found');
    const valid = verifySignature(alg, Buffer.from(`${h}.${p}`), key, Buffer.from(s, 'base64url'));
    if (!valid) throw new Error('Token signature is invalid');

    const claims = b64urlJson(p);
    const now = Math.floor(Date.now() / 1000);
    if (typeof claims.exp === 'number' && claims.exp + tolerance < now) throw new Error('Token has expired');
    if (typeof claims.nbf === 'number' && claims.nbf - tolerance > now) throw new Error('Token is not valid yet');
    if (opts.issuer && claims.iss !== opts.issuer) throw new Error('Token issuer mismatch');
    if (verifyOpts?.audience) {
      const aud = Array.isArray(claims.aud) ? claims.aud : [claims.aud];
      if (!aud.includes(verifyOpts.audience)) throw new Error('Token audience mismatch');
    }
    if (claims.type === 'refresh') throw new Error('Refresh tokens cannot be used as access tokens');
    if (typeof claims.sub !== 'string' || !claims.sub) throw new Error('Token has no subject');
    return { sub: claims.sub, claims };
  };
}

/** AuthHub puts scopes in a `scopes` array; standard OAuth uses a `scope` string. Accept both. */
export function scopesFromClaims(claims: Record<string, unknown>): string[] {
  const out = new Set<string>();
  if (Array.isArray(claims.scopes)) for (const s of claims.scopes) if (typeof s === 'string') out.add(s);
  if (typeof claims.scope === 'string') for (const s of claims.scope.split(' ')) if (s) out.add(s);
  return [...out];
}

/** The OAuth client a token was issued to, if the token says. */
export function clientIdFromClaims(claims: Record<string, unknown>): string | null {
  if (typeof claims.client_id === 'string') return claims.client_id;
  if (typeof claims.azp === 'string') return claims.azp;
  return null;
}
