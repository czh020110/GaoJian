import { getDatabase } from './database.mjs';
import { sessionFromRequest } from './auth.mjs';
import { requireWorkspace, workspaceAccess } from './collaboration.mjs';
import { oauthOrigin, mcpResource, oauthError, oauthClient, createOAuthClient, redirectAllowed, authenticateOAuthClient, requestedScope, validateResource, exchangeOAuthCode, refreshOAuthToken, revokeOAuthToken, oauthHash, oauthRandom, oauthGrantId } from './mcp-oauth-store.mjs';

const counters = new Map();
const routes = new Set(['/.well-known/oauth-protected-resource', '/.well-known/oauth-protected-resource/mcp', '/.well-known/oauth-authorization-server', '/mcp/.well-known/oauth-authorization-server', '/oauth/authorize', '/oauth/token', '/oauth/register', '/oauth/revoke']);
function json(res, status, value) {
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', Pragma: 'no-cache' });
  res.end(JSON.stringify(value));
}
function redirect(res, location) { res.writeHead(303, { Location: location, 'Cache-Control': 'no-store' }); res.end(); }
function limit(req, kind, max, window = 60000) {
  const now = Date.now(), key = kind + ':' + (req.clientAddress || req.socket.remoteAddress);
  if (counters.size > 5000) for (const [key, value] of counters) if (value.until <= now) counters.delete(key);
  let entry = counters.get(key);
  if (!entry || entry.until <= now) { entry = { until: now + window, count: 0 }; counters.set(key, entry); }
  if (++entry.count > max) throw oauthError('temporarily_unavailable', 'Too many authorization requests. Try again later.', 429);
}
async function readBody(req, type) {
  const media = String(req.headers['content-type'] || '').split(';')[0].toLowerCase();
  if (media !== type) throw oauthError('invalid_request', 'Content-Type must be ' + type + '.');
  const chunks = []; let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > 16384) throw oauthError('invalid_request', 'Request body is too large.', 413);
    chunks.push(chunk);
  }
  const text = Buffer.concat(chunks).toString('utf8');
  if (type === 'application/x-www-form-urlencoded') return uniqueParams(new URLSearchParams(text));
  try {
    const value = JSON.parse(text);
    if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error();
    return value;
  } catch { throw oauthError('invalid_request', 'Invalid JSON request.'); }
}
function uniqueParams(params) {
  const keys = new Set();
  for (const [key, value] of params) {
    if (keys.has(key) && key !== 'workspace_id') throw oauthError('invalid_request', 'Duplicate parameter: ' + key + '.');
    if (value.length > 4096) throw oauthError('invalid_request', 'Parameter is too long.');
    keys.add(key);
  }
  return params;
}
function authorizationMetadata(req) {
  const origin = oauthOrigin(req);
  return {
    issuer: origin, authorization_endpoint: origin + '/oauth/authorize', token_endpoint: origin + '/oauth/token',
    registration_endpoint: origin + '/oauth/register', revocation_endpoint: origin + '/oauth/revoke',
    response_types_supported: ['code'], response_modes_supported: ['query'], grant_types_supported: ['authorization_code', 'refresh_token'],
    scopes_supported: ['mcp', 'offline_access'], code_challenge_methods_supported: ['S256'],
    token_endpoint_auth_methods_supported: ['client_secret_basic', 'client_secret_post', 'none'],
    revocation_endpoint_auth_methods_supported: ['client_secret_basic', 'client_secret_post', 'none'],
    authorization_response_iss_parameter_supported: true,
  };
}
function callback(request, req, values) {
  const url = new URL(request.redirect_uri);
  for (const [key, value] of Object.entries({ ...values, state: request.state, iss: oauthOrigin(req) })) if (value) url.searchParams.set(key, value);
  return url.href;
}
function newAuthorization(params, req) {
  const client = oauthClient(params.get('client_id')), uri = params.get('redirect_uri');
  if (!client) throw oauthError('invalid_client', 'Unknown or disabled OAuth client.');
  if (!redirectAllowed(client, uri)) throw oauthError('invalid_request', 'The redirect URI is not registered for this client.');
  if (params.get('response_type') !== 'code') throw oauthError('unsupported_response_type', 'Only response_type=code is supported.');
  if (params.get('code_challenge_method') !== 'S256' || !/^[A-Za-z0-9_-]{43}$/.test(params.get('code_challenge') || '')) throw oauthError('invalid_request', 'A valid S256 PKCE challenge is required.');
  validateResource(params.get('resource'), mcpResource(req));
  const db = getDatabase(), id = oauthRandom(), now = Date.now();
  db.prepare('DELETE FROM mcp_oauth_requests WHERE expires_at<?').run(now);
  db.prepare('INSERT INTO mcp_oauth_requests(id,client_id,redirect_uri,state,code_challenge,resource,scope,expires_at) VALUES(?,?,?,?,?,?,?,?)')
    .run(id, client.client_id, uri, params.get('state') || '', params.get('code_challenge'), mcpResource(req), requestedScope(params.get('scope') || 'mcp'), now + 10 * 60000);
  return id;
}
function pending(id, req) {
  const request = typeof id === 'string' && getDatabase().prepare('SELECT * FROM mcp_oauth_requests WHERE id=?').get(id);
  if (!request || request.expires_at <= Date.now() || request.resource !== mcpResource(req)) throw oauthError('invalid_request', '授权请求已过期，请返回发起连接的应用重试。');
  const client = oauthClient(request.client_id);
  if (!client || !redirectAllowed(client, request.redirect_uri)) throw oauthError('invalid_client', '此应用已停用或回调地址已变更，请重新连接。');
  return { request, client };
}
const escape = value => String(value).replace(/[&<>"']/g, char => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[char]));
const pagePolicy = "default-src 'none'; script-src 'self'; style-src 'self'; img-src 'self' data:; connect-src 'self'; form-action 'self'; frame-ancestors 'none'; base-uri 'none'";
const iconLink = '<link rel="icon" href="/favicon.svg" type="image/svg+xml" sizes="any">';
function returnToClient(res, request, client, req, values) {
  // Commit a new document before leaving the consent form. Chromium applies
  // form-action to every HTTP redirect, including the client's own redirects.
  // The callback still comes exclusively from the validated, stored request.
  const location = callback(request, req, values), name = escape(client.client_name);
  res.setHeader('Content-Type', 'text/html; charset=utf-8');
  res.setHeader('Content-Security-Policy', pagePolicy);
  res.end(`<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>返回 ${name} · 稿间</title>${iconLink}<link rel="stylesheet" href="/login.css"><link rel="stylesheet" href="/oauth.css"><script src="/oauth.js" defer></script></head>
    <body><main><section class="login oauth-consent oauth-complete"><a class="brand" href="/">稿间</a><p class="oauth-eyebrow">RETURN TO APP</p><h2>${values.error ? '已取消连接' : '授权已确认'}</h2><p class="hint" role="status">正在返回 ${name}。如果没有自动跳转，请点击下方按钮。</p><a class="oauth-return" id="oauth-return" href="${escape(location)}" rel="noreferrer">返回 ${name}<span aria-hidden="true">→</span></a></section></main></body></html>`);
}
function consent(res, request, client, session) {
  const db = getDatabase(), csrf = oauthRandom();
  if (request.session_hash && request.session_hash !== session.token_hash) throw oauthError('invalid_request', '此授权已在另一个登录会话中打开，请重新发起连接。');
  db.prepare('UPDATE mcp_oauth_requests SET session_hash=?,csrf_hash=? WHERE id=?').run(session.token_hash, oauthHash(csrf), request.id);
  const workspaces = db.prepare('SELECT id,name FROM workspaces ORDER BY created_at').all().flatMap(space => {
    const access = workspaceAccess(session.userId, space.id);
    if (!access) return [];
    const permissions = ['读取', ...(access.canComment ? ['批注'] : []), ...(access.canEdit ? ['修改文本'] : []), ...(access.canManageFiles ? ['管理文件'] : [])].join(' · ');
    return [{ ...space, permissions }];
  });
  res.setHeader('Content-Type', 'text/html; charset=utf-8');
  // A no-referrer form navigation sends Origin: null in Chromium. Keep its
  // same-origin POST verifiable while suppressing cross-origin referrers.
  res.setHeader('Referrer-Policy', 'same-origin');
  res.setHeader('Content-Security-Policy', pagePolicy);
  res.end(`<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>连接 ${escape(client.client_name)} · 稿间</title>${iconLink}<link rel="stylesheet" href="/login.css"><link rel="stylesheet" href="/oauth.css"><script src="/oauth.js" defer></script></head>
    <body><main><section class="login oauth-consent"><a class="brand" href="/">稿间</a><p class="oauth-eyebrow">CONNECT AN APP</p><h2>连接 ${escape(client.client_name)}</h2><p class="hint">允许此应用通过 MCP 协作处理你的文稿。</p>
    <div class="oauth-account"><span aria-hidden="true">${escape(session.username.slice(0, 1).toUpperCase())}</span><div><small>当前稿间账号</small><strong>${escape(session.username)}</strong></div></div>
    <form method="post" action="/oauth/authorize" id="oauth-consent-form"><input type="hidden" name="request" value="${escape(request.id)}"><input type="hidden" name="csrf" value="${escape(csrf)}">
      <fieldset class="oauth-scope"><legend>可访问的工作区</legend><label class="oauth-all"><input type="checkbox" name="all_workspaces" id="oauth-all" value="1" checked><span>全部可访问工作区<small>包括今后创建或加入的工作区</small></span></label>
      <div class="oauth-workspaces">${workspaces.map(space => `<label><input type="checkbox" name="workspace_id" value="${escape(space.id)}" disabled><span>${escape(space.name)}<small>${escape(space.permissions)}</small></span></label>`).join('') || '<p class="hint">当前还没有可访问的工作区。</p>'}</div></fieldset>
      <p class="oauth-note">授权始终受你在工作区中的权限限制，不会开放站内模型密钥、供应商配置或其他用户的私人设置。</p><div class="oauth-destination"><span>返回应用</span><code>${escape(new URL(request.redirect_uri).hostname)}</code></div>
      <div class="oauth-actions"><button type="submit" name="decision" value="deny" class="oauth-cancel" formnovalidate>取消</button><button type="submit" name="decision" value="allow">允许并连接 <span>→</span></button></div>
    </form></section></main></body></html>`);
}
function completeConsent(req, res, params, session) {
  if (!session) throw oauthError('access_denied', '请先登录稿间。', 401);
  const { request, client } = pending(params.get('request'), req);
  if (request.session_hash !== session.token_hash || !params.get('csrf') || request.csrf_hash !== oauthHash(params.get('csrf'))) throw oauthError('access_denied', '授权确认无效，请重新打开授权页面。', 403);
  if (params.get('decision') === 'deny') {
    getDatabase().prepare('DELETE FROM mcp_oauth_requests WHERE id=?').run(request.id);
    return returnToClient(res, request, client, req, { error: 'access_denied', error_description: 'The user declined this connection.' });
  }
  if (params.get('decision') !== 'allow') throw oauthError('invalid_request', '请选择允许连接或取消。');
  const all = params.get('all_workspaces') === '1', workspaceIds = all ? [] : [...new Set(params.getAll('workspace_id'))];
  if (!all && !workspaceIds.length) throw oauthError('invalid_scope', '请至少选择一个工作区。');
  for (const id of workspaceIds) requireWorkspace(session.userId, id);
  const db = getDatabase(), grantId = oauthGrantId(), code = 'goc_' + oauthRandom(), now = Date.now();
  db.exec('BEGIN IMMEDIATE');
  try {
    const consumed = db.prepare('DELETE FROM mcp_oauth_requests WHERE id=? AND session_hash=? AND csrf_hash=?').run(request.id, session.token_hash, request.csrf_hash);
    if (!consumed.changes) throw oauthError('invalid_request', '授权确认已经使用，请重新连接。');
    db.prepare('INSERT INTO mcp_oauth_grants(id,user_id,client_id,resource,scope,workspace_ids,created_at) VALUES(?,?,?,?,?,?,?)')
      .run(grantId, session.userId, request.client_id, request.resource, request.scope, JSON.stringify(workspaceIds), now);
    db.prepare('INSERT INTO mcp_oauth_codes(code_hash,grant_id,redirect_uri,code_challenge,expires_at) VALUES(?,?,?,?,?)')
      .run(oauthHash(code), grantId, request.redirect_uri, request.code_challenge, now + 120000);
    db.exec('COMMIT');
  } catch (error) { db.exec('ROLLBACK'); throw error; }
  returnToClient(res, request, client, req, { code });
}

export async function handleMcpOAuth(req, res, { checkOrigin }) {
  const url = new URL(req.url, 'http://localhost'), pathname = url.pathname;
  if (!routes.has(pathname)) return false;
  res.setHeader('Referrer-Policy', 'no-referrer');
  if (pathname !== '/oauth/authorize') {
    res.setHeader('Access-Control-Allow-Origin', '*');
    res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
    res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization, MCP-Protocol-Version');
    if (req.method === 'OPTIONS') { res.writeHead(204); res.end(); return true; }
  }
  try {
    if (pathname.includes('/.well-known/')) {
      if (!['GET', 'HEAD'].includes(req.method)) throw oauthError('invalid_request', 'Use GET to discover OAuth configuration.', 405);
      const metadata = pathname.includes('oauth-protected-resource')
        ? { resource: mcpResource(req), authorization_servers: [oauthOrigin(req)], bearer_methods_supported: ['header'], scopes_supported: ['mcp'], resource_name: '稿间 GaoJian MCP' }
        : authorizationMetadata(req);
      if (req.method === 'HEAD') { res.writeHead(200, { 'Content-Type': 'application/json' }); res.end(); }
      else json(res, 200, metadata);
    } else if (pathname === '/oauth/authorize') {
      limit(req, 'authorize', 120);
      if (req.url.length > 16384) throw oauthError('invalid_request', 'Authorization URL is too long.');
      const session = sessionFromRequest(req);
      if (req.method === 'GET') {
        const params = uniqueParams(url.searchParams);
        const id = params.get('request') || newAuthorization(params, req);
        const { request, client } = pending(id, req);
        if (!session) redirect(res, '/login?next=' + encodeURIComponent('/oauth/authorize?request=' + id));
        else consent(res, request, client, session);
      } else if (req.method === 'POST') {
        checkOrigin(req);
        completeConsent(req, res, await readBody(req, 'application/x-www-form-urlencoded'), session);
      } else throw oauthError('invalid_request', 'Use GET or POST for authorization.', 405);
    } else if (pathname === '/oauth/register') {
      if (req.method !== 'POST') throw oauthError('invalid_request', 'Use POST to register an OAuth client.', 405);
      limit(req, 'register', 20, 15 * 60000);
      const input = await readBody(req, 'application/json');
      if (input.grant_types !== undefined && (!Array.isArray(input.grant_types) || !input.grant_types.includes('authorization_code') || input.grant_types.some(type => !['authorization_code', 'refresh_token'].includes(type)))) throw oauthError('invalid_client_metadata', 'Unsupported grant types.');
      if (input.response_types !== undefined && (!Array.isArray(input.response_types) || input.response_types.length !== 1 || input.response_types[0] !== 'code')) throw oauthError('invalid_client_metadata', 'Only code responses are supported.');
      if (getDatabase().prepare('SELECT count(*) AS count FROM mcp_oauth_clients').get().count >= 5000) throw oauthError('temporarily_unavailable', 'Client registration is temporarily unavailable.', 503);
      json(res, 201, createOAuthClient({ name: input.client_name || 'MCP app', redirectUris: input.redirect_uris, authMethod: input.token_endpoint_auth_method || 'client_secret_post' }));
    } else {
      if (req.method !== 'POST') throw oauthError('invalid_request', 'Use POST for OAuth token requests.', 405);
      limit(req, 'token', 180);
      const params = await readBody(req, 'application/x-www-form-urlencoded'), client = authenticateOAuthClient(req, params);
      if (pathname === '/oauth/revoke') { revokeOAuthToken(client, params.get('token')); json(res, 200, {}); }
      else if (params.get('grant_type') === 'authorization_code') json(res, 200, exchangeOAuthCode(client, params, mcpResource(req)));
      else if (params.get('grant_type') === 'refresh_token') json(res, 200, refreshOAuthToken(client, params, mcpResource(req)));
      else throw oauthError('unsupported_grant_type', 'Use authorization_code or refresh_token.');
    }
  } catch (error) {
    if (error.oauthError === 'invalid_client' && error.status === 401) res.setHeader('WWW-Authenticate', 'Basic realm="Gaojian OAuth"');
    json(res, error.status || 500, { error: error.oauthError || (error.status ? 'access_denied' : 'server_error'), error_description: error.status ? error.message : 'The authorization server could not complete the request.' });
  }
  return true;
}
