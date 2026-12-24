// End-to-end smoke test against running services (see scripts/e2e.sh).
// Walks the Phase 1 checklist over real HTTP, Postgres, Redis and BullMQ workers.
import assert from 'node:assert/strict';
import { randomUUID, createHash } from 'node:crypto';
import { createRequire } from 'node:module';
const sharp = createRequire(new URL('../services/workers/package.json', import.meta.url))('sharp');

const API = process.env.API ?? 'http://localhost:3001/api/v1';
const AUTHHUB = process.env.AUTHHUB ?? 'http://localhost:4010';
const step = (msg) => console.log(`✓ ${msg}`);
const jar = new Map();

async function call(method, path, { body, headers = {}, cookies = true, raw = false, redirect = 'follow' } = {}) {
  const h = { ...headers };
  if (cookies && jar.size) h.cookie = [...jar].map(([k, v]) => `${k}=${v}`).join('; ');
  if (body !== undefined && !(body instanceof Uint8Array)) h['content-type'] = 'application/json';
  if (body instanceof Uint8Array) h['content-type'] = 'application/octet-stream';
  if (method !== 'GET' && !('idempotency-key' in h)) h['idempotency-key'] = randomUUID();
  if (h['idempotency-key'] === '') delete h['idempotency-key'];
  const res = await fetch(path.startsWith('http') ? path : `${API}${path}`, { method, headers: h, body: body === undefined ? undefined : body instanceof Uint8Array ? body : JSON.stringify(body), redirect });
  for (const c of res.headers.getSetCookie?.() ?? []) {
    const [pair] = c.split(';');
    const [k, ...v] = pair.split('=');
    if (/Max-Age=0/.test(c)) jar.delete(k);
    else jar.set(k, v.join('='));
  }
  if (raw) return res;
  const text = await res.text();
  let json = null;
  try { json = JSON.parse(text); } catch {}
  return { status: res.status, json, text, headers: res.headers };
}

const slug = `e2e-${Date.now().toString(36)}`;
const clientId = `client-${slug}`;
const secret = `secret-${slug}`;
await fetch(`${AUTHHUB}/_test/client`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ client_id: clientId, client_secret: secret }) });

// 1. Workspace created -> AuthHub client checked, owner registered, admin membership.
let r = await call('POST', '/workspaces', { cookies: false, body: { name: 'E2E Agency', slug, email: 'owner@e2e.test', password: 'correct-horse', authhub_tenant_id: `tenant-${slug}`, authhub_client_id: clientId, authhub_client_secret: secret } });
assert.equal(r.status, 201, r.text);
step('workspace created through AuthHub (check 1)');

// 2. Sign-in: /auth/login -> AuthHub authorize -> web callback page -> POST /auth/callback sets cookies.
const login = await call('GET', `/auth/login?workspace=${slug}`, { raw: true, redirect: 'manual' });
assert.equal(login.status, 302);
const authorize = await fetch(login.headers.get('location'), { redirect: 'manual' });
const back = new URL(authorize.headers.get('location'));
r = await call('POST', '/auth/callback', { body: { code: back.searchParams.get('code'), state: back.searchParams.get('state') } });
assert.equal(r.status, 200, r.text);
assert.ok(jar.has('vk_access') && jar.has('vk_refresh'));
r = await call('GET', '/auth/me');
assert.equal(r.json.data.member.role, 'admin');
step('member signs in with PKCE and the workspace resolves (check 2)');

// 3. 5 MB image -> chunks -> BullMQ -> thumbnails.
const img = await sharp({ create: { width: 2400, height: 1600, channels: 3, noise: { type: 'gaussian', mean: 128, sigma: 40 } } }).png({ compressionLevel: 0 }).toBuffer();
const data = img.subarray(0, Math.max(5 * 1024 * 1024, Math.min(img.length, 6 * 1024 * 1024)));
const file = img.length >= 5 * 1024 * 1024 ? img : data;
const initKey = randomUUID();
const init = await call('POST', '/assets/upload/init', { headers: { 'idempotency-key': initKey }, body: { filename: 'hero.png', file_type: 'image/png', size_bytes: file.length, content_hash: `sha256:${createHash('sha256').update(file).digest('hex')}` } });
assert.equal(init.status, 201, init.text);
const { session_id, chunk_size_bytes, total_chunks } = init.json.data;
for (let i = 0; i < total_chunks; i++) {
  const part = new Uint8Array(file.subarray(i * chunk_size_bytes, (i + 1) * chunk_size_bytes));
  const md5 = createHash('md5').update(part).digest('hex');
  r = await call('PUT', `/assets/upload/${session_id}/chunk/${i}`, { body: part, headers: { 'x-chunk-checksum': `md5:${md5}` } });
  assert.equal(r.status, 200, r.text);
}
const complete = await call('POST', `/assets/upload/${session_id}/complete`);
assert.equal(complete.status, 201, complete.text);
const assetId = complete.json.data.asset_id;
let asset;
for (let i = 0; i < 60; i++) {
  asset = (await call('GET', `/assets/${assetId}`)).json.data;
  if (asset.status !== 'processing') break;
  await new Promise((res) => setTimeout(res, 500));
}
assert.equal(asset.status, 'ready', JSON.stringify(asset));
assert.ok(asset.blur_hash && asset.previews.sm && asset.previews.md && asset.previews.lg);
const sm = await fetch(asset.previews.sm);
assert.equal(sm.status, 200);
assert.ok((await sm.arrayBuffer()).byteLength < 10 * 1024);
step(`${(file.length / 1048576).toFixed(1)} MB image uploaded in ${total_chunks} chunks; workers made blur-hash and sm/md/lg previews (check 3)`);

// 6. Same Idempotency-Key -> cached response, no duplicate.
r = await call('POST', '/assets/upload/init', { headers: { 'idempotency-key': initKey }, body: { filename: 'hero.png', file_type: 'image/png', size_bytes: file.length, content_hash: `sha256:${createHash('sha256').update(file).digest('hex')}` } });
assert.equal(r.headers.get('idempotent-replayed'), 'true');
assert.equal(r.json.data.session_id, session_id);
step('same Idempotency-Key returns the cached response (check 6)');

// 9. No Idempotency-Key -> 400.
r = await call('POST', '/assets/upload/init', { headers: { 'idempotency-key': '' }, body: { filename: 'x', file_type: 'text/plain', size_bytes: 1 } });
assert.equal(r.status, 400);
step('upload init without Idempotency-Key gives 400 (check 9)');

// 4. Share -> public page -> approve.
r = await call('POST', '/share', { body: { asset_id: assetId, permission: 'download', expires_in: '24h', is_whatsapp: true, password: 'client-pass' } });
assert.equal(r.status, 201, r.text);
const token = r.json.data.token;
const pub = await call('GET', `/s/${token}`, { cookies: false, headers: { 'x-share-password': 'client-pass' } });
assert.equal(pub.status, 200, pub.text);
assert.ok(pub.json.data.assets[0].preview_url);
const dl = await fetch(pub.json.data.assets[0].download_url, { redirect: 'follow' });
assert.equal(dl.status, 200);
r = await call('POST', `/s/${token}/action`, { cookies: false, headers: { 'x-share-password': 'client-pass' }, body: { action: 'approved', name: 'Client' } });
assert.equal(r.status, 200, r.text);
asset = (await call('GET', `/assets/${assetId}`)).json.data;
assert.equal(asset.approval_status, 'approved');
r = await call('GET', '/notifications');
assert.ok(r.json.data.some((n) => n.type === 'approval'));
assert.ok(r.json.data.some((n) => n.type === 'upload_ready'));
step('admin shares, client opens /s/:token with a password, downloads and approves; team is notified (check 4)');

// 7. Invalid token -> 401.
const saved = jar.get('vk_access');
jar.set('vk_access', saved.slice(0, -4) + 'AAAA');
r = await call('GET', '/auth/me');
assert.equal(r.status, 401);
jar.set('vk_access', saved);
step('tampered token gives 401 (check 7)');

// Refresh keeps the session working (AuthHub drops scopes on refresh; roles still apply).
r = await call('POST', '/auth/refresh', { body: {} });
assert.equal(r.status, 200, r.text);
r = await call('GET', '/auth/me');
assert.equal(r.status, 200);
assert.ok(r.json.data.scopes.includes('files:delete'));
step('cookie refresh rotates tokens and keeps access');

r = await call('POST', '/auth/logout', { body: {} });
assert.equal(r.status, 200);
assert.equal((await call('GET', '/auth/me')).status, 401);
step('logout clears the session');
console.log('\nEnd-to-end smoke test passed.');
