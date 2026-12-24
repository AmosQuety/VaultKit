import crypto from 'crypto';
import { AppError } from '../../lib/errors';

export interface AuthHubTokenResponse {
  access_token: string;
  refresh_token?: string;
  id_token?: string;
  token_type: string;
  expires_in: number;
  scope?: string;
}

export interface PkcePair {
  codeVerifier: string;
  codeChallenge: string;
}

export function createPkcePair(): PkcePair {
  const codeVerifier = crypto.randomBytes(32).toString('base64url');
  const codeChallenge = crypto.createHash('sha256').update(codeVerifier).digest('base64url');
  return { codeVerifier, codeChallenge };
}

/** Everything VaultKit asks of AuthHub, behind an interface so tests can fake it. */
export interface AuthHubClient {
  authorizeUrl(input: { clientId: string; redirectUri: string; scope: string; state: string; codeChallenge: string; nonce?: string }): string;
  exchangeCode(input: { code: string; state: string; clientId: string; clientSecret?: string | null; redirectUri: string; codeVerifier: string }): Promise<AuthHubTokenResponse>;
  refresh(input: { refreshToken: string; clientId: string; clientSecret?: string | null }): Promise<AuthHubTokenResponse>;
  revoke(token: string): Promise<void>;
  /** Proves a client id + secret pair is real by running a client_credentials grant. */
  verifyClientCredentials(input: { clientId: string; clientSecret: string }): Promise<boolean>;
  registerUser(input: { clientId: string; email: string; password: string; name?: string }): Promise<{ userId: string }>;
}

async function readError(res: Response): Promise<string> {
  const text = await res.text().catch(() => '');
  try {
    const parsed = JSON.parse(text);
    return parsed.error_description ?? parsed.error ?? parsed.message ?? text;
  } catch {
    return text;
  }
}

export function createAuthHubClient(baseUrl: string, fetchImpl: typeof fetch = fetch): AuthHubClient {
  const url = (path: string) => new URL(path, baseUrl).toString();

  async function tokenRequest(params: Record<string, string>): Promise<AuthHubTokenResponse> {
    let res: Response;
    try {
      res = await fetchImpl(url('/api/v1/oauth/token'), {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded', Accept: 'application/json' },
        body: new URLSearchParams(params)
      });
    } catch (err) {
      throw new AppError(502, 'AUTHHUB_ERROR', `AuthHub is unreachable: ${(err as Error).message}`);
    }
    if (!res.ok) {
      const reason = await readError(res);
      throw new AppError(res.status >= 500 ? 502 : 401, res.status >= 500 ? 'AUTHHUB_ERROR' : 'INVALID_TOKEN', `AuthHub rejected the request: ${reason}`);
    }
    return (await res.json()) as AuthHubTokenResponse;
  }

  return {
    authorizeUrl({ clientId, redirectUri, scope, state, codeChallenge, nonce }) {
      const u = new URL(url('/api/v1/oauth/authorize'));
      u.searchParams.set('response_type', 'code');
      u.searchParams.set('client_id', clientId);
      u.searchParams.set('redirect_uri', redirectUri);
      u.searchParams.set('scope', scope);
      u.searchParams.set('state', state);
      u.searchParams.set('code_challenge', codeChallenge);
      u.searchParams.set('code_challenge_method', 'S256');
      if (nonce) u.searchParams.set('nonce', nonce);
      return u.toString();
    },

    exchangeCode({ code, state, clientId, clientSecret, redirectUri, codeVerifier }) {
      // AuthHub binds `state` to the code and rejects the exchange unless it is echoed back.
      const params: Record<string, string> = {
        grant_type: 'authorization_code',
        code,
        state,
        client_id: clientId,
        redirect_uri: redirectUri,
        code_verifier: codeVerifier
      };
      if (clientSecret) params.client_secret = clientSecret;
      return tokenRequest(params);
    },

    refresh({ refreshToken, clientId, clientSecret }) {
      const params: Record<string, string> = { grant_type: 'refresh_token', refresh_token: refreshToken, client_id: clientId };
      if (clientSecret) params.client_secret = clientSecret;
      return tokenRequest(params);
    },

    async revoke(token) {
      try {
        await fetchImpl(url('/api/v1/auth/revoke'), {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ token })
        });
      } catch {
        // Best effort: the local session is cleared whether or not AuthHub answers.
      }
    },

    async verifyClientCredentials({ clientId, clientSecret }) {
      try {
        await tokenRequest({ grant_type: 'client_credentials', client_id: clientId, client_secret: clientSecret });
        return true;
      } catch (err) {
        if (err instanceof AppError && err.code === 'AUTHHUB_ERROR') throw err;
        return false;
      }
    },

    async registerUser({ clientId, email, password, name }) {
      let res: Response;
      try {
        res = await fetchImpl(url('/api/v1/auth/register'), {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ email, password, client_id: clientId, ...(name ? { name } : {}) })
        });
      } catch (err) {
        throw new AppError(502, 'AUTHHUB_ERROR', `AuthHub is unreachable: ${(err as Error).message}`);
      }
      if (res.status === 409) {
        throw new AppError(409, 'CONFLICT', 'That email already has an account in this AuthHub tenant. Sign in instead.');
      }
      if (!res.ok) throw new AppError(502, 'AUTHHUB_ERROR', `AuthHub registration failed: ${await readError(res)}`);
      const body = (await res.json()) as { userId?: string; id?: string; user?: { id?: string } };
      const userId = body.userId ?? body.id ?? body.user?.id;
      if (!userId) throw new AppError(502, 'AUTHHUB_ERROR', 'AuthHub registration response had no user id');
      return { userId: String(userId) };
    }
  };
}
