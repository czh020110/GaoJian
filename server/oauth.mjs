import { remoteFetch } from "./network.mjs";
import http from "node:http";
import { randomBytes, createHash, createPublicKey, verify } from "node:crypto";
import { getDatabase } from "./database.mjs";
import { requireWorkspace } from "./collaboration.mjs";
import {
  agentConfig,
  readPrivateSetting,
  writePrivateSetting,
  seal,
  unseal,
  publicConfig,
} from "./agent-store.mjs";

const issuer = "https://auth.openai.com";
const resource = "https://api.openai.com/v1";
const scopes =
  "openid profile email offline_access resource.invoke chatgpt.tokens.use.direct";
let discoveryCache;
const refreshes = (globalThis.__manuscriptOAuthRefreshes ||= new Map());

function fail(message) {
  throw new Error(message);
}

async function discovery(userId = "1") {
  if (!discoveryCache) {
    const response = await remoteFetch(
      issuer + "/.well-known/openid-configuration",
      {
        signal: AbortSignal.timeout(20000),
      },
      userId,
    );
    if (!response.ok) fail("无法读取 OpenAI 授权配置，请检查服务器网络");
    const config = await response.json();
    if (config.issuer !== issuer || new URL(config.jwks_uri).origin !== issuer)
      fail("OpenAI 授权配置校验失败");
    discoveryCache = config;
  }
  return discoveryCache;
}

async function validateIdToken(token, clientId, nonce, userId = "1") {
  if (typeof token !== "string") fail("授权响应缺少 ID token");
  const parts = token.split(".");
  if (parts.length !== 3) fail("ID token 格式无效");
  const header = JSON.parse(Buffer.from(parts[0], "base64url"));
  if (!["RS256", "ES256"].includes(header.alg)) fail("ID token 签名算法无效");
  const config = await discovery(userId);
  const response = await remoteFetch(config.jwks_uri, {
    signal: AbortSignal.timeout(20000),
  }, userId);
  if (!response.ok) fail("无法读取 OpenAI 签名证书");
  const keys = await response.json();
  const jwk = keys.keys.find(
    (key) => key.kid === header.kid && (!key.alg || key.alg === header.alg),
  );
  if (!jwk) fail("未找到 OpenAI 签名证书");
  const key = createPublicKey({ key: jwk, format: "jwk" });
  const valid = verify(
    "sha256",
    Buffer.from(parts[0] + "." + parts[1]),
    header.alg === "ES256" ? { key, dsaEncoding: "ieee-p1363" } : key,
    Buffer.from(parts[2], "base64url"),
  );
  if (!valid) fail("OpenAI 身份签名校验失败");
  const claims = JSON.parse(Buffer.from(parts[1], "base64url"));
  const audience = Array.isArray(claims.aud) ? claims.aud : [claims.aud];
  const now = Math.floor(Date.now() / 1000);
  if (
    claims.iss !== issuer ||
    !audience.includes(clientId) ||
    !claims.sub ||
    claims.exp <= now ||
    (claims.nbf && claims.nbf > now + 30) ||
    (nonce && claims.nonce !== nonce)
  )
    fail("OpenAI 身份、有效期或 nonce 校验失败");
  return claims;
}

/** @param {string | null} workspaceId */
export function startOAuth(origin, userId = "1", workspaceId = null) {
  const config = agentConfig(userId);
  const account = readPrivateSetting("chatgpt-account", userId);
  const hostId =
    readPrivateSetting("host-id", userId) || "urn:uuid:" + crypto.randomUUID();
  writePrivateSetting("host-id", hostId, userId);
  const dynamic = config.oauthMode === "opensource";
  const clientId = dynamic
    ? account?.client_id || "dynamic_agent_client"
    : config.clientId;
  if (!clientId)
    fail("请先填写获批的 OpenAI OAuth Client ID，或选择开源应用授权");
  const redirectUri = dynamic
    ? "http://127.0.0.1:1455/auth/callback"
    : config.redirectUri || origin + "/api/agent/oauth/callback";
  const callback = new URL(redirectUri);
  if (
    !dynamic &&
    callback.protocol !== "https:" &&
    !["127.0.0.1", "localhost"].includes(callback.hostname)
  )
    fail("注册应用的回调地址需要使用 HTTPS");
  const state = randomBytes(32).toString("base64url");
  const nonce = randomBytes(32).toString("base64url");
  const verifier = randomBytes(48).toString("base64url");
  const attempt = {
    clientId,
    dynamic,
    nonce,
    verifier,
    redirectUri,
    hostId,
    origin,
    userId,
    workspaceId,
    subject: account?.subject,
    createdAt: Date.now(),
  };
  getDatabase()
    .prepare("DELETE FROM oauth_attempts WHERE expires_at<?")
    .run(Date.now());
  getDatabase()
    .prepare(
      "INSERT INTO oauth_attempts (state,payload,expires_at) VALUES (?,?,?)",
    )
    .run(state, seal(attempt), Date.now() + 10 * 60 * 1000);
  const url = new URL(issuer + "/api/accounts/authorize");
  const params = {
    client_id: clientId,
    response_type: "code",
    redirect_uri: redirectUri,
    scope: scopes,
    resource,
    state,
    nonce,
    code_challenge_method: "S256",
    code_challenge: createHash("sha256").update(verifier).digest("base64url"),
  };
  if (dynamic) {
    params.ext_agent_host_id = hostId;
    if (clientId === "dynamic_agent_client")
      params.agent_name_hint = "Manuscript Studio";
    else if (account?.id_token) params.id_token_hint = account.id_token;
  }
  for (const [name, value] of Object.entries(params))
    url.searchParams.set(name, value);
  return { url: url.toString(), redirectUri, loopback: dynamic };
}

async function exchange(params, userId = "1") {
  const response = await remoteFetch(issuer + "/api/accounts/oauth/token", {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams(params),
    signal: AbortSignal.timeout(30000),
  }, userId);
  const data = await response.json();
  if (!response.ok)
    fail(
      "OpenAI 授权交换失败（" +
        (data.error || response.status) +
        "），请重新授权",
    );
  return data;
}

function credentialRecord(data, claims, clientId, hostId) {
  const granted = String(data.scope || "")
    .split(/\s+/)
    .filter(Boolean);
  if (
    !granted.includes("chatgpt.tokens.use.direct") ||
    !granted.includes("resource.invoke")
  )
    fail("此授权未包含 ChatGPT 额度使用权限，请在官方授权页允许该权限");
  if (!data.access_token) fail("授权响应缺少 access token");
  return {
    email: claims.email || "",
    subject: claims.sub,
    issuer,
    client_id: clientId,
    ext_agent_host_id: hostId,
    id_token: data.id_token,
    access_token: data.access_token,
    refresh_token: data.refresh_token,
    scopes: granted,
    expires_at: Date.now() + Number(data.expires_in ?? 3600) * 1000,
    earliest_refresh_at: data.earliest_refresh_at || null,
    saved_at: new Date().toISOString(),
  };
}

export async function completeOAuth(callbackUrl, authenticatedUserId = null) {
  const url = new URL(callbackUrl);
  const state = url.searchParams.get("state") || "";
  const row = getDatabase()
    .prepare("SELECT payload,expires_at FROM oauth_attempts WHERE state=?")
    .get(state);
  if (!row || row.expires_at < Date.now())
    fail("授权请求已过期或 state 不匹配，请重新登录");
  // Consume before exchange so a callback cannot be replayed concurrently.
  getDatabase().prepare("DELETE FROM oauth_attempts WHERE state=?").run(state);
  const attempt = unseal(row.payload);
  if (authenticatedUserId && attempt.userId && authenticatedUserId !== attempt.userId)
    fail("此授权请求属于另一个账户，请切换回发起授权的账户");
  const userId = attempt.userId || authenticatedUserId || "1";
  if (attempt.workspaceId) requireWorkspace(userId, attempt.workspaceId, "agent");
  const expected = new URL(attempt.redirectUri);
  if (url.origin !== expected.origin || url.pathname !== expected.pathname)
    fail("授权回调地址与请求不一致");
  if (url.searchParams.has("error"))
    fail("官方授权未完成（" + url.searchParams.get("error") + "）");
  const issued = url.searchParams.get("client_id");
  const clientId =
    attempt.clientId === "dynamic_agent_client" ? issued : attempt.clientId;
  if (
    !clientId ||
    clientId === "dynamic_agent_client" ||
    (issued && issued !== clientId)
  )
    fail("授权缺少已签发的 Client ID 或与原请求不一致");
  const code = url.searchParams.get("code");
  if (!code) fail("授权回调缺少 code");
  const params = {
    grant_type: "authorization_code",
    client_id: clientId,
    code,
    code_verifier: attempt.verifier,
    redirect_uri: attempt.redirectUri,
    resource,
  };
  const config = agentConfig(userId);
  if (!attempt.dynamic && config.clientSecret)
    params.client_secret = config.clientSecret;
  const data = await exchange(params, userId);
  const claims = await validateIdToken(data.id_token, clientId, attempt.nonce, userId);
  if (attempt.subject && claims.sub !== attempt.subject)
    fail("返回的 ChatGPT 账号与原连接不一致");
  if (attempt.workspaceId) requireWorkspace(userId, attempt.workspaceId, "agent");
  writePrivateSetting(
    "chatgpt-account",
    credentialRecord(data, claims, clientId, attempt.hostId),
    userId,
  );
  return { origin: attempt.origin, ...publicConfig(userId).account };
}

export async function importOAuthCredential(input, userId = "1") {
  if (
    !input ||
    typeof input.client_id !== "string" ||
    input.client_id === "dynamic_agent_client"
  )
    fail("请选择官方流程签发的授权文件");
  const claims = await validateIdToken(input.id_token, input.client_id, undefined, userId);
  if (input.subject && input.subject !== claims.sub)
    fail("授权文件账号信息不一致");
  const hostId =
    readPrivateSetting("host-id", userId) || "urn:uuid:" + crypto.randomUUID();
  writePrivateSetting("host-id", hostId, userId);
  const record = credentialRecord(
    {
      ...input,
      scope: Array.isArray(input.scopes) ? input.scopes.join(" ") : input.scope,
      expires_in: input.expires_at
        ? Math.max(0, (Number(input.expires_at) - Date.now()) / 1000)
        : input.expires_in,
    },
    claims,
    input.client_id,
    hostId,
  );
  writePrivateSetting("chatgpt-account", record, userId);
  return publicConfig(userId);
}

export async function chatGPTAccessToken(userId = "1") {
  const account = readPrivateSetting("chatgpt-account", userId);
  if (!account) fail("请先在 Agent 设置中完成 ChatGPT 官方授权");
  if (account.expires_at > Date.now() + 60000) return account.access_token;
  if (!account.refresh_token) fail("ChatGPT 授权已到期，请重新授权");
  const refreshKey =
    account.client_id + ":" + account.subject + ":" + account.refresh_token;
  if (!refreshes.has(refreshKey))
    refreshes.set(
      refreshKey,
      (async () => {
        const config = agentConfig(userId);
        const params = {
          grant_type: "refresh_token",
          client_id: account.client_id,
          refresh_token: account.refresh_token,
          resource,
        };
        if (config.oauthMode === "registered" && config.clientSecret)
          params.client_secret = config.clientSecret;
        const data = await exchange(params, userId);
        if (!data.refresh_token)
          fail("授权刷新未返回替换 refresh token，请重新登录");
        const granted = String(data.scope || account.scopes.join(" ")).split(
          /\s+/,
        );
        if (!granted.includes("chatgpt.tokens.use.direct"))
          fail("ChatGPT 额度权限已撤销，请重新授权");
        const next = {
          ...account,
          access_token: data.access_token,
          refresh_token: data.refresh_token,
          id_token: data.id_token || account.id_token,
          scopes: granted,
          expires_at: Date.now() + Number(data.expires_in ?? 3600) * 1000,
        };
        const active = readPrivateSetting("chatgpt-account", userId);
        if (!active || active.refresh_token !== account.refresh_token)
          fail("ChatGPT connection changed during refresh. Please reconnect.");
        writePrivateSetting("chatgpt-account", next, userId);
        return next.access_token;
      })().finally(() => {
        refreshes.delete(refreshKey);
      }),
    );
  return refreshes.get(refreshKey);
}

export function disconnectOAuth(userId = "1") {
  getDatabase()
    .prepare("DELETE FROM agent_settings WHERE id=?")
    .run(userId === "1" ? "chatgpt-account" : "user:" + userId + ":chatgpt-account");
}

export function startLoopbackCallback() {
  const server = http.createServer(async (req, res) => {
    res.setHeader("Cache-Control", "no-store");
    res.setHeader("Content-Type", "text/plain; charset=utf-8");
    res.setHeader("Referrer-Policy", "no-referrer");
    try {
      const url = new URL(req.url, "http://127.0.0.1:1455");
      if (url.pathname !== "/auth/callback") {
        res.statusCode = 404;
        return res.end("Not found");
      }
      const account = await completeOAuth(url.toString());
      res.end("ChatGPT 授权已连接。请返回稿间网页继续对话。");
    } catch (error) {
      res.statusCode = 400;
      res.end(error.message);
    }
  });
  server.on("error", (error) =>
    console.error("OAuth callback listener:", error.code),
  );
  server.listen(
    Number(process.env.OAUTH_CALLBACK_PORT || 1455),
    process.env.OAUTH_CALLBACK_HOST || "0.0.0.0",
  );
  return server;
}
