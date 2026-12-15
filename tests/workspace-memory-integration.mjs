// All writes and model calls use disposable data and a local fake provider.
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, readFileSync, existsSync, readdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createHash, randomUUID } from 'node:crypto';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { createServer } from 'node:http';
import { DatabaseSync } from 'node:sqlite';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';

const data = mkdtempSync(join(tmpdir(), 'gaojian-memory-'));
async function listen(server) { server.listen(0, '127.0.0.1'); await once(server, 'listening'); return 'http://127.0.0.1:' + server.address().port; }
const reserved = createServer(), base = await listen(reserved); await new Promise(resolve => reserved.close(resolve));
const password = 'MemoryIntegration2026', modelRequests = [], clients = [], checks = [];
let modelFailure = false, holdModel = false, heldResponse, heldInput, heldContext, service, logs = '', db;
function modelReply(input, context, res) {
  const grouped = new Map(), ignored_sources = [];
  for (const note of context.sources) {
    if (note.origin === 'ai' && !note.completed || /一次性|没有可复用/.test(note.body)) { ignored_sources.push(note.source_id); continue; }
    const chronology = /^ORDER_/.test(note.body);
    const filename = chronology ? 'chronology.md' : /缩写/.test(note.body) ? 'abbreviations.md' : 'training-scope.md';
    const old = context.existing_memories.find(file => file.filename === filename);
    const file = grouped.get(filename) || { filename, title: filename === 'abbreviations.md' ? '缩写首次引入' : '训练与推理范围', description: filename === 'abbreviations.md' ? '统一缩写首次出现与后续复用的写法。' : '明确仅训练模块的作用范围。', content: old?.content || (filename === 'abbreviations.md' ? '首次出现缩写时先写出全称，后续沿用缩写。' : '仅训练使用的机制应明确说明推理时停用。'), source_ids: [] };
    if (chronology) { file.title = 'Specific editing preference'; file.description = 'The current author preference.'; file.content = note.body; }
    file.source_ids.push(note.source_id); grouped.set(filename, file);
  }
  for (const file of grouped.values()) {
    const refs = [...new Set([...file.content.matchAll(/\[(R\d+)\]\(#memory-\1\)/g)].map(match => match[1]).concat(file.source_ids))];
    file.content = file.content.replace(/\[R\d+\]\(#memory-R\d+\)/g, '').trim() + ' ' + refs.map(id => `[${id}](#memory-${id})`).join('');
  }
  const output = modelFailure ? 'not valid JSON' : JSON.stringify({ files: [...grouped.values()], ignored_sources, delete_files: [] });
  res.setHeader('Content-Type', 'application/json');
  res.end(JSON.stringify(input.messages ? { choices: [{ finish_reason: 'stop', message: { role: 'assistant', content: output } }] } : { status: 'completed', output_text: output, output: [] }));
}
function releaseHeld() {
  const response = heldResponse; heldResponse = null;
  modelReply(heldInput, heldContext, response);
}
const modelServer = createServer(async (req, res) => {
  let body = ''; for await (const chunk of req) body += chunk;
  const input = JSON.parse(body), context = JSON.parse(input.messages?.at(-1)?.content || input.input);
  modelRequests.push({ input, context, auth: req.headers.authorization });
  if (holdModel) { heldResponse = res; heldInput = input; heldContext = context; return; }
  modelReply(input, context, res);
});
const modelBase = await listen(modelServer);
const env = { ...process.env, NODE_ENV: 'production', APP_ORIGIN: base, DATA_DIR: data, PORT: new URL(base).port, INITIAL_USERNAME: 'memory_owner', INITIAL_PASSWORD: password, AGENT_PROXY_URL: '', HTTPS_PROXY: '', HTTP_PROXY: '', https_proxy: '', http_proxy: '' };
async function start() {
  logs = ''; service = spawn(process.execPath, ['server/index.mjs'], { env, stdio: ['ignore', 'pipe', 'pipe'] });
  for (const stream of [service.stdout, service.stderr]) stream.on('data', value => logs = (logs + value).slice(-8000));
  for (let i = 0; i < 300; i++) {
    if (service.exitCode !== null) throw Error(logs);
    try { if ((await fetch(base + '/healthz')).ok) return; } catch {}
    await new Promise(resolve => setTimeout(resolve, 100));
  }
  throw Error(logs);
}
async function stop() { if (service?.exitCode === null) { const ended = once(service, 'exit'); service.kill('SIGTERM'); await ended; } }
function browser() {
  let cookie = '';
  return { async request(path, method = 'GET', input, origin = base) {
    const form = input instanceof FormData;
    const response = await fetch(base + path, { method, headers: { ...(cookie ? { Cookie: cookie } : {}), ...(method !== 'GET' ? { Origin: origin } : {}), ...(!form && input !== undefined ? { 'Content-Type': 'application/json' } : {}) }, ...(input !== undefined ? { body: form ? input : JSON.stringify(input) } : {}) });
    if (response.headers.has('set-cookie')) cookie = response.headers.get('set-cookie').split(';')[0];
    return { status: response.status, value: await response.json() };
  } };
}
async function ok(who, path, method = 'GET', input) { const result = await who.request(path, method, input); assert([200, 201].includes(result.status), JSON.stringify(result)); return result.value; }
async function connect(token) {
  const client = new Client({ name: 'memory-integration', version: '1' });
  await client.connect(new StreamableHTTPClientTransport(new URL(base + '/mcp'), { requestInit: { headers: { Authorization: 'Bearer ' + token } } }));
  clients.push(client); return client;
}
async function call(client, name, args, error = false) {
  const result = await client.callTool({ name, arguments: args });
  assert.equal(!!result.isError, error, JSON.stringify(result));
  return result.structuredContent.data;
}
async function until(check, label, seconds = 30) {
  const until = Date.now() + seconds * 1000;
  while (Date.now() < until) { const value = await check(); if (value) return value; await new Promise(resolve => setTimeout(resolve, 150)); }
  throw Error('Timed out: ' + label + '\n' + logs);
}
try {
  await start(); db = new DatabaseSync(join(data, 'pimaf.sqlite'));
  const owner = browser(), guest = browser(), outsider = browser();
  await ok(owner, '/api/auth/login', 'POST', { username: 'memory_owner', password });
  const workspace = (await ok(owner, '/api/workspaces', 'POST', { id: randomUUID(), name: 'Editing lab' })).workspace.id;
  const other = (await ok(owner, '/api/workspaces', 'POST', { id: randomUUID(), name: 'Other lab' })).workspace.id;
  const endpoint = '/api/memory?workspace=' + workspace;
  const appearance = { theme: 'system', lightBackground: 'warm', darkBackground: 'slate', foreground: 'cool' };
  await ok(owner, '/api/preferences?workspace=' + workspace, 'POST', appearance);
  assert.deepEqual((await ok(owner, '/api/preferences?workspace=' + workspace)).appearance, appearance);
  const form = new FormData(); form.set('file', new File([String.raw`\documentclass{article}
\title{Generic collaboration specimen}\author{Researcher}
\begin{document}\maketitle\section{Overview}
A paragraph for checking reusable editorial preferences.
\end{document}`], 'main.tex')); form.set('revision', '0');
  await ok(owner, '/api/import?workspace=' + workspace, 'POST', form);
  const key = await ok(owner, '/api/auth/tokens', 'POST', { name: 'Memory scoped key', currentPassword: password, workspaceIds: [workspace] });
  const agent = await connect(key.token), toolArgs = { workspace_name: 'Editing lab' };
  const toolList = (await agent.listTools()).tools;
  for (const name of ['read_workspace_memory', 'summarize_workspace_memory', 'update_workspace_memory']) {
    const tool = toolList.find(tool => tool.name === name); assert(tool); assert(tool.inputSchema.required.includes('workspace_name')); assert(!tool.inputSchema.properties.workspace_id);
  }
  assert.equal((await call(agent, 'read_workspace_memory', {}, true)).status, 400);
  assert.equal((await call(agent, 'read_workspace_memory', { workspace_name: workspace }, true)).status, 404);
  assert.equal((await call(agent, 'read_workspace_memory', { workspace_name: 'Other lab' }, true)).status, 403);
  assert.equal((await outsider.request(endpoint)).status, 401);
  const empty = await call(agent, 'read_workspace_memory', toolArgs); assert.equal(empty.index, ''); assert.equal(empty.revision, 0);
  assert.equal((await ok(owner, endpoint)).settings.enabled, false);
  checks.push('memory tools require workspace names, enforce key scopes and start with isolated empty indexes and auto-summary off');

  let manuscript = await call(agent, 'read_manuscript', { workspace_id: workspace, full: true });
  const block = manuscript.blocks.find(block => block.type === 'paragraph');
  async function human(body) {
    const comment = { id: randomUUID(), blockId: block.id, lang: 'en', quote: '', body };
    const doc = await call(agent, 'read_manuscript', { workspace_id: workspace });
    await ok(owner, '/api/action?workspace=' + workspace, 'POST', { id: randomUUID(), kind: 'comment', expectedRevision: doc.revision, comment });
    return comment.id;
  }
  async function ai(body, complete) {
    const doc = await call(agent, 'read_manuscript', { workspace_id: workspace });
    const added = await call(agent, 'add_annotation', { workspace_id: workspace, block_id: block.id, language: 'en', quote: '', body, model_provider: 'Gemini', expected_revision: doc.revision });
    if (complete) await call(agent, 'resolve_annotation', { workspace_id: workspace, comment_id: added.comment_id, resolution: '已核对并明确训练与推理阶段的作用范围。', model_provider: 'Gemini', expected_revision: added.revision });
    return added.comment_id;
  }
  async function retain(label) {
    const doc = await call(agent, 'read_manuscript', { workspace_id: workspace });
    return (await call(agent, 'retain_version', { workspace_id: workspace, label, expected_revision: doc.revision })).checkpoint.id;
  }
  const humanId = await human('缩写在首次出现时写出全称，后续只保留缩写。');
  const accepted = await ai('训练阶段的模块须明确说明推理时停用。', true);
  await ai('未经作者确认的临时建议，不要当作既定修改偏好。', false);
  await human('这是一次性标点纠错，没有可复用规则。');
  const v1 = await retain('Editorial review one'), v2 = await retain('Unchanged annotations');
  const historyBefore = db.prepare('SELECT id,payload FROM checkpoints WHERE workspace_id=? ORDER BY id').all(workspace);
  const prepare = await call(agent, 'summarize_workspace_memory', toolArgs);
  assert.equal(prepare.sources.length, 4); assert(prepare.sources.every(source => source.versions.includes(v1) && source.versions.includes(v2)));
  assert(prepare.sources.some(source => source.comment_id === accepted && source.completed && source.resolution.includes('已核对')));
  assert(prepare.sources.some(source => source.origin === 'human')); assert(prepare.sources.some(source => source.origin === 'ai' && !source.completed));
  assert.equal(db.prepare('SELECT count(*) AS n FROM workspace_memory_sources').get().n, 0);
  assert.equal(modelRequests.length, 0); assert((await ok(owner, endpoint)).versions.find(version => version.id === v1).pending === 4);
  checks.push('external preparation needs no API/login, includes human/AI and completed results, deduplicates repeated versions and never marks on prepare');

  const selected = prepare.sources.filter(source => source.comment_id === humanId || source.comment_id === accepted);
  const files = selected.map(source => ({ filename: source.comment_id === humanId ? 'abbreviations.md' : 'training-scope.md', title: source.comment_id === humanId ? '缩写首次引入' : '训练与推理范围', description: source.comment_id === humanId ? '统一缩写首次出现与后续复用的写法。' : '明确训练模块的适用阶段。', content: source.comment_id === humanId ? '仅在首次出现时给出全称，后续保持缩写一致。' : '仅训练使用的机制要说明推理时停用。', source_ids: [source.source_id] }));
  for (const file of files) file.content += ' ' + file.source_ids.map(id => `[${id}](#memory-${id})`).join('');
  const input = { ...toolArgs, expected_memory_revision: prepare.revision, batch_id: prepare.batch_id, files, ignored_sources: prepare.sources.filter(source => !selected.includes(source)).map(source => source.source_id) };
  const docRevision = (await call(agent, 'read_manuscript', { workspace_id: workspace })).revision;
  assert.equal((await call(agent, 'update_workspace_memory', { ...input, ignored_sources: [] }, true)).status, 400);
  assert.equal(db.prepare('SELECT count(*) AS n FROM workspace_memory_sources').get().n, 0);
  assert.equal((await call(agent, 'update_workspace_memory', { ...input, files: [{ ...files[0], filename: '../escape.md' }] }, true)).status, 400);
  const written = await call(agent, 'update_workspace_memory', input); assert.equal(written.summarized_comments, 4); assert.equal(written.revision, 1);
  assert.equal((await call(agent, 'read_manuscript', { workspace_id: workspace })).revision, docRevision);
  assert.deepEqual(db.prepare('SELECT id,payload FROM checkpoints WHERE workspace_id=? ORDER BY id').all(workspace), historyBefore);
  const indexReply = await agent.callTool({ name: 'read_workspace_memory', arguments: toolArgs });
  assert.match(indexReply.content[0].text, /\[缩写首次引入\]\(abbreviations.md\)：/); assert(!indexReply.content[0].text.includes(files[0].content));
  const body = await call(agent, 'read_workspace_memory', { ...toolArgs, filename: 'abbreviations.md' }); assert.equal(body.content, files[0].content);
  assert.equal((await ok(owner, endpoint + '&filename=training-scope.md')).content, files[1].content);
  const status = await ok(owner, endpoint); assert(status.versions.every(version => version.pending === 0));
  assert.equal((await call(agent, 'summarize_workspace_memory', toolArgs)).batch_id, null);
  assert.equal((await call(agent, 'update_workspace_memory', input, true)).status, 409);
  const folder = join(data, 'memories', createHash('sha256').update(workspace).digest('hex'));
  assert.equal(readFileSync(join(folder, 'abbreviations.md'), 'utf8'), files[0].content); assert.equal(readdirSync(folder).filter(name => name.endsWith('.md')).length, 3);
  const citation = await call(agent, 'read_workspace_memory', { ...toolArgs, reference_id: selected[1].source_id });
  assert.equal(citation.resolution, selected[1].resolution); assert.equal(citation.body, selected[1].body); assert.match(citation.annotation_number, /^C\d+/); assert(citation.version_refs.every(version => /^V\d+/.test(version.number)));
  assert.equal((await ok(owner, endpoint + '&reference_id=' + selected[1].source_id)).resolution, citation.resolution);
  checks.push('atomic commits require every source, return index before bodies, create separate Markdown files and preserve manuscript/history');

  db.prepare('INSERT INTO workspace_memory_references(workspace_id,number,comment_id,fingerprint,payload,created_at) VALUES(?,1,?,?,?,?)').run(other, 'private-note', 'private-fingerprint', JSON.stringify({ annotation_number: 'C001', body: 'UNRELATED_PRIVATE_MARKER', resolution: 'Keep this private rule in its own workspace.', version_refs: [] }), new Date().toISOString());
  await ok(owner, '/api/memory?workspace=' + other, 'POST', { operation: 'update', expected_memory_revision: 0, files: [{ filename: 'private.md', title: 'Private rule', description: 'Unrelated workspace marker.', content: 'UNRELATED_PRIVATE_MARKER [R001](#memory-R001)' }] });
  await ok(guest, '/api/auth/register', 'POST', { username: 'memory_guest', password });
  const invitation = await ok(owner, '/api/shares?workspace=' + workspace, 'POST', {
    canViewEarlierAnnotations: true, canUseAgent: true, canViewAiContributions: true,
  });
  await ok(guest, '/api/shares/accept', 'POST', { token: invitation.token });
  const guestId = (await ok(guest, '/api/auth/session')).id;
  const guestKey = await ok(guest, '/api/auth/tokens', 'POST', { name: 'Guest memory', currentPassword: password, workspaceIds: [workspace] });
  const guestAgent = await connect(guestKey.token);
  assert.equal((await call(guestAgent, 'read_workspace_memory', toolArgs)).files.length, 2);
  assert.equal((await call(guestAgent, 'summarize_workspace_memory', toolArgs, true)).status, 403);
  assert.equal((await call(guestAgent, 'update_workspace_memory', { ...toolArgs, expected_memory_revision: 1, files: [] }, true)).status, 403);
  assert.equal((await guest.request(endpoint, 'POST', { operation: 'settings', enabled: true, model: 'model' })).status, 403);
  assert.equal((await owner.request(endpoint, 'POST', { operation: 'settings', enabled: true, model: 'model' }, 'https://untrusted.invalid')).status, 403);
  await ok(owner, '/api/shares?workspace=' + workspace, 'PATCH', { userId: guestId, canEdit: true });
  const force = await call(agent, 'summarize_workspace_memory', { ...toolArgs, include_summarized: true, max_comments: 1 });
  assert.equal(force.sources.length, 1); assert.equal(force.remaining, 3);
  const foreign = { ...toolArgs, batch_id: force.batch_id, expected_memory_revision: force.revision, files: [], ignored_sources: force.sources.map(source => source.source_id) };
  assert.equal((await call(guestAgent, 'update_workspace_memory', foreign, true)).status, 409);
  await call(guestAgent, 'update_workspace_memory', { ...toolArgs, expected_memory_revision: 1, files: [{ ...files[0], content: '首次引入缩写时给出全称，后续保持统一。 ' + files[0].source_ids.map(id => `[${id}](#memory-${id})`).join(''), source_ids: [] }] });
  assert.equal((await call(agent, 'update_workspace_memory', foreign, true)).status, 409);
  assert.equal((await ok(guest, endpoint)).connection.ready, false);
  checks.push('read-only collaborators cannot summarize/write/configure; edit collaborators can merge; CSRF, foreign batches and stale revisions reject atomically');

  const live = await human('需要再次约束缩写首次出现时的写法。');
  const liveBatch = await call(agent, 'summarize_workspace_memory', { ...toolArgs, version_ids: ['current'] });
  let doc = await call(agent, 'read_manuscript', { workspace_id: workspace });
  await ok(owner, '/api/action?workspace=' + workspace, 'POST', { id: randomUUID(), kind: 'annotation', commentId: live, body: '缩写要求已经被作者改写，旧批次不能标记新内容。', expectedRevision: doc.revision });
  assert.equal((await call(agent, 'update_workspace_memory', { ...toolArgs, batch_id: liveBatch.batch_id, expected_memory_revision: liveBatch.revision, files: [], ignored_sources: liveBatch.sources.map(source => source.source_id) }, true)).status, 409);
  const v3 = await retain('Changed annotation for automatic summary');
  await ok(owner, '/api/agent/settings?workspace=' + workspace, 'POST', { provider: 'api', protocol: 'chat-completions', baseUrl: modelBase, apiKey: 'memory-owner-secret', model: 'fallback-model', models: ['fallback-model', 'memory-explicit'] });
  await ok(owner, endpoint, 'POST', { operation: 'settings', enabled: true, model: 'memory-explicit' });
  await until(async () => (await ok(owner, endpoint)).jobs.find(job => job.versionId === v3)?.status === 'done', 'first auto summary');
  assert.equal(modelRequests.length, 1); assert.equal(modelRequests[0].input.model, 'memory-explicit'); assert.equal(modelRequests[0].auth, 'Bearer memory-owner-secret');
  assert.equal(modelRequests[0].context.sources.length, 1); assert(!JSON.stringify(modelRequests[0]).includes('UNRELATED_PRIVATE_MARKER'));
  assert.equal(modelRequests[0].input.messages[0].content, prepare.instructions + '\n已有主题正文已随资料提供，无需调用工具；只输出 JSON。');
  const publicState = await ok(guest, endpoint); assert(!JSON.stringify(publicState).includes('memory-owner-secret')); assert.equal(publicState.connection.ready, false);
  const v4 = await retain('No new comments');
  await until(async () => (await ok(owner, endpoint)).jobs.find(job => job.versionId === v4)?.status === 'done', 'duplicate auto summary skipped');
  assert.equal(modelRequests.length, 1);
  checks.push('live-source changes reject stale batches; enabled auto-summary uses only the owner model and skips unchanged versions without another model call');

  modelFailure = true; await human('训练范围应明确说明，暂不改变实验结论。'); const failedVersion = await retain('Malformed model output');
  await until(async () => (await ok(owner, endpoint)).jobs.find(job => job.versionId === failedVersion)?.status === 'failed', 'invalid output failure');
  assert.equal((await ok(owner, endpoint)).versions.find(version => version.id === failedVersion).pending, 1);
  modelFailure = false; await ok(owner, endpoint, 'POST', { operation: 'settings', enabled: true, model: 'memory-explicit' });
  await until(async () => (await ok(owner, endpoint)).jobs.find(job => job.versionId === failedVersion)?.status === 'done', 'retry commits');
  assert.equal((await ok(owner, endpoint)).versions.find(version => version.id === failedVersion).pending, 0);
  checks.push('model failures never mark sources and explicit retries recover the same version');

  holdModel = true; await human('缩写需保持一致，避免每段重新引入。'); const pausedVersion = await retain('Pause in flight');
  await until(() => heldResponse, 'model request in flight');
  await ok(owner, endpoint, 'POST', { operation: 'settings', enabled: false, model: 'memory-explicit' });
  await until(async () => (await ok(owner, endpoint)).jobs.find(job => job.versionId === pausedVersion)?.status === 'queued', 'auto-summary stops');
  assert.equal((await ok(owner, endpoint)).versions.find(version => version.id === pausedVersion).pending, 1);
  holdModel = false; heldResponse.destroy(); heldResponse = null;
  await ok(owner, endpoint, 'POST', { operation: 'settings', enabled: true, model: 'memory-explicit' });
  await until(async () => (await ok(owner, endpoint)).jobs.find(job => job.versionId === pausedVersion)?.status === 'done', 'resume auto-summary');
  let page = await call(agent, 'summarize_workspace_memory', { ...toolArgs, include_summarized: true, max_comments: 1 });
  const seen = new Set(); let batches = 0;
  while (page.batch_id) {
    assert(++batches < 20, 'forced pagination must terminate');
    for (const source of page.sources) {
      const key = JSON.stringify([source.comment_id, source.body, source.quote, source.resolution, source.completed]);
      assert(!seen.has(key), 'continuation must not repeat a source'); seen.add(key);
    }
    if (page.next_batch_args) assert.equal((await call(agent, 'summarize_workspace_memory', page.next_batch_args, true)).status, 409);
    await call(agent, 'update_workspace_memory', { ...toolArgs, expected_memory_revision: page.revision, batch_id: page.batch_id, files: [], ignored_sources: page.sources.map(source => source.source_id) });
    if (!page.next_batch_args) break;
    page = await call(agent, 'summarize_workspace_memory', page.next_batch_args);
  }
  assert(batches > 1); assert.equal(page.remaining, 0);
  checks.push('forced external summaries continue through committed batches without repeating sources or changing their original selection');
  await ok(owner, '/api/agent/settings?workspace=' + workspace, 'POST', { protocol: 'responses' });
  const callsBeforeForce = modelRequests.length;
  await call(agent, 'summarize_workspace_memory', { ...toolArgs, version_ids: [v2], include_summarized: true, use_builtin_model: true, model: 'memory-explicit' });
  await until(async () => {
    const status = await ok(owner, endpoint);
    return status.jobs.find(job => job.versionId === v2)?.status === 'done' && !status.jobs.some(job => job.status === 'queued' || job.status === 'running');
  }, 'forced replay through newer versions');
  assert.equal(modelRequests.length, callsBeforeForce + 4);
  assert.deepEqual(modelRequests.slice(callsBeforeForce).map(item => item.context.sources[0].versions[0]), [v2, v3, failedVersion, pausedVersion]);
  assert.equal(modelRequests.at(-1).input.instructions, prepare.instructions + '\n已有主题正文已随资料提供，无需调用工具；只输出 JSON。'); assert.equal(typeof modelRequests.at(-1).input.input, 'string');
  checks.push('disabling auto-summary stops an in-flight task without marking; resumption and explicit re-summarization work');

  async function chronologicalFixture(name, oldCount, oldDetails = {}) {
    const id = (await ok(owner, '/api/workspaces', 'POST', { id: randomUUID(), name })).workspace.id;
    const notes = (count, prefix, month) => Array.from({ length: count }, (_, i) => ({ id: prefix + i, body: prefix + String(i).padStart(2, '0'), origin: 'human', lang: 'en', blockId: 'test', createdAt: new Date(Date.UTC(2024, month, i + 1)).toISOString() }));
    const older = notes(oldCount, 'ORDER_OLD_', 0).map(note => ({ ...note, ...oldDetails })), newer = notes(2, 'ORDER_NEW_', 3);
    const oldId = 'z-old-' + id, newId = 'a-new-' + id;
    const insert = (version, comments, date) => db.prepare('INSERT INTO checkpoints(id,label,payload,created_at,workspace_id,actor) VALUES(?,?,?,?,?,?)').run(version, version, JSON.stringify({ comments }), date, id, 'Memory QA');
    insert(newId, [...newer].reverse(), '2024-05-01T00:00:00Z');
    insert(oldId, [...older].reverse(), '2024-03-01T00:00:00Z');
    return { id, oldId, newId, older, newer, endpoint: '/api/memory?workspace=' + id };
  }
  const chronological = await chronologicalFixture('Chronological lab', 51);
  const chronologicalStart = modelRequests.length;
  holdModel = true;
  await ok(owner, chronological.endpoint, 'POST', { operation: 'settings', enabled: true, model: 'memory-explicit' });
  await until(() => heldResponse, 'oldest automatic version begins');
  const firstPageSize = heldContext.sources.length;
  assert(firstPageSize > 0 && firstPageSize <= 50);
  assert.deepEqual(heldContext.sources.map(note => note.body), chronological.older.slice(0, firstPageSize).map(note => note.body));
  let overview = await ok(owner, chronological.endpoint + '&status=1');
  assert.deepEqual(overview.coverage, { total: 53, completed: 0, remaining: 53 });
  assert.deepEqual(overview.progress, { active: true, running: true, total: 53, completed: 0, remaining: 53 });
  holdModel = false; releaseHeld();
  await until(() => JSON.parse(db.prepare('SELECT processed_sources FROM workspace_memory_jobs WHERE workspace_id=? AND version_id=?').get(chronological.id, chronological.oldId).processed_sources).length === firstPageSize, 'first batch committed');
  holdModel = true;
  await until(() => heldResponse, 'second oldest-version batch');
  assert.deepEqual(heldContext.sources.map(note => note.body), chronological.older.slice(firstPageSize).map(note => note.body));
  overview = await ok(owner, chronological.endpoint + '&status=1');
  assert.deepEqual(overview.coverage, { total: 53, completed: firstPageSize, remaining: 53 - firstPageSize });
  assert.deepEqual(overview.progress, { active: true, running: true, total: 53, completed: firstPageSize, remaining: 53 - firstPageSize });
  modelFailure = true; holdModel = false; releaseHeld();
  await until(() => db.prepare('SELECT status FROM workspace_memory_jobs WHERE workspace_id=? AND version_id=?').get(chronological.id, chronological.oldId).status === 'failed', 'old batch failure');
  const blockedCalls = modelRequests.length;
  await new Promise(resolve => setTimeout(resolve, 3400));
  assert.equal(modelRequests.length, blockedCalls); assert.equal(db.prepare('SELECT status FROM workspace_memory_jobs WHERE workspace_id=? AND version_id=?').get(chronological.id, chronological.newId).status, 'queued');
  assert.equal((await ok(owner, chronological.endpoint + '&status=1')).progress.active, false);
  modelFailure = false;
  await ok(owner, chronological.endpoint, 'POST', { operation: 'settings', enabled: true, model: 'memory-explicit' });
  await until(() => db.prepare('SELECT status FROM workspace_memory_jobs WHERE workspace_id=? AND version_id=?').get(chronological.id, chronological.newId).status === 'done', 'old retry finishes before newer version');
  assert.deepEqual(modelRequests.slice(chronologicalStart).map(item => item.context.sources[0].versions[0]), [chronological.oldId, chronological.oldId, chronological.oldId, chronological.newId]);
  assert.match((await ok(owner, chronological.endpoint + '&filename=chronology.md')).content, /^ORDER_NEW_01 \[R\d+/);
  overview = await ok(owner, chronological.endpoint + '&status=1');
  assert.equal(overview.progress.active, false); assert.deepEqual(overview.coverage, { total: 53, completed: 53, remaining: 0 });
  checks.push('automatic queue respects version time and comment creation time across batches; exact processed/remaining totals persist through failures and newer versions wait');

  const manual = await chronologicalFixture('Manual chronology lab', 2), manualStart = modelRequests.length;
  const queued = await ok(owner, manual.endpoint, 'POST', { operation: 'summarize', version_ids: [manual.newId], model: 'memory-explicit' });
  assert.equal(queued.queued, 2); assert.equal(queued.progress.total, 4);
  await until(() => db.prepare('SELECT status FROM workspace_memory_jobs WHERE workspace_id=? AND version_id=?').get(manual.id, manual.newId).status === 'done', 'manual newest-version request handles older versions first');
  assert.deepEqual(modelRequests.slice(manualStart).map(item => item.context.sources[0].versions[0]), [manual.oldId, manual.newId]);
  assert.match((await ok(owner, manual.endpoint + '&filename=chronology.md')).content, /^ORDER_NEW_01 \[R\d+/);
  assert.equal((await ok(owner, manual.endpoint + '&status=1')).progress.active, false);
  checks.push('manual newest-version selection also queues older pending versions and leaves the newest preference last');

  const longQuote = 'quoted paragraph '.repeat(850), longResult = 'verified handling '.repeat(700);
  const large = await chronologicalFixture('Large memory history', 2, { quote: longQuote, resolution: longResult, resolvedAt: '2024-02-01T00:00:00Z' });
  const historicBody = 'HISTORIC_ONLY ' + 'old problem '.repeat(25000);
  db.prepare('INSERT INTO workspace_memory_references(workspace_id,number,comment_id,fingerprint,payload,created_at) VALUES(?,?,?,?,?,?)')
    .run(large.id, 1, 'old-evidence', 'test-fingerprint', JSON.stringify({ annotation_number: 'C100', body: historicBody, resolution: 'Historical outcome.', completed: true }), '2023-09-02');
  const largeTopics = Array.from({ length: 4 }, (_, i) => ({
    filename: `topic-${i}.md`, title: `Topic ${i}`, description: 'Existing editorial guidance.',
    content: `- Topic ${i} guidance. ${'context '.repeat(7500)}${i === 0 ? '[R001](#memory-R001)' : ''}`,
  }));
  await ok(owner, large.endpoint, 'POST', { operation: 'update', expected_memory_revision: 0, files: largeTopics });
  const largeStart = modelRequests.length;
  await ok(owner, large.endpoint, 'POST', { operation: 'summarize', version_ids: [large.oldId], model: 'memory-explicit' });
  await until(() => db.prepare('SELECT status FROM workspace_memory_jobs WHERE workspace_id=? AND version_id=?').get(large.id, large.oldId).status === 'done', 'summary with a large history and smaller batches');
  const largeContexts = modelRequests.slice(largeStart).map(({ context }) => context);
  assert.deepEqual(largeContexts.map(context => context.sources.map(note => note.body)), large.older.map(note => [note.body]));
  for (const context of largeContexts) {
    assert(!Object.hasOwn(context, 'existing_sources'));
    assert(!JSON.stringify(context).includes('HISTORIC_ONLY'));
    assert.deepEqual(context.existing_memories.find(file => file.filename === largeTopics[0].filename), largeTopics[0]);
    assert.equal(context.sources[0].quote, longQuote); assert.equal(context.sources[0].resolution, longResult);
  }
  assert.equal((await ok(owner, large.endpoint)).versions.find(version => version.id === large.oldId).summarized, 2);
  assert.equal((await ok(owner, large.endpoint + '&reference_id=R001')).body, historicBody);
  checks.push('website summaries keep topic citations and intact new annotations across smaller batches; large historical evidence is retrieved separately');

  const saved = await call(agent, 'read_workspace_memory', toolArgs);
  await ok(owner, endpoint, 'POST', { operation: 'settings', enabled: false, model: 'memory-explicit' });
  db.close(); db = null; await stop(); rmSync(join(folder, 'abbreviations.md')); await start();
  assert(existsSync(join(folder, 'abbreviations.md')));
  assert.equal((await call(agent, 'read_workspace_memory', toolArgs)).revision, saved.revision);
  assert.deepEqual((await ok(owner, '/api/preferences?workspace=' + workspace)).appearance, appearance);
  await ok(owner, '/api/workspaces', 'PATCH', { id: workspace, name: 'Renamed lab', baseName: 'Editing lab' });
  assert.equal((await call(agent, 'read_workspace_memory', { workspace_name: 'Editing lab' }, true)).status, 404);
  assert.equal((await call(agent, 'read_workspace_memory', { workspace_name: 'Renamed lab' })).files.length, 2);
  assert.equal((await call(agent, 'read_workspace_memory', { workspace_name: 'Renamed lab', filename: '../private.md' }, true)).status, 400);
  assert.equal((await ok(owner, '/api/memory?workspace=' + other)).files.length, 1);
  const historic = db || new DatabaseSync(join(data, 'pimaf.sqlite'));
  for (let i = 0; i < 105; i++) historic.prepare('INSERT INTO checkpoints(id,label,payload,created_at,workspace_id,actor) VALUES(?,?,?,?,?,?)').run(randomUUID(), 'Empty historic review ' + i, JSON.stringify({ comments: [] }), new Date().toISOString(), workspace, 'Memory QA');
  assert((await ok(owner, endpoint)).versions.length > 100);
  if (!db) historic.close();
  checks.push('restart restores Markdown projections and coverage; workspace renaming preserves its memory while names and file paths stay isolated');
  const editorWorkspace = (await ok(owner, '/api/workspaces', 'POST', { id: randomUUID(), name: 'Manual memory lab' })).workspace.id;
  const editorEndpoint = '/api/memory?workspace=' + editorWorkspace;
  const manualFile = { filename: 'sentence-order.md', title: '句子组织', description: '保留可复用的表达顺序。', content: '- 先交代条件，再说明具体动作。' };
  const modelCallsBeforeEditing = modelRequests.length;
  const createdFile = await ok(owner, editorEndpoint, 'POST', { operation: 'save', expected_memory_revision: 0, file: manualFile });
  assert.equal(createdFile.file.content, manualFile.content); assert.equal(createdFile.file.uncited_rules, 0);
  assert.deepEqual(createdFile.file.manual_rules, [manualFile.content]);
  assert(!JSON.stringify(createdFile.files).includes(manualFile.content));
  const readerInvite = await ok(owner, '/api/shares?workspace=' + editorWorkspace, 'POST', {
    canViewEarlierAnnotations: true, canUseAgent: true, canViewAiContributions: true,
  });
  await ok(guest, '/api/shares/accept', 'POST', { token: readerInvite.token });
  assert.equal((await ok(guest, editorEndpoint)).can_edit, false);
  const editInput = { operation: 'save', expected_memory_revision: createdFile.revision, original_filename: manualFile.filename,
    file: { filename: 'condition-first.md', title: '先说明条件', description: '先给出前提，再描述动作与边界。', content: '- 提出建议时，先给出适用前提，再写具体操作。' } };
  assert.equal((await guest.request(editorEndpoint, 'POST', editInput)).status, 403);
  assert.equal((await owner.request(editorEndpoint, 'POST', editInput, 'https://untrusted.invalid')).status, 403);
  await ok(owner, '/api/shares?workspace=' + editorWorkspace, 'PATCH', { userId: guestId, canEdit: true });
  const editedFile = await ok(guest, editorEndpoint, 'POST', editInput);
  assert.equal(editedFile.revision, 2); assert.equal(editedFile.files.length, 1);
  assert.equal(editedFile.file.title, editInput.file.title); assert.equal(editedFile.file.description, editInput.file.description);
  assert.equal(editedFile.file.content, editInput.file.content); assert.match(editedFile.index, /condition-first\.md/);
  assert.equal((await owner.request(editorEndpoint + '&filename=' + manualFile.filename)).status, 404);
  assert.equal((await owner.request(editorEndpoint, 'POST', editInput)).status, 409);
  assert.equal((await owner.request(editorEndpoint, 'POST', { operation: 'save', expected_memory_revision: 2, file: { ...manualFile, filename: 'condition-first.md' } })).status, 409);
  assert.equal((await ok(owner, editorEndpoint)).revision, 2);
  assert.equal((await ok(owner, editorEndpoint + '&status=1')).coverage.total, 0);
  assert.equal(modelRequests.length, modelCallsBeforeEditing);
  checks.push('website manual create/edit/rename saves all fields without model calls; indexes omit bodies, read-only/CSRF/stale/name collisions cannot overwrite data');
  console.log(JSON.stringify({ passed: checks.length, tools: toolList.length, model_calls: modelRequests.length, checks }, null, 2));
} finally {
  heldResponse?.destroy();
  await Promise.allSettled(clients.map(client => client.close())); db?.close(); await stop();
  modelServer.closeAllConnections(); await new Promise(resolve => modelServer.close(resolve)); rmSync(data, { recursive: true, force: true });
}
