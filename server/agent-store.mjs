import fs from "node:fs";
import path from "node:path";
import { randomBytes, createCipheriv, createDecipheriv } from "node:crypto";
import { getDatabase, dataDir } from "./database.mjs";
import { publishAgentEvent, publicAgentMessage } from "./agent-events.mjs";
import { agentAnnotationView, requireWorkspace } from "./collaboration.mjs";

function encryptionKey() {
  const filename = path.join(dataDir, "agent-secret.key");
  fs.mkdirSync(dataDir, { recursive: true, mode: 0o700 });
  if (!fs.existsSync(filename)) {
    try {
      fs.writeFileSync(filename, randomBytes(32), { mode: 0o600, flag: "wx" });
    } catch (error) {
      if (error.code !== "EEXIST") throw error;
    }
  }
  return fs.readFileSync(filename);
}

export function seal(value) {
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", encryptionKey(), iv);
  const body = Buffer.concat([
    cipher.update(JSON.stringify(value)),
    cipher.final(),
  ]);
  return JSON.stringify({
    iv: iv.toString("base64"),
    tag: cipher.getAuthTag().toString("base64"),
    body: body.toString("base64"),
  });
}

export function unseal(value) {
  const data = JSON.parse(value);
  const decipher = createDecipheriv(
    "aes-256-gcm",
    encryptionKey(),
    Buffer.from(data.iv, "base64"),
  );
  decipher.setAuthTag(Buffer.from(data.tag, "base64"));
  return JSON.parse(
    Buffer.concat([
      decipher.update(Buffer.from(data.body, "base64")),
      decipher.final(),
    ]).toString(),
  );
}

function settingId(id, userId = "1") {
  return userId === "1" ? id : "user:" + userId + ":" + id;
}

export function readPrivateSetting(id, userId = "1") {
  const row = getDatabase()
    .prepare("SELECT payload FROM agent_settings WHERE id=?")
    .get(settingId(id, userId));
  return row ? unseal(row.payload) : null;
}

export function writePrivateSetting(id, value, userId = "1") {
  getDatabase()
    .prepare(
      "INSERT INTO agent_settings (id,payload) VALUES (?,?) ON CONFLICT(id) DO UPDATE SET payload=excluded.payload",
    )
    .run(settingId(id, userId), seal(value));
}

export function agentConfig(userId = "1") {
  const config = {
    provider: "api",
    baseUrl: "https://api.openai.com/v1",
    protocol: "responses",
    model: "",
    models: [],
    titleModel: "",
    apiKey: "",
    proxyUrl: "",
    oauthMode: "registered",
    clientId: "",
    clientSecret: "",
    redirectUri: "",
    instructions: "",
    ...readPrivateSetting("config", userId),
  };
  config.models = Array.isArray(config.models) ? config.models : [];
  if (config.model && !config.models.includes(config.model)) config.models = [config.model, ...config.models];
  return config;
}

export function publicConfig(userId = "1") {
  const config = agentConfig(userId);
  const account = readPrivateSetting("chatgpt-account", userId);
  const { apiKey, clientSecret, proxyUrl, ...visible } = config;
  return {
    ...visible,
    hasApiKey: !!apiKey,
    hasProxy: !!(proxyUrl || process.env.AGENT_PROXY_URL || process.env.HTTPS_PROXY || process.env.HTTP_PROXY || process.env.https_proxy || process.env.http_proxy),
    proxySource: proxyUrl ? "custom" : (process.env.AGENT_PROXY_URL || process.env.HTTPS_PROXY || process.env.HTTP_PROXY || process.env.https_proxy || process.env.http_proxy) ? "server" : "none",
    hasClientSecret: !!clientSecret,
    account: account
      ? {
          email: account.email,
          subject: account.subject,
          clientId: account.client_id,
          scopes: account.scopes,
          expiresAt: account.expires_at,
          planEnabled: account.scopes.includes("chatgpt.tokens.use.direct"),
        }
      : null,
  };
}

export function saveAgentConfig(input, userId = "1") {
  const config = agentConfig(userId);
  for (const key of [
    "provider",
    "baseUrl",
    "protocol",
    "model",
    "titleModel",
    "oauthMode",
    "clientId",
    "redirectUri",
    "instructions",
  ]) {
    if (input[key] !== undefined) {
      if (
        typeof input[key] !== "string" ||
        input[key].length > (key === "instructions" ? 8000 : 2000)
      )
        throw new Error("配置字段格式无效");
      config[key] = input[key].trim();
    }
  }
  if (input.models !== undefined) {
    if (!Array.isArray(input.models) || input.models.length > 100)
      throw new Error("最多配置 100 个模型");
    config.models = [...new Set(input.models.map(model => modelName(model)))];
  }
  if (config.model && !config.models.includes(config.model)) config.models.unshift(modelName(config.model));
  if (config.titleModel) modelName(config.titleModel);
  if (
    !["api", "chatgpt"].includes(config.provider) ||
    !["responses", "chat-completions"].includes(config.protocol) ||
    !["registered", "opensource"].includes(config.oauthMode)
  )
    throw new Error("连接方式无效");
  const url = new URL(config.baseUrl);
  if (
    !["https:", "http:"].includes(url.protocol) ||
    url.username ||
    url.password ||
    url.search ||
    url.hash
  )
    throw new Error("请输入有效的兼容 API 基础地址");
  config.baseUrl = url
    .toString()
    .replace(/\/$/, "")
    .replace(/\/(responses|chat\/completions)$/, "");
  for (const key of ["apiKey", "clientSecret", "proxyUrl"]) {
    if (input[key] !== undefined && input[key] !== "") {
      if (typeof input[key] !== "string" || input[key].length > 16000)
        throw new Error("密钥格式无效");
      config[key] = input[key].trim();
    }
  }
  if (config.proxyUrl) {
    const proxy = new URL(config.proxyUrl);
    if (
      !["http:", "https:"].includes(proxy.protocol) ||
      proxy.search ||
      proxy.hash
    )
      throw new Error("请填写 HTTP(S) 出站代理地址");
  }
  if (input.clearProxy) config.proxyUrl = "";
  if (input.clearApiKey) config.apiKey = "";
  writePrivateSetting("config", config, userId);
  return publicConfig(userId);
}

export function modelName(model, allowEmpty = false) {
  if (typeof model !== "string" || (!allowEmpty && !model.trim()) || model.trim().length > 200 || /[\r\n\x00-\x1f]/.test(model))
    throw Object.assign(new Error("模型名称需为 1–200 个字符"), { status: 400 });
  return model.trim();
}

export function createAgentSession(manuscriptId, workspaceId = "main", model = "", userId = "1") {
  model = modelName(model, true);
  const view = agentAnnotationView(requireWorkspace(userId, workspaceId, "agent"));
  const id = crypto.randomUUID();
  const stamp = new Date().toISOString();
  getDatabase()
    .prepare(
      "INSERT INTO agent_sessions (id,title,manuscript_id,created_at,updated_at,workspace_id,model,user_id,annotation_view) VALUES (?,?,?,?,?,?,?,?,?)",
    )
    .run(id, "新的会话", manuscriptId, stamp, stamp, workspaceId, model, userId, view);
  return id;
}

export function sessions(workspaceId = "main", userId = "1") {
  const view = agentAnnotationView(requireWorkspace(userId, workspaceId, "agent"));
  return getDatabase()
    .prepare(
      `SELECT id,title,model,manuscript_id,created_at,updated_at,run_id,workspace_id,user_id,
        (SELECT m.id FROM agent_messages m WHERE m.session_id=agent_sessions.id AND m.role='assistant'
          AND COALESCE(json_extract(m.payload,'$.streaming'),0)=0
          AND COALESCE(json_extract(m.payload,'$.interrupted'),0)=0
          AND trim(COALESCE(json_extract(m.payload,'$.text'),''))<>''
          ORDER BY m.rowid DESC LIMIT 1) AS latest_reply_id
        FROM agent_sessions WHERE workspace_id=? AND user_id=? AND annotation_view=? AND deleted_at IS NULL ORDER BY updated_at DESC LIMIT 100`,
    )
    .all(workspaceId, userId, view);
}

export function session(id, workspaceId, includeDeleted = false, userId = "1") {
  const value = getDatabase()
    .prepare("SELECT * FROM agent_sessions WHERE id=?")
    .get(id);
  // Tool results kept in a conversation can contain annotation text and attribution.
  const view = workspaceId ? agentAnnotationView(requireWorkspace(userId, workspaceId, "agent")) : undefined;
  if (!value || (!includeDeleted && value.deleted_at) ||
      (workspaceId && (value.workspace_id !== workspaceId || value.annotation_view !== view)) || value.user_id !== userId)
    throw Object.assign(new Error("会话不存在于此工作区"), { status: 404 });
  return value;
}

export function renameAgentSession(id, title, baseTitle, workspaceId, userId = "1") {
  session(id, workspaceId, false, userId);
  if (typeof title !== "string" || !title.trim() || title.trim().length > 120 || typeof baseTitle !== "string")
    throw Object.assign(new Error("会话名称需为 1–120 个字符"), { status: 400 });
  const result = getDatabase().prepare("UPDATE agent_sessions SET title=?,title_source='manual',updated_at=? WHERE id=? AND deleted_at IS NULL AND (title=? OR title=?)")
    .run(title.trim(), new Date().toISOString(), id, baseTitle, title.trim());
  if (!result.changes) throw Object.assign(new Error("会话名称已更新，请重新读取后修改"), { status: 409 });
  notifyAgentSession(id);
  return session(id, workspaceId, false, userId);
}

export function deleteAgentSession(id, workspaceId, userId = "1") {
  session(id, workspaceId, false, userId);
  const result = getDatabase().prepare("UPDATE agent_sessions SET deleted_at=? WHERE id=? AND run_id IS NULL AND deleted_at IS NULL")
    .run(new Date().toISOString(), id);
  if (!result.changes) throw Object.assign(new Error("请先停止此会话的当前任务，再删除会话"), { status: 409 });
  notifyAgentSession(id);
}

export function restoreAgentSession(id, workspaceId, userId = "1") {
  session(id, workspaceId, true, userId);
  getDatabase().prepare("UPDATE agent_sessions SET deleted_at=NULL WHERE id=?").run(id);
  notifyAgentSession(id);
  return session(id, workspaceId, false, userId);
}

export function setSessionModel(id, model, workspaceId, userId = "1") {
  session(id, workspaceId, false, userId);
  const result = getDatabase().prepare("UPDATE agent_sessions SET model=? WHERE id=? AND run_id IS NULL AND deleted_at IS NULL")
    .run(modelName(model, true), id);
  if (!result.changes) throw Object.assign(new Error("请等待当前回复完成后切换模型"), { status: 409 });
  notifyAgentSession(id);
  return session(id, workspaceId, false, userId);
}

export function messages(id) {
  return getDatabase()
    .prepare(
      "SELECT id,role,payload,created_at FROM agent_messages WHERE session_id=? ORDER BY rowid",
    )
    .all(id)
    .map((row) => ({
      id: row.id,
      role: row.role,
      ...JSON.parse(row.payload),
      createdAt: row.created_at,
    }));
}

export function addMessage(sessionId, role, payload) {
  const id = crypto.randomUUID();
  const stamp = new Date().toISOString();
  getDatabase()
    .prepare(
      "INSERT INTO agent_messages (id,session_id,role,payload,created_at) VALUES (?,?,?,?,?)",
    )
    .run(id, sessionId, role, JSON.stringify(payload), stamp);
  getDatabase()
    .prepare("UPDATE agent_sessions SET updated_at=? WHERE id=?")
    .run(stamp, sessionId);
  notifyMessage(id);
  notifyAgentSession(sessionId);
  return id;
}

export function updateMessage(id, payload) {
  getDatabase()
    .prepare("UPDATE agent_messages SET payload=? WHERE id=?")
    .run(JSON.stringify(payload), id);
  notifyMessage(id);
}

export function notifyAgentSession(id) {
  queueMicrotask(() => {
    const value = getDatabase().prepare('SELECT * FROM agent_sessions WHERE id=?').get(id);
    if (value) publishAgentEvent(id, { type: 'session', session: value });
  });
}

function notifyMessage(id) {
  // Read after the caller commits; rolled-back messages must never reach viewers.
  queueMicrotask(() => {
    const row = getDatabase().prepare('SELECT * FROM agent_messages WHERE id=?').get(id);
    if (row) publishAgentEvent(row.session_id, { type: 'message', message: publicAgentMessage({
      id: row.id, role: row.role, ...JSON.parse(row.payload), createdAt: row.created_at,
    }) });
  });
}

export function recoverAgentRuns() {
  const running = getDatabase()
    .prepare("SELECT id FROM agent_sessions WHERE run_id IS NOT NULL")
    .all();
  for (const item of running) {
    finishStreamingMessages(item.id);
    addMessage(item.id, "error", {
      text: "服务重启使上一轮对话中断。已完成的文稿修改和工具记录已保留，请继续发送消息。",
    });
  }
  getDatabase()
    .prepare("UPDATE agent_sessions SET run_id=NULL,run_started_at=NULL")
    .run();
}

export function finishStreamingMessages(sessionId) {
  for (const item of messages(sessionId)) {
    if (item.streaming)
      updateMessage(item.id, {
        text: item.text,
        streaming: false,
        interrupted: true,
      });
  }
}
