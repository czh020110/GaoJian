import { createHash, randomBytes, randomUUID, timingSafeEqual } from 'node:crypto';
import { getDatabase } from './database.mjs';

const hash = value => createHash('sha256').update(value).digest('hex');
const header = (req, name) => typeof req.headers?.get === 'function' ? req.headers.get(name) || '' : req.headers?.[name] || '';
export const accessTokenLifetime = 3600;
const refreshLifetime = 180 * 24 * 3600 * 1000;
export function oauthError(error, description, status = 400) {
  return Object.assign(new Error(description), { oauthError: error, status });
}
export function oauthOrigin(req) {
  const value = process.env.APP_ORIGIN || (header(req, 'x-forwarded-proto') === 'https' ? 'https://' : 'http://') + header(req, 'host');
  const url = new URL(value);
  if (!['https:', 'http:'].includes(url.protocol) || url.username || url.password) throw new Error('Invalid application origin');
  return url.origin;
}
export const mcpResource = req => oauthOrigin(req) + '/mcp';
export const mcpAuthChallenge = req => 'Bearer realm="Gaojian MCP", resource_metadata="' + oauthOrigin(req) + '/.well-known/oauth-protected-resource/mcp", scope="mcp"';

export function validRedirect(value) {
  if (typeof value !== 'string' || value.length > 2048 || /[\s\u0000-\u001f\u007f]/.test(value)) return false;
  try {
    const url = new URL(value);
    return !url.username && !url.password && !url.hash && (url.protocol === 'https:' || url.protocol === 'http:' && ['127.0.0.1', '[::1]', 'localhost'].includes(url.hostname));
  } catch { return false; }
}
const googleRedirectOrigins = new Set(['https://oauth-redirect.googleusercontent.com', 'https://oauth-redirect-sandbox.googleusercontent.com', 'https://oauth-redirect-test.googleusercontent.com']);
export function redirectAllowed(client, redirect) {
  if (!validRedirect(redirect)) return false;
  if (JSON.parse(client.redirect_uris).includes(redirect)) return true;
  if (client.redirect_policy !== 'google') return false;
  const url = new URL(redirect);
  // Google's documented callback families; no arbitrary host or subdomain.
  return googleRedirectOrigins.has(url.origin) && /^\/[ra]\/[^/]+/.test(url.pathname);
}
export function createOAuthClient({ name, redirectUris = [], google = false, authMethod = 'client_secret_post' }) {
  if (typeof name !== 'string' || !name.trim() || name.length > 80) throw oauthError('invalid_client_metadata', 'Client name must be 1–80 characters.');
  if (!['none', 'client_secret_post', 'client_secret_basic'].includes(authMethod)) throw oauthError('invalid_client_metadata', 'Unsupported client authentication method.');
  if (!Array.isArray(redirectUris) || (!google && !redirectUris.length) || redirectUris.length > 10 || redirectUris.some(uri => !validRedirect(uri))) throw oauthError('invalid_redirect_uri', 'Register up to 10 exact HTTPS or loopback redirect URIs.');
  if (google && authMethod === 'none') throw oauthError('invalid_client_metadata', 'The pre-registered Google client requires a secret.');
  const clientId = 'gjc_' + randomBytes(18).toString('base64url');
  const secret = authMethod === 'none' ? null : 'gjs_' + randomBytes(32).toString('base64url');
  const now = Date.now();
  getDatabase().prepare('INSERT INTO mcp_oauth_clients(client_id,client_name,secret_hash,redirect_uris,redirect_policy,auth_method,created_at) VALUES(?,?,?,?,?,?,?)')
    .run(clientId, name.trim(), secret ? hash(secret) : null, JSON.stringify([...new Set(redirectUris)]), google ? 'google' : null, authMethod, now);
  return { client_id: clientId, ...(secret ? { client_secret: secret, client_secret_expires_at: 0 } : {}), client_name: name.trim(), redirect_uris: redirectUris, token_endpoint_auth_method: authMethod, grant_types: ['authorization_code', 'refresh_token'], response_types: ['code'], client_id_issued_at: Math.floor(now / 1000) };
}
export const oauthClient = id => typeof id === 'string' && getDatabase().prepare('SELECT * FROM mcp_oauth_clients WHERE client_id=? AND disabled_at IS NULL').get(id);
export function authenticateOAuthClient(req, params) {
  const authorization = header(req, 'authorization');
  let id = params.get('client_id'), secret = params.get('client_secret');
  if (authorization) {
    if (!/^Basic [A-Za-z0-9+/]+={0,2}$/i.test(authorization) || secret !== null) throw oauthError('invalid_client', 'Use one client authentication method.', 401);
    const decoded = Buffer.from(authorization.slice(6), 'base64').toString('utf8'), colon = decoded.indexOf(':');
    if (colon < 1) throw oauthError('invalid_client', 'Invalid client credentials.', 401);
    try {
      const basicId = decodeURIComponent(decoded.slice(0, colon)), basicSecret = decodeURIComponent(decoded.slice(colon + 1));
      if (id && id !== basicId) throw new Error('Client mismatch');
      id = basicId; secret = basicSecret;
    } catch { throw oauthError('invalid_client', 'Invalid client credentials.', 401); }
  }
  const client = oauthClient(id);
  if (!client) throw oauthError('invalid_client', 'Invalid client credentials.', 401);
  if (client.secret_hash) {
    if (!secret || secret.length > 200 || !timingSafeEqual(Buffer.from(hash(secret)), Buffer.from(client.secret_hash))) throw oauthError('invalid_client', 'Invalid client credentials.', 401);
  } else if (secret || authorization) throw oauthError('invalid_client', 'This public client does not use a secret.', 401);
  return client;
}
export function requestedScope(value = 'mcp') {
  const scope = [...new Set(value.split(/\s+/).filter(Boolean))];
  if (!scope.length || scope.some(item => !['mcp', 'offline_access'].includes(item))) throw oauthError('invalid_scope', 'Supported scopes are mcp and offline_access.');
  if (!scope.includes('mcp')) scope.unshift('mcp');
  return scope.join(' ');
}
export function validateResource(value, expected) {
  // A missing indicator still binds to this one MCP resource, never a wildcard.
  if (value !== null && value !== undefined && value !== expected) throw oauthError('invalid_target', 'The token resource must be ' + expected + '.');
}
function atomic(work) {
  const db = getDatabase(); db.exec('BEGIN IMMEDIATE');
  try { const result = work(db); db.exec('COMMIT'); return result; }
  catch (error) { db.exec('ROLLBACK'); throw error; }
}
function accessToken(db, grantId) {
  const token = 'goa_' + randomBytes(32).toString('base64url');
  db.prepare('INSERT INTO mcp_oauth_access_tokens VALUES(?,?,?)').run(hash(token), grantId, Date.now() + accessTokenLifetime * 1000);
  return token;
}
function tokens(db, grant, refresh) {
  if (!refresh) {
    refresh = 'gor_' + randomBytes(32).toString('base64url');
    db.prepare('INSERT INTO mcp_oauth_refresh_tokens(token_hash,grant_id,expires_at) VALUES(?,?,?)').run(hash(refresh), grant.id, Date.now() + refreshLifetime);
  }
  return { access_token: accessToken(db, grant.id), token_type: 'Bearer', expires_in: accessTokenLifetime, refresh_token: refresh, scope: grant.scope };
}
export function exchangeOAuthCode(client, params, resource) {
  validateResource(params.get('resource'), resource);
  const code = params.get('code'), verifier = params.get('code_verifier');
  if (!code || code.length > 200 || !verifier || !/^[A-Za-z0-9._~-]{43,128}$/.test(verifier)) throw oauthError('invalid_grant', 'Invalid code or PKCE verifier.');
  const db = getDatabase(), row = db.prepare('SELECT c.*,g.client_id,g.resource,g.revoked_at FROM mcp_oauth_codes c JOIN mcp_oauth_grants g ON g.id=c.grant_id WHERE code_hash=?').get(hash(code));
  if (!row || row.client_id !== client.client_id || row.resource !== resource || row.revoked_at || row.expires_at <= Date.now()) throw oauthError('invalid_grant', 'Authorization code expired or invalid.');
  if (row.consumed_at) {
    db.prepare('UPDATE mcp_oauth_grants SET revoked_at=? WHERE id=?').run(Date.now(), row.grant_id);
    throw oauthError('invalid_grant', 'Authorization code has already been used.');
  }
  if (params.get('redirect_uri') !== row.redirect_uri || createHash('sha256').update(verifier).digest('base64url') !== row.code_challenge) throw oauthError('invalid_grant', 'Redirect URI or PKCE verifier does not match.');
  return atomic(db => {
    const updated = db.prepare('UPDATE mcp_oauth_codes SET consumed_at=? WHERE code_hash=? AND consumed_at IS NULL').run(Date.now(), hash(code));
    if (!updated.changes) throw oauthError('invalid_grant', 'Authorization code has already been used.');
    return tokens(db, db.prepare('SELECT * FROM mcp_oauth_grants WHERE id=?').get(row.grant_id));
  });
}
export function refreshOAuthToken(client, params, resource) {
  validateResource(params.get('resource'), resource);
  const refresh = params.get('refresh_token');
  if (!refresh || refresh.length > 200) throw oauthError('invalid_grant', 'Invalid refresh token.');
  const db = getDatabase(), row = db.prepare('SELECT r.*,g.client_id,g.resource,g.scope,g.revoked_at FROM mcp_oauth_refresh_tokens r JOIN mcp_oauth_grants g ON g.id=r.grant_id WHERE token_hash=?').get(hash(refresh));
  if (!row || row.client_id !== client.client_id || row.resource !== resource || row.revoked_at || row.expires_at <= Date.now()) throw oauthError('invalid_grant', 'Refresh token expired or revoked.');
  if (params.has('scope') && requestedScope(params.get('scope')) !== row.scope) throw oauthError('invalid_scope', 'Refresh cannot change granted scopes.');
  if (row.used_at) {
    db.prepare('UPDATE mcp_oauth_grants SET revoked_at=? WHERE id=?').run(Date.now(), row.grant_id);
    throw oauthError('invalid_grant', 'Refresh token reuse detected. Reconnect this app.');
  }
  return atomic(db => {
    const grant = db.prepare('SELECT * FROM mcp_oauth_grants WHERE id=?').get(row.grant_id);
    if (!client.secret_hash) {
      db.prepare('UPDATE mcp_oauth_refresh_tokens SET used_at=? WHERE token_hash=?').run(Date.now(), hash(refresh));
      return tokens(db, grant);
    }
    // Confidential Google clients require stable refresh tokens for persistent linking.
    db.prepare('UPDATE mcp_oauth_refresh_tokens SET expires_at=? WHERE token_hash=?').run(Date.now() + refreshLifetime, hash(refresh));
    return tokens(db, grant, refresh);
  });
}
export function oauthAccessRecord(raw, resource) {
  const db = getDatabase(), row = db.prepare(`SELECT g.id,g.user_id AS userId,c.client_name AS name,g.workspace_ids AS workspaceIds,g.last_used_at AS lastUsedAt
    FROM mcp_oauth_access_tokens t JOIN mcp_oauth_grants g ON g.id=t.grant_id JOIN mcp_oauth_clients c ON c.client_id=g.client_id
    WHERE t.token_hash=? AND t.expires_at>? AND g.revoked_at IS NULL AND c.disabled_at IS NULL AND g.resource=?`).get(hash(raw), Date.now(), resource);
  if (!row) return null;
  if (!row.lastUsedAt || Date.now() - row.lastUsedAt > 60000) db.prepare('UPDATE mcp_oauth_grants SET last_used_at=? WHERE id=?').run(Date.now(), row.id);
  const workspaceIds = JSON.parse(row.workspaceIds);
  return { ...row, workspaceIds, workspaceId: workspaceIds.length === 1 ? workspaceIds[0] : null, tokenKind: 'oauth' };
}
export function listOAuthConnections(userId) {
  return getDatabase().prepare(`SELECT g.id,c.client_name AS name,g.workspace_ids AS workspaceIds,g.created_at AS createdAt,g.last_used_at AS lastUsedAt
    FROM mcp_oauth_grants g JOIN mcp_oauth_clients c ON c.client_id=g.client_id WHERE g.user_id=? AND g.revoked_at IS NULL ORDER BY g.created_at DESC`).all(userId)
    .map(row => ({ ...row, workspaceIds: JSON.parse(row.workspaceIds) }));
}
export function revokeOAuthConnection(id, userId) {
  getDatabase().prepare('UPDATE mcp_oauth_grants SET revoked_at=? WHERE id=? AND user_id=? AND revoked_at IS NULL').run(Date.now(), id, userId);
}
export function revokeOAuthToken(client, token) {
  if (typeof token !== 'string' || token.length > 200) return;
  const db = getDatabase(), value = hash(token);
  db.prepare(`UPDATE mcp_oauth_grants SET revoked_at=? WHERE client_id=? AND id IN (
    SELECT grant_id FROM mcp_oauth_access_tokens WHERE token_hash=? UNION SELECT grant_id FROM mcp_oauth_refresh_tokens WHERE token_hash=?)`).run(Date.now(), client.client_id, value, value);
}
export const oauthHash = hash;
export const oauthRandom = () => randomBytes(32).toString('base64url');
export const oauthGrantId = () => randomUUID();
