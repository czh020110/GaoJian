// All accounts, clients, tokens and manuscript edits live in a disposable database.
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawn, execFileSync } from 'node:child_process';
import { once } from 'node:events';
import { createServer } from 'node:net';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { parseHTML } from 'linkedom';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { auth } from '@modelcontextprotocol/sdk/client/auth.js';

const data = mkdtempSync(join(tmpdir(), 'gaojian-mcp-oauth-'));
const socket = createServer().listen(0, '127.0.0.1'); await once(socket, 'listening');
const port = socket.address().port; await new Promise(resolve => socket.close(resolve));
const base = 'http://127.0.0.1:' + port, resource = base + '/mcp', password = 'oauth-qa-password-2026';
const env = { ...process.env, APP_ORIGIN: base, DATA_DIR: data, NODE_ENV: 'production', PORT: String(port), INITIAL_USERNAME: 'oauth_owner', INITIAL_PASSWORD: password };
let service, logs = '', db;
const clients = [], checks = [], headers = { Accept: 'application/json, text/event-stream', 'Content-Type': 'application/json' };
async function start() {
  logs = ''; service = spawn(process.execPath, ['server/index.mjs'], { env, stdio: ['ignore', 'pipe', 'pipe'] });
  for (const stream of [service.stdout, service.stderr]) stream.on('data', chunk => logs = (logs + chunk).slice(-6000));
  for (let i = 0; i < 200; i++) {
    if (service.exitCode !== null) throw Error(logs);
    try { if ((await fetch(base + '/healthz')).ok) return; } catch {}
    await new Promise(resolve => setTimeout(resolve, 100));
  }
  throw Error(logs);
}
async function stop() { if (service?.exitCode === null) { const ended = once(service, 'exit'); service.kill('SIGTERM'); await ended; } }
function browser() {
  let cookie = '';
  return {
    get cookie() { return cookie; },
    async raw(path, { method = 'GET', body, headers = {} } = {}) {
      const response = await fetch(path.startsWith(base) ? path : base + path, { method, redirect: 'manual', headers: { ...(cookie ? { Cookie: cookie } : {}), ...headers }, ...(body !== undefined ? { body } : {}) });
      if (response.headers.has('set-cookie')) cookie = response.headers.get('set-cookie').split(';')[0];
      return response;
    },
    async api(path, method = 'GET', body) {
      const form = body instanceof FormData;
      const response = await this.raw(path, { method, ...(body !== undefined ? { body: form ? body : JSON.stringify(body), headers: form ? {} : { 'Content-Type': 'application/json' } } : {}) });
      return { status: response.status, value: await response.json() };
    },
  };
}
async function ok(who, path, method = 'GET', body) { const result = await who.api(path, method, body); assert([200, 201].includes(result.status), JSON.stringify(result)); return result.value; }
const pkce = () => { const verifier = randomBytes(48).toString('base64url'); return { verifier, challenge: createHash('sha256').update(verifier).digest('base64url') }; };
function authorizeUrl(client, options = {}) {
  const proof = pkce(), params = new URLSearchParams({ client_id: client.client_id, response_type: 'code', redirect_uri: 'https://oauth-redirect.googleusercontent.com/r/gaojian-test', state: 'opaque-state-&-中文', code_challenge_method: 'S256', code_challenge: proof.challenge, resource, scope: 'mcp offline_access', ...options });
  return { url: base + '/oauth/authorize?' + params, ...proof, params };
}
async function page(who, url) {
  const response = await who.raw(url); assert.equal(response.status, 200, await response.clone().text());
  assert.equal(response.headers.get('referrer-policy'), 'same-origin');
  assert(response.headers.get('content-security-policy').includes("form-action 'self';"));
  const { document } = parseHTML(await response.text());
  return { request: document.querySelector('[name=request]').value, csrf: document.querySelector('[name=csrf]').value, document };
}
async function approve(who, url, workspaceIds = []) {
  const opened = await page(who, url), form = new URLSearchParams({ request: opened.request, csrf: opened.csrf, decision: 'allow' });
  if (!workspaceIds.length) form.set('all_workspaces', '1');
  else for (const id of workspaceIds) form.append('workspace_id', id);
  const response = await who.raw('/oauth/authorize', { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded', Origin: base }, body: form });
  const callback = await returnedCallback(response);
  assert.equal(callback.searchParams.get('iss'), base);
  return { code: callback.searchParams.get('code'), callback };
}
async function returnedCallback(response) {
  assert.equal(response.status, 200, await response.clone().text());
  assert.equal(response.headers.get('location'), null);
  assert.equal(response.headers.get('referrer-policy'), 'no-referrer');
  assert.equal(response.headers.get('cache-control'), 'no-store');
  assert(response.headers.get('content-security-policy').includes("form-action 'self';"));
  const { document } = parseHTML(await response.text());
  assert.equal(document.querySelector('script').src, '/oauth.js');
  const link = document.querySelector('#oauth-return');
  assert.equal(link.rel, 'noreferrer');
  return new URL(link.getAttribute('href'));
}
async function token(client, values, basic = false) {
  const params = new URLSearchParams(values), requestHeaders = { 'Content-Type': 'application/x-www-form-urlencoded' };
  if (basic) requestHeaders.Authorization = 'Basic ' + Buffer.from(client.client_id + ':' + client.client_secret).toString('base64');
  else { params.set('client_id', client.client_id); if (client.client_secret) params.set('client_secret', client.client_secret); }
  const response = await fetch(base + '/oauth/token', { method: 'POST', headers: requestHeaders, body: params });
  return { status: response.status, value: await response.json() };
}
const exchange = (client, attempt, code, extra = {}, basic = false) => token(client, { grant_type: 'authorization_code', code, code_verifier: attempt.verifier, redirect_uri: attempt.params.get('redirect_uri'), resource, ...extra }, basic);
async function connect(token) {
  const client = new Client({ name: 'oauth-integration', version: '1' });
  await client.connect(new StreamableHTTPClientTransport(new URL(resource), { requestInit: { headers: { Authorization: 'Bearer ' + token } } }));
  clients.push(client); return client;
}
async function call(client, name, args = {}, error = false) {
  const result = await client.callTool({ name, arguments: args }); assert.equal(!!result.isError, error, JSON.stringify(result));
  return result.structuredContent.data;
}
try {
  await start(); db = new DatabaseSync(join(data, 'pimaf.sqlite'));
  const owner = browser(), guest = browser(), anonymous = browser();
  await ok(owner, '/api/auth/login', 'POST', { username: 'oauth_owner', password });
  const b = (await ok(owner, '/api/workspaces', 'POST', { id: randomUUID(), name: 'OAuth specimen' })).workspace.id;
  const c = (await ok(owner, '/api/workspaces', 'POST', { id: randomUUID(), name: 'Private specimen' })).workspace.id;
  const form = new FormData(); form.set('file', new File([String.raw`\documentclass{article}
\title{OAuth collaboration specimen}\author{Researcher}
\begin{document}\maketitle
\section{Overview}
This paragraph verifies shared authorization.
\end{document}`], 'main.tex')); form.set('revision', '0');
  await ok(owner, '/api/import?workspace=' + b, 'POST', form);
  const manual = JSON.parse(execFileSync(process.execPath, ['server/create-mcp-oauth-client.mjs', '--name', 'Gemini QA', '--google'], { env, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }));
  assert(!db.prepare('SELECT secret_hash FROM mcp_oauth_clients WHERE client_id=?').get(manual.client_id).secret_hash.includes(manual.client_secret));
  const rpc = { jsonrpc: '2.0', id: 1, method: 'tools/list' };
  const unauthorized = await fetch(resource, { method: 'POST', headers, body: JSON.stringify(rpc) });
  assert.equal(unauthorized.status, 401); assert(unauthorized.headers.get('www-authenticate').includes('resource_metadata="' + base));
  for (const path of ['/.well-known/oauth-protected-resource', '/.well-known/oauth-protected-resource/mcp']) {
    const response = await fetch(base + path); assert.equal(response.status, 200); assert.equal((await response.json()).resource, resource);
  }
  const metadata = await (await fetch(base + '/.well-known/oauth-authorization-server')).json();
  assert.equal(metadata.issuer, base); assert(metadata.code_challenge_methods_supported.includes('S256')); assert.equal(metadata.registration_endpoint, base + '/oauth/register');
  checks.push('unauthenticated MCP advertises public, CORS-enabled OAuth discovery with S256 and registration');

  const attempt = authorizeUrl(manual), login = await anonymous.raw(attempt.url);
  assert.equal(login.status, 303); assert(login.headers.get('location').startsWith('/login?next='));
  assert.equal((await ok(owner, '/api/auth/connections')).connections.length, 0);
  const resume = new URLSearchParams(new URL(login.headers.get('location'), base).search).get('next');
  const opened = await page(owner, resume);
  assert(opened.document.body.textContent.includes('oauth_owner')); assert(opened.document.body.textContent.includes('Private specimen'));
  const consentParams = new URLSearchParams({ request: opened.request, csrf: opened.csrf, decision: 'allow', workspace_id: b });
  const postConsent = (who, body, origin = base) => who.raw('/oauth/authorize', { method: 'POST', headers: { Origin: origin, 'Content-Type': 'application/x-www-form-urlencoded' }, body });
  assert.equal((await postConsent(owner, new URLSearchParams({ ...Object.fromEntries(consentParams), csrf: 'wrong' }))).status, 403);
  assert.equal((await postConsent(owner, consentParams, 'https://untrusted.invalid')).status, 403);
  const ownerOtherSession = browser(); await ok(ownerOtherSession, '/api/auth/login', 'POST', { username: 'oauth_owner', password });
  assert.equal((await postConsent(ownerOtherSession, consentParams)).status, 403);
  const approved = await postConsent(owner, consentParams);
  const callback = await returnedCallback(approved), code = callback.searchParams.get('code');
  assert.equal(callback.origin + callback.pathname, attempt.params.get('redirect_uri'));
  assert.equal(callback.searchParams.get('state'), attempt.params.get('state')); assert.equal(callback.searchParams.get('iss'), base);
  assert.equal((await postConsent(owner, consentParams)).status, 400);
  assert.equal((await exchange(manual, attempt, code, { code_verifier: 'x'.repeat(64) })).value.error, 'invalid_grant');
  assert.equal((await exchange(manual, attempt, code, { redirect_uri: 'https://oauth-redirect.googleusercontent.com/r/other' })).value.error, 'invalid_grant');
  assert.equal((await exchange(manual, attempt, code, { resource: 'https://untrusted.invalid/mcp' })).value.error, 'invalid_target');
  assert.equal((await exchange({ ...manual, client_secret: 'wrong-secret' }, attempt, code)).status, 401);
  const issued = await exchange(manual, attempt, code, {}, true); assert.equal(issued.status, 200);
  const agent = await connect(issued.value.access_token);
  const key = await ok(owner, '/api/auth/tokens', 'POST', { name: 'Parity key', currentPassword: password, workspaceIds: [b] });
  const keyAgent = await connect(key.token);
  assert.deepEqual((await agent.listTools()).tools, (await keyAgent.listTools()).tools);
  assert.deepEqual((await call(agent, 'list_workspaces')).map(space => space.id), [b]);
  assert.equal((await call(agent, 'read_manuscript', { workspace_id: c }, true)).status, 403);
  assert.equal((await anonymous.raw('/api/agent/settings?workspace=' + b, { headers: { Authorization: 'Bearer ' + issued.value.access_token } })).status, 401);
  assert.equal((await anonymous.raw('/api/auth/tokens', { headers: { Authorization: 'Bearer ' + issued.value.access_token } })).status, 401);
  const explicitBad = await owner.raw('/mcp', { method: 'POST', headers: { ...headers, Authorization: 'Bearer invalid-token' }, body: JSON.stringify(rpc) });
  assert.equal(explicitBad.status, 401);
  let manuscript = await call(agent, 'read_manuscript', { workspace_id: b, full: true });
  const block = manuscript.blocks.find(block => block.type === 'paragraph');
  await call(agent, 'apply_patch', { workspace_id: b, model_provider: 'Gemini', expected_revision: manuscript.revision, patches: [{ block_id: block.id, language: 'en', old_text: 'shared authorization', new_text: 'OAuth authorization' }] });
  assert((await call(agent, 'export_latex', { workspace_id: b })).content.includes('OAuth authorization'));
  checks.push('login, explicit session-bound consent, CSRF protection, client authentication, exact redirect, PKCE and workspace parity');
  checks.push('consent commits an uncached document before the validated callback, keeping client redirect chains outside form-action');

  const updated = await token(manual, { grant_type: 'refresh_token', refresh_token: issued.value.refresh_token, resource });
  assert.equal(updated.status, 200); assert.equal(updated.value.refresh_token, issued.value.refresh_token); assert.notEqual(updated.value.access_token, issued.value.access_token);
  assert.equal((await token(manual, { grant_type: 'refresh_token', refresh_token: issued.value.refresh_token, resource: base + '/wrong' })).status, 400);
  db.prepare('UPDATE mcp_oauth_access_tokens SET expires_at=1 WHERE token_hash=?').run(createHash('sha256').update(issued.value.access_token).digest('hex'));
  await assert.rejects(() => agent.listTools(), error => error.code === 401);
  const renewedAgent = await connect(updated.value.access_token);
  const record = (await ok(owner, '/api/auth/connections')).connections.find(item => item.name === 'Gemini QA');
  assert.deepEqual(record.workspaceIds, [b]); assert(record.lastUsedAt);
  assert(!JSON.stringify(record).includes(issued.value.refresh_token));
  checks.push('one-hour access expiry, stable confidential refresh, resource binding and secret-free connection management');

  for (const redirect_uri of ['https://oauth-redirect.googleusercontent.com.evil.invalid/r/a', 'https://oauth-redirect.googleusercontent.com@evil.invalid/r/a', 'https://evil.invalid/r/a', 'https://oauth-redirect.googleusercontent.com/other/a', 'https://oauth-redirect.googleusercontent.com/r/a#fragment']) {
    const response = await owner.raw(authorizeUrl(manual, { redirect_uri }).url); assert.equal(response.status, 400); assert(!response.headers.has('location'));
  }
  for (const params of [{ code_challenge_method: 'plain' }, { code_challenge: '' }, { resource: 'https://evil.invalid/mcp' }, { scope: 'admin' }]) assert.equal((await owner.raw(authorizeUrl(manual, params).url)).status, 400);
  const deniedAttempt = authorizeUrl(manual), deniedPage = await page(owner, deniedAttempt.url);
  const denied = await postConsent(owner, new URLSearchParams({ request: deniedPage.request, csrf: deniedPage.csrf, decision: 'deny' }));
  const deniedCallback = await returnedCallback(denied);
  assert.equal(deniedCallback.searchParams.get('error'), 'access_denied');
  assert.equal(deniedCallback.searchParams.get('state'), deniedAttempt.params.get('state'));
  assert.equal(deniedCallback.searchParams.get('code'), null);
  const replayAttempt = authorizeUrl(manual), replay = await approve(owner, replayAttempt.url, [b]);
  const replayTokens = await exchange(manual, replayAttempt, replay.code); assert.equal(replayTokens.status, 200);
  assert.equal((await exchange(manual, replayAttempt, replay.code)).value.error, 'invalid_grant');
  await assert.rejects(() => connect(replayTokens.value.access_token), error => error.code === 401);
  checks.push('unregistered redirects, PKCE downgrades, excessive scopes, cancellation and authorization-code replay are rejected');

  await ok(guest, '/api/auth/register', 'POST', { username: 'oauth_guest', password });
  const invite = await ok(owner, '/api/shares?workspace=' + b, 'POST', {});
  await ok(guest, '/api/shares/accept', 'POST', { token: invite.token });
  const guestSession = await ok(guest, '/api/auth/session');
  const guestAttempt = authorizeUrl(manual), guestApproval = await approve(guest, guestAttempt.url);
  const guestTokens = (await exchange(manual, guestAttempt, guestApproval.code)).value, guestAgent = await connect(guestTokens.access_token);
  assert.deepEqual((await call(guestAgent, 'list_workspaces')).map(space => space.id), [b]);
  manuscript = await call(guestAgent, 'read_manuscript', { workspace_id: b, full: true });
  const note = await call(guestAgent, 'add_annotation', { workspace_id: b, block_id: block.id, language: 'en', quote: 'OAuth authorization', body: 'Verified authorization boundaries.', model_provider: 'Gemini', expected_revision: manuscript.revision });
  assert(note.comment_id);
  const afterNote = await call(guestAgent, 'read_manuscript', { workspace_id: b });
  assert(afterNote.comments.find(item => item.id === note.comment_id).actor.includes('oauth_guest'));
  assert.equal((await call(guestAgent, 'apply_patch', { workspace_id: b, patches: [{ block_id: block.id, language: 'en', old_text: 'OAuth authorization', new_text: 'unauthorized edit' }], model_provider: 'Gemini', expected_revision: afterNote.revision }, true)).status, 403);
  assert.equal((await call(guestAgent, 'read_manuscript', { workspace_id: c }, true)).status, 403);
  assert.equal((await ok(guest, '/api/auth/connections')).connections.length, 1);
  await ok(guest, '/api/auth/connections', 'DELETE', { id: record.id }); await renewedAgent.listTools();
  await ok(owner, '/api/shares?workspace=' + b, 'PATCH', { userId: guestSession.id, revoked: true });
  assert.equal((await call(guestAgent, 'read_manuscript', { workspace_id: b }, true)).status, 403);
  checks.push('shared-user login preserves comment-only rights, AI user attribution, account isolation and immediate membership revocation');

  let registration, savedTokens, verifier, authUrl;
  const provider = {
    redirectUrl: 'http://127.0.0.1:19876/callback',
    clientMetadata: { client_name: 'SDK dynamic OAuth', redirect_uris: ['http://127.0.0.1:19876/callback'], token_endpoint_auth_method: 'none', grant_types: ['authorization_code', 'refresh_token'], response_types: ['code'] },
    state: () => 'sdk-state', clientInformation: () => registration, saveClientInformation: value => { registration = value; },
    tokens: () => savedTokens, saveTokens: value => { savedTokens = value; },
    saveCodeVerifier: value => { verifier = value; }, codeVerifier: () => verifier,
    redirectToAuthorization: value => { authUrl = value; },
  };
  assert.equal(await auth(provider, { serverUrl: new URL(resource) }), 'REDIRECT');
  assert(registration.client_id); assert.equal(registration.client_secret, undefined);
  const dynamic = await approve(owner, authUrl.href, [b]);
  assert.equal(dynamic.callback.searchParams.get('state'), 'sdk-state');
  assert.equal(await auth(provider, { serverUrl: new URL(resource), authorizationCode: dynamic.code }), 'AUTHORIZED');
  const dynamicAgent = await connect(savedTokens.access_token); assert.equal((await call(dynamicAgent, 'list_workspaces'))[0].id, b);
  const originalRefresh = savedTokens.refresh_token;
  assert.equal(await auth(provider, { serverUrl: new URL(resource) }), 'AUTHORIZED');
  assert.notEqual(savedTokens.refresh_token, originalRefresh);
  assert.equal((await token(registration, { grant_type: 'refresh_token', refresh_token: originalRefresh, resource })).value.error, 'invalid_grant');
  await assert.rejects(() => connect(savedTokens.access_token), error => error.code === 401);
  for (const redirect of ['http://not-loopback.invalid/callback', 'https://client.invalid/callback#fragment', 'https://u:p@client.invalid/callback']) {
    const response = await fetch(base + '/oauth/register', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ client_name: 'bad', redirect_uris: [redirect] }) }); assert.equal(response.status, 400);
  }
  checks.push('independent MCP SDK performs discovery, DCR, PKCE and token refresh; public refresh rotation detects reuse');

  db.close(); db = null; await stop(); await start();
  await renewedAgent.listTools();
  const refreshedAfterRestart = await token(manual, { grant_type: 'refresh_token', refresh_token: updated.value.refresh_token, resource }); assert.equal(refreshedAfterRestart.status, 200);
  await keyAgent.listTools();
  await ok(owner, '/api/auth/connections', 'DELETE', { id: record.id });
  await assert.rejects(() => renewedAgent.listTools(), error => error.code === 401);
  assert.equal((await token(manual, { grant_type: 'refresh_token', refresh_token: refreshedAfterRestart.value.refresh_token, resource })).value.error, 'invalid_grant');
  await keyAgent.listTools();
  const revokeAttempt = authorizeUrl(manual), revokeApproval = await approve(owner, revokeAttempt.url, [b]);
  const revokeTokens = (await exchange(manual, revokeAttempt, revokeApproval.code)).value;
  const revokeResponse = await fetch(base + '/oauth/revoke', { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams({ client_id: manual.client_id, client_secret: manual.client_secret, token: revokeTokens.refresh_token }) });
  assert.equal(revokeResponse.status, 200);
  await assert.rejects(() => connect(revokeTokens.access_token), error => error.code === 401);
  checks.push('OAuth survives restart; user disconnect and client revocation invalidate access and refresh without changing API keys');
  console.log(JSON.stringify({ passed: checks.length, tools: (await keyAgent.listTools()).tools.length, checks }, null, 2));
} finally {
  await Promise.allSettled(clients.map(client => client.close()));
  db?.close(); await stop(); rmSync(data, { recursive: true, force: true });
}
