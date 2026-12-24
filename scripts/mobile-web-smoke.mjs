// Smoke test for the mobile app's web build (apps/mobile/dist-web) against running services.
// Serves the build with an /api proxy, signs in through AuthHub the way the app does, and
// checks in a DOM (jsdom) that the app shows the workspace, its files, the file screen and the
// upload screen. Run by scripts/e2e.sh after e2e-smoke.mjs.
import assert from 'node:assert/strict';
import http from 'node:http';
import { readFile, stat } from 'node:fs/promises';
import { extname, join, normalize } from 'node:path';
import { randomUUID, createHash, webcrypto } from 'node:crypto';
import { JSDOM, VirtualConsole } from 'jsdom';

const API = process.env.API ?? 'http://localhost:3001';
const AUTHHUB = process.env.AUTHHUB ?? 'http://localhost:4010';
const PORT = Number(process.env.MOBILE_WEB_PORT ?? 8099);
const ORIGIN = `http://localhost:${PORT}`;
const DIST = new URL('../apps/mobile/dist-web/', import.meta.url).pathname;
const step = (msg) => console.log(`✓ ${msg}`);
const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.json': 'application/json', '.ttf': 'font/ttf', '.png': 'image/png', '.ico': 'image/x-icon' };

// 1. Static server for dist-web with SPA fallback, proxying /api to the API like a production reverse proxy.
const server = http.createServer(async (req, res) => {
  if (req.url.startsWith('/api/')) {
    const body = await new Promise((r) => { const parts = []; req.on('data', (d) => parts.push(d)); req.on('end', () => r(Buffer.concat(parts))); });
    const headers = { ...req.headers };
    delete headers.host;
    const up = await fetch(`${API}${req.url}`, { method: req.method, headers, body: ['GET', 'HEAD'].includes(req.method) ? undefined : body, redirect: 'manual' });
    res.writeHead(up.status, Object.fromEntries([...up.headers].filter(([k]) => !['content-encoding', 'content-length', 'transfer-encoding'].includes(k))));
    res.end(Buffer.from(await up.arrayBuffer()));
    return;
  }
  const path = normalize(decodeURIComponent(new URL(req.url, ORIGIN).pathname)).replace(/^(\.\.[/\\])+/, '');
  let file = join(DIST, path);
  if (!(await stat(file).catch(() => null))?.isFile()) file = join(DIST, 'index.html');
  res.writeHead(200, { 'content-type': TYPES[extname(file)] ?? 'application/octet-stream' });
  res.end(await readFile(file));
});
await new Promise((r) => server.listen(PORT, r));

async function api(method, path, { token, workspace, body, cookie } = {}) {
  const headers = { accept: 'application/json' };
  if (token) headers.authorization = `Bearer ${token}`;
  if (workspace) headers['x-workspace-id'] = workspace;
  if (cookie) headers.cookie = cookie;
  if (method !== 'GET') headers['idempotency-key'] = randomUUID();
  if (body instanceof Uint8Array) headers['content-type'] = 'application/octet-stream';
  else if (body !== undefined) headers['content-type'] = 'application/json';
  const res = await fetch(`${API}/api/v1${path}`, { method, headers, body: body instanceof Uint8Array ? body : body === undefined ? undefined : JSON.stringify(body) });
  const json = await res.json().catch(() => null);
  return { status: res.status, json };
}

/** Starts a mobile sign-in for the web build and returns the code AuthHub sends back. */
async function authorize(slug) {
  const start = await api('GET', `/auth/login?workspace=${slug}&platform=mobile&format=json&redirect_uri=${encodeURIComponent(`${ORIGIN}/auth/callback`)}`);
  assert.equal(start.status, 200, JSON.stringify(start.json));
  const back = await fetch(start.json.data.authorize_url, { redirect: 'manual' });
  const url = new URL(back.headers.get('location'));
  assert.equal(url.origin + url.pathname, `${ORIGIN}/auth/callback`);
  return { code: url.searchParams.get('code'), state: url.searchParams.get('state') };
}

try {
  // 2. A workspace with one file, uploaded with a mobile token.
  const slug = `mweb-${Date.now().toString(36)}`;
  const clientId = `client-${slug}`;
  const secret = `secret-${slug}`;
  await fetch(`${AUTHHUB}/_test/client`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ client_id: clientId, client_secret: secret }) });
  let r = await api('POST', '/workspaces', { body: { name: 'Mobile Web Studio', slug, email: 'owner@mweb.test', password: 'correct-horse', authhub_tenant_id: `tenant-${slug}`, authhub_client_id: clientId, authhub_client_secret: secret } });
  assert.equal(r.status, 201, JSON.stringify(r.json));
  const first = await authorize(slug);
  r = await api('POST', '/auth/callback', { body: first });
  assert.equal(r.status, 200, JSON.stringify(r.json));
  assert.ok(r.json.data.access_token, 'mobile callback returns tokens in the body');
  const token = r.json.data.access_token;
  const wsId = r.json.data.workspace.id;
  const bytes = new TextEncoder().encode('Brand guidelines, version one.\n'.repeat(200));
  r = await api('POST', '/assets/upload/init', { token, workspace: wsId, body: { filename: 'brand-guide.txt', file_type: 'text/plain', size_bytes: bytes.length, content_hash: `sha256:${createHash('sha256').update(bytes).digest('hex')}` } });
  assert.equal(r.status, 201, JSON.stringify(r.json));
  const session = r.json.data.session_id;
  const put = await fetch(`${API}/api/v1/assets/upload/${session}/chunk/0`, { method: 'PUT', headers: { authorization: `Bearer ${token}`, 'x-workspace-id': wsId, 'content-type': 'application/octet-stream', 'x-chunk-checksum': createHash('md5').update(bytes).digest('hex') }, body: bytes });
  assert.equal(put.status, 200, await put.text());
  r = await api('POST', `/assets/upload/${session}/complete`, { token, workspace: wsId });
  assert.ok([200, 201].includes(r.status), JSON.stringify(r.json));
  step('mobile sign-in returns tokens; a file uploads with them');

  // 3. Open the web build in a DOM.
  const errors = [];
  const virtualConsole = new VirtualConsole();
  virtualConsole.on('jsdomError', (e) => errors.push(String(e?.message ?? e)));
  virtualConsole.on('error', (...a) => errors.push(a.map(String).join(' ')));
  const open = (url, init) =>
    JSDOM.fromURL(url, {
      runScripts: 'dangerously',
      resources: 'usable',
      pretendToBeVisual: true,
      virtualConsole,
      beforeParse(window) {
        window.fetch = (input, opts) => fetch(new URL(typeof input === 'string' ? input : input.url, url), opts);
        Object.defineProperty(window, 'crypto', { value: webcrypto });
        window.matchMedia = window.matchMedia ?? ((q) => ({ matches: q.includes('dark'), media: q, addListener() {}, removeListener() {}, addEventListener() {}, removeEventListener() {} }));
        window.ResizeObserver = window.ResizeObserver ?? class { observe() {} unobserve() {} disconnect() {} };
        window.TextEncoder = TextEncoder;
        window.TextDecoder = TextDecoder;
        init?.(window);
      }
    });
  const waitFor = async (dom, test, what, ms = 20000) => {
    const end = Date.now() + ms;
    while (Date.now() < end) {
      const text = dom.window.document.body?.textContent ?? '';
      if (test(text, dom.window.document)) return text;
      await new Promise((r) => setTimeout(r, 100));
    }
    throw new Error(`Timed out waiting for ${what}. Page text: ${(dom.window.document.body?.textContent ?? '').slice(0, 400)}\nErrors: ${errors.join('\n')}`);
  };

  let dom = await open(`${ORIGIN}/`);
  await waitFor(dom, (t, d) => t.includes('Sign in') && d.querySelector('input'), 'the sign-in screen');
  step('web build loads and shows the sign-in screen');
  dom.window.close();

  // 4. Come back from AuthHub to /auth/callback, as the browser would after signing in.
  const second = await authorize(slug);
  dom = await open(`${ORIGIN}/auth/callback?code=${second.code}&state=${second.state}`, (w) => w.sessionStorage.setItem('vaultkit.pendingLogin', second.state));
  await waitFor(dom, (t) => t.includes('Mobile Web Studio') && t.includes('brand-guide.txt'), 'the home screen with the uploaded file');
  assert.equal(dom.window.location.pathname, '/', 'callback URL is cleaned up');
  assert.ok(dom.window.sessionStorage.getItem('vaultkit.session'), 'session kept in sessionStorage');
  step('web build completes the AuthHub callback and shows the workspace with its file');

  const click = (label) => {
    const controls = [...dom.window.document.querySelectorAll('[role="button"], [role="tab"], [role="link"], a, button')];
    const el = controls.find((e) => e.getAttribute('aria-label')?.includes(label)) ?? controls.find((e) => e.textContent.trim().endsWith(label));
    assert.ok(el, `no control labelled ${label}`);
    el.dispatchEvent(new dom.window.MouseEvent('click', { bubbles: true }));
  };
  click('Files');
  await waitFor(dom, (t) => t.includes('All files') && t.includes('brand-guide.txt'), 'the Files tab');
  step('Files tab lists the file');
  click('brand-guide.txt');
  await waitFor(dom, (t) => t.includes('Share link') && t.includes('Uploaded by'), 'the file screen');
  step('file screen opens with details and share link button');
  dom.window.history.pushState(null, '', '/upload');
  dom.window.dispatchEvent(new dom.window.PopStateEvent('popstate'));
  await waitFor(dom, (t) => t.includes('Choose files') && t.includes('Nothing waiting'), 'the upload screen');
  step('upload screen shows the file picker and an empty queue');
  dom.window.close();
  const serious = errors.filter((e) => !/fontfaceobserver|timeout exceeded|Could not load|Not implemented: (navigation|HTMLCanvas)/i.test(e));
  assert.deepEqual(serious, [], `browser errors:\n${serious.join('\n')}`);
  console.log('\nMobile web build smoke test passed.');
} finally {
  server.close();
}
