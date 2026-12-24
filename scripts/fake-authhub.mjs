// A tiny stand-in for AuthHub for local end-to-end runs: JWKS, /oauth/token
// (authorization_code with PKCE + state, refresh_token, client_credentials) and /auth/register.
// Not for production. Usage: node scripts/fake-authhub.mjs [port]
import http from 'node:http';
import { createHash, createSign, generateKeyPairSync, randomUUID } from 'node:crypto';

const port = Number(process.argv[2] ?? 4010);
const { privateKey, publicKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
const jwk = { ...publicKey.export({ format: 'jwk' }), kid: 'fake-1', alg: 'RS256', use: 'sig' };
const users = new Map(); // `${clientId}:${email}` -> { id, email, password }
const codes = new Map(); // code -> { userId, email, clientId, redirectUri, state, challenge, nonce, scope }
const clients = new Map(); // clientId -> secret (registered on first use via ?register)

function sign(claims, ttl = 900) {
  const now = Math.floor(Date.now() / 1000);
  const h = Buffer.from(JSON.stringify({ alg: 'RS256', kid: 'fake-1' })).toString('base64url');
  const b = Buffer.from(JSON.stringify({ iss: `http://localhost:${port}`, iat: now, exp: now + ttl, jti: randomUUID(), ...claims })).toString('base64url');
  return `${h}.${b}.${createSign('RSA-SHA256').update(`${h}.${b}`).sign(privateKey).toString('base64url')}`;
}
const body = (req) => new Promise((r) => { let d = ''; req.on('data', (c) => (d += c)); req.on('end', () => r(d)); });
const send = (res, status, obj, headers = {}) => { res.writeHead(status, { 'Content-Type': 'application/json', ...headers }); res.end(JSON.stringify(obj)); };

http.createServer(async (req, res) => {
  const url = new URL(req.url, `http://localhost:${port}`);
  const raw = await body(req);
  const params = req.headers['content-type']?.includes('json') ? JSON.parse(raw || '{}') : Object.fromEntries(new URLSearchParams(raw));
  if (url.pathname === '/api/v1/oidc/.well-known/jwks.json') return send(res, 200, { keys: [jwk] });
  if (url.pathname === '/_test/client') { clients.set(params.client_id, params.client_secret); return send(res, 200, { ok: true }); }
  if (url.pathname === '/api/v1/auth/register') {
    const key = `${params.client_id}:${params.email}`;
    if (users.has(key)) return send(res, 409, { error: 'User already exists' });
    const user = { id: randomUUID(), email: params.email, password: params.password };
    users.set(key, user);
    return send(res, 201, { message: 'User registered successfully', userId: user.id });
  }
  if (url.pathname === '/api/v1/oauth/authorize') {
    // Auto-approves as `login_hint` (or the only user of the client) and redirects back with a code.
    const clientId = url.searchParams.get('client_id');
    const email = url.searchParams.get('login_hint') ?? [...users.entries()].find(([k]) => k.startsWith(`${clientId}:`))?.[1].email;
    const user = users.get(`${clientId}:${email}`);
    if (!user) return send(res, 400, { error: 'no such user' });
    const code = randomUUID();
    codes.set(code, { userId: user.id, email, clientId, redirectUri: url.searchParams.get('redirect_uri'), state: url.searchParams.get('state'), challenge: url.searchParams.get('code_challenge'), nonce: url.searchParams.get('nonce'), scope: url.searchParams.get('scope') });
    const back = new URL(url.searchParams.get('redirect_uri'));
    back.searchParams.set('code', code);
    back.searchParams.set('state', url.searchParams.get('state'));
    res.writeHead(302, { Location: back.toString() });
    return res.end();
  }
  if (url.pathname === '/api/v1/auth/revoke') return send(res, 200, { ok: true });
  if (url.pathname === '/api/v1/oauth/token') {
    if (clients.has(params.client_id) && clients.get(params.client_id) !== params.client_secret) return send(res, 400, { error: 'invalid_client' });
    if (params.grant_type === 'client_credentials') return clients.get(params.client_id) === params.client_secret ? send(res, 200, { access_token: sign({ sub: params.client_id, scopes: [] }), token_type: 'Bearer', expires_in: 900 }) : send(res, 400, { error: 'invalid_client' });
    if (params.grant_type === 'authorization_code') {
      const c = codes.get(params.code);
      if (!c || c.clientId !== params.client_id) return send(res, 400, { error: 'invalid_grant' });
      if (c.state && params.state !== c.state) return send(res, 400, { error: 'invalid_grant', error_description: 'State mismatch' });
      if (createHash('sha256').update(params.code_verifier ?? '').digest('base64url') !== c.challenge) return send(res, 400, { error: 'invalid_grant', error_description: 'PKCE failed' });
      codes.delete(params.code);
      const scopes = (c.scope ?? '').split(' ').filter(Boolean);
      return send(res, 200, {
        access_token: sign({ sub: c.userId, sid: randomUUID(), roles: ['USER'], scopes }),
        refresh_token: sign({ sub: c.userId, sid: randomUUID(), type: 'refresh' }, 7 * 86400),
        id_token: sign({ sub: c.userId, aud: c.clientId, email: c.email, email_verified: true, nonce: c.nonce ?? undefined }, 3600),
        token_type: 'Bearer',
        expires_in: 900
      });
    }
    if (params.grant_type === 'refresh_token') {
      const claims = JSON.parse(Buffer.from(params.refresh_token.split('.')[1], 'base64url').toString());
      return send(res, 200, { access_token: sign({ sub: claims.sub, sid: randomUUID(), roles: ['USER'] }), refresh_token: sign({ sub: claims.sub, type: 'refresh' }, 7 * 86400), token_type: 'Bearer', expires_in: 900 });
    }
  }
  send(res, 404, { error: 'not found' });
}).listen(port, () => console.log(`fake AuthHub on http://localhost:${port}`));
