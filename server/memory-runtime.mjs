import { getDatabase } from './database.mjs';
import { agentConfig, publicConfig, readPrivateSetting } from './agent-store.mjs';
import { requireWorkspace } from './collaboration.mjs';
import { chatGPTAccessToken } from './oauth.mjs';
import { remoteFetch } from './network.mjs';
import { consumeChat, consumeResponses } from './model-stream.mjs';
import { MEMORY_RULES_VERSION, memoryFiles, prepareMemorySummary, updateMemory, recoverMemoryFiles, discoverMemoryJobs } from './memory-store.mjs';

const summaryInputLimit = 280000;
const summaryBatchSourceLimit = 30000;

export function memoryConnection(userId) {
  const config = publicConfig(userId);
  return { ready: config.provider === 'chatgpt' ? !!config.account : config.hasApiKey,
    models: config.models, default_model: config.model };
}
function safeError(error, userId) {
  const config = agentConfig(userId), account = readPrivateSetting('chatgpt-account', userId);
  let message = error.name === 'AbortError' || error.name === 'TimeoutError' ? '总结已停止或超时，未完成的批注不会标记为已总结。' : String(error.message || '记忆总结失败');
  for (const secret of [config.apiKey, config.clientSecret, config.proxyUrl, account?.access_token, account?.refresh_token]) if (secret) message = message.replaceAll(secret, '[已隐藏]');
  return message.slice(0, 500);
}
async function requestSummary(job, batch, context, signal) {
  const config = agentConfig(job.user_id), model = job.model || config.model;
  if (!model) throw new Error('请在自动沉淀中选择模型，或先设置默认模型');
  const official = config.provider === 'chatgpt', key = official ? await chatGPTAccessToken(job.user_id) : config.apiKey;
  if (!key) throw new Error('尚未配置内置 API 或登录模型账号，可通过 MCP / skill 提交总结');
  const instructions = batch.instructions + '\n已有主题正文已随资料提供，无需调用工具；只输出 JSON。';
  const chat = !official && config.protocol === 'chat-completions';
  const response = await remoteFetch((official ? 'https://api.openai.com/v1' : config.baseUrl) + (chat ? '/chat/completions' : '/responses'), {
    method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + key }, signal,
    body: JSON.stringify(chat ? { model, messages: [{ role: 'system', content: instructions }, { role: 'user', content: context }], stream: true }
      : { model, instructions, input: context, stream: true, store: false }),
  }, job.user_id);
  if (!response.ok) { await response.body?.cancel(); throw new Error('模型服务返回 HTTP ' + response.status + '，请检查模型连接或额度后重试'); }
  const result = chat ? (await consumeChat(response, () => {}, () => {})).content : (await consumeResponses(response, () => {}, () => {})).text;
  if (typeof result !== 'string') throw new Error('模型没有返回可保存的记忆');
  try {
    const value = JSON.parse(result.trim().replace(/^```(?:json)?\s*\n?/, '').replace(/\n?```$/, ''));
    if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error();
    return value;
  } catch { throw new Error('模型未返回有效的记忆 JSON，批注尚未标记，可重试或使用外部 Agent'); }
}

function discoverVersions() {
  const db = getDatabase();
  discoverMemoryJobs();
  db.prepare("UPDATE workspace_memory_jobs SET status='queued',lease_until=0 WHERE status='running' AND lease_until<?").run(Date.now());
}
function claimJob() {
  const db = getDatabase();
  db.exec('BEGIN IMMEDIATE');
  try {
    const candidates = db.prepare(`SELECT j.* FROM workspace_memory_jobs j
      LEFT JOIN workspace_memory_settings s ON s.workspace_id=j.workspace_id
      LEFT JOIN checkpoints c ON c.workspace_id=j.workspace_id AND c.id=j.version_id
      WHERE j.status IN ('queued','running','failed') AND (j.automatic=0 OR s.enabled=1)
      ORDER BY CASE WHEN j.version_id='current' THEN 1 ELSE 0 END,julianday(c.created_at),c.rowid,j.created_at,j.id`).all();
    const readiness = new Map(), visited = new Set();
    const job = candidates.find(candidate => {
      if (visited.has(candidate.workspace_id)) return false;
      visited.add(candidate.workspace_id);
      // A failed older version blocks newer versions until retried. Skipping it
      // would let a later retry overwrite newer editorial preferences.
      if (candidate.status !== 'queued') return false;
      if (!readiness.has(candidate.user_id)) readiness.set(candidate.user_id, memoryConnection(candidate.user_id).ready);
      return readiness.get(candidate.user_id);
    });
    if (job) {
      if (job.automatic) {
        const setting = db.prepare('SELECT * FROM workspace_memory_settings WHERE workspace_id=?').get(job.workspace_id);
        job.model = setting.model; job.user_id = setting.user_id;
      }
      db.prepare("UPDATE workspace_memory_jobs SET status='running',user_id=?,model=?,lease_until=?,error=NULL,updated_at=? WHERE id=? AND status='queued'")
        .run(job.user_id, job.model, Date.now() + 180000, new Date().toISOString(), job.id);
    }
    db.exec('COMMIT'); return job;
  } catch (error) { db.exec('ROLLBACK'); throw error; }
}
export function startMemoryWorker(interval = 3000, requestTimeoutMs = 120000) {
  let active = null, stopped = false, ticking = false;
  const batchSizes = new Map();
  try { recoverMemoryFiles(); } catch { console.error('Memory file recovery will retry on read'); }
  async function tick() {
    if (stopped || ticking) return;
    if (active) {
      if (active.job.automatic && !getDatabase().prepare('SELECT enabled FROM workspace_memory_settings WHERE workspace_id=?').get(active.job.workspace_id)?.enabled) active.controller.abort();
      return;
    }
    ticking = true;
    try {
      discoverVersions();
      const job = claimJob(); if (!job) return;
      const controller = new AbortController(); active = { job, controller }; ticking = false;
      const deadline = AbortSignal.timeout(requestTimeoutMs);
      const signal = AbortSignal.any([controller.signal, deadline]);
      let batch;
      try {
        requireWorkspace(job.user_id, job.workspace_id, job.automatic ? 'owner' : 'edit');
        const earlier = getDatabase().prepare('SELECT processed_sources FROM workspace_memory_jobs WHERE workspace_id=? AND queue_id=?').all(job.workspace_id, job.queue_id);
        const excluded = [...new Set(earlier.flatMap(row => JSON.parse(row.processed_sources)))];
        const workspace = getDatabase().prepare('SELECT name FROM workspaces WHERE id=?').get(job.workspace_id);
        const context = {
          workspace_name: workspace.name,
          existing_memories: memoryFiles(job.workspace_id).map(({ filename, title, description, content }) => ({ filename, title, description, content })),
          sources: [],
          rules_version: MEMORY_RULES_VERSION,
        };
        const sourceBudget = Math.min(summaryBatchSourceLimit, summaryInputLimit - JSON.stringify(context).length);
        batch = prepareMemorySummary(job.workspace_id, job.user_id, {
          version_ids: [job.version_id], include_summarized: !!job.force, max_comments: batchSizes.get(job.id),
        }, excluded, job.id, sourceBudget);
        let status = 'done';
        if (batch.batch_id) {
          const input = JSON.stringify({ ...context, sources: batch.sources });
          if (input.length > summaryInputLimit) throw new Error(sourceBudget <= 0
            ? '已有记忆正文超过单次总结容量，请精简主题正文后重试。'
            : `批注 ${batch.sources[0].annotation_number} 与已有记忆正文超过单次总结容量。`);
          const result = await requestSummary(job, batch, input, signal);
          signal.throwIfAborted();
          updateMemory(job.workspace_id, job.user_id, { ...result, expected_memory_revision: batch.revision, batch_id: batch.batch_id }, job.id);
          if (batch.remaining) status = 'queued';
        }
        if (status === 'done') batchSizes.delete(job.id);
        getDatabase().prepare('UPDATE workspace_memory_jobs SET status=?,lease_until=0,error=NULL,updated_at=? WHERE id=?').run(status, new Date().toISOString(), job.id);
      } catch (error) {
        const paused = stopped || (job.automatic && !getDatabase().prepare('SELECT enabled FROM workspace_memory_settings WHERE workspace_id=?').get(job.workspace_id)?.enabled);
        const retrySmaller = !paused && !controller.signal.aborted && deadline.aborted && batch?.sources.length > 1;
        if (retrySmaller) batchSizes.set(job.id, Math.floor(batch.sources.length / 2));
        else batchSizes.delete(job.id);
        const requeue = paused || retrySmaller;
        getDatabase().prepare('UPDATE workspace_memory_jobs SET status=?,lease_until=0,error=?,updated_at=? WHERE id=?')
          .run(requeue ? 'queued' : 'failed', requeue ? null : safeError(error, job.user_id), new Date().toISOString(), job.id);
      } finally { active = null; }
    } catch { console.error('Memory worker could not claim a summary'); }
    finally { ticking = false; }
  }
  const timer = setInterval(() => void tick(), interval); timer.unref();
  void tick();
  return () => { stopped = true; clearInterval(timer); active?.controller.abort(); };
}
