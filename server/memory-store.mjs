import fs from 'node:fs';
import path from 'node:path';
import { createHash, randomUUID } from 'node:crypto';
import { dataDir, getDatabase } from './database.mjs';
import { requireWorkspace } from './collaboration.mjs';
import { readableNumber, annotationNumber } from './reference-identifiers.mjs';
import { memoryCitationInfo, uncitedMemoryRules, saveMemoryReference, validateMemoryCitations } from './memory-references.mjs';
export { readMemoryReference } from './memory-references.mjs';

const fail = (status, message) => { throw Object.assign(new Error(message), { status }); };
const now = () => new Date().toISOString();
const digest = value => createHash('sha256').update(JSON.stringify(value)).digest('hex');
const summarySourceLimit = 120000;
const snapshotCacheLimit = 16 * 1024 * 1024;
const overviewCacheLimit = 50000;
const memoryCaches = new WeakMap();
export const MEMORY_INSTRUCTIONS = fs.readFileSync(path.join(process.cwd(), 'skills/gaojian/references/memory-rules.md'), 'utf8').trim();
export const MEMORY_RULES_VERSION = createHash('sha256').update(MEMORY_INSTRUCTIONS).digest('hex').slice(0, 12);

export function memoryWorkspace(name) {
  if (typeof name !== 'string' || !name.trim()) fail(400, '记忆工具必须填写 workspace_name（工作区名称）');
  const workspace = getDatabase().prepare('SELECT id,name FROM workspaces WHERE name=? COLLATE NOCASE').get(name.trim());
  if (!workspace) fail(404, '未找到此名称的工作区，请先查看工作区列表');
  return workspace;
}
export function memoryFilename(value) {
  if (typeof value !== 'string' || !/^[\p{L}\p{N}][\p{L}\p{N}_.-]{0,95}\.md$/u.test(value) || value.includes('..') || value.toLowerCase() === 'index.md')
    fail(400, '记忆文件名须为具体主题的 .md 文件名，不能包含目录或使用 index.md');
  return value;
}
function text(value, label, max) {
  if (typeof value !== 'string' || !value.trim() || value.length > max || value.includes('\0')) fail(400, label + '不能为空或超过长度限制');
  return value.trim();
}
function line(value, label, max) {
  const result = text(value, label, max);
  if (/[\r\n]/.test(result)) fail(400, label + '须为一行');
  return result;
}
const markdownLabel = value => value.replace(/[\\\[\]]/g, '\\$&');
function state(workspaceId) {
  return getDatabase().prepare('SELECT revision,updated_at AS updatedAt FROM workspace_memory_state WHERE workspace_id=?').get(workspaceId) || { revision: 0, updatedAt: null };
}
export function memoryFiles(workspaceId) {
  return getDatabase().prepare('SELECT filename,title,description,content,manual_rules,updated_at AS updatedAt,updated_by AS updatedBy FROM workspace_memories WHERE workspace_id=? ORDER BY title COLLATE NOCASE,filename').all(workspaceId).map(file => {
    const manualRules = JSON.parse(file.manual_rules);
    return { ...file, manual_rules: manualRules, ...memoryCitationInfo(file.content, manualRules) };
  });
}
function indexOf(files) {
  return files.map(file => `[${markdownLabel(file.title)}](${file.filename})：${file.description}`).join('\n');
}
function directory(workspaceId) {
  const folder = path.join(dataDir, 'memories', createHash('sha256').update(workspaceId).digest('hex'));
  fs.mkdirSync(folder, { recursive: true, mode: 0o700 });
  if (fs.lstatSync(folder).isSymbolicLink()) fail(500, '记忆目录无效');
  return folder;
}
export function materializeMemories(workspaceId, removed = []) {
  const files = memoryFiles(workspaceId), folder = directory(workspaceId);
  for (const file of [...files, { filename: 'index.md', content: indexOf(files) }]) {
    const target = path.join(folder, file.filename);
    if (fs.existsSync(target) && !fs.lstatSync(target).isSymbolicLink() && fs.readFileSync(target, 'utf8') === file.content) continue;
    const temporary = path.join(folder, '.' + randomUUID() + '.tmp');
    try { fs.writeFileSync(temporary, file.content, { mode: 0o600, flag: 'wx' }); fs.renameSync(temporary, target); }
    finally { fs.rmSync(temporary, { force: true }); }
  }
  for (const filename of removed) if (!files.some(file => file.filename === filename)) fs.rmSync(path.join(folder, memoryFilename(filename)), { force: true });
}
export function recoverMemoryFiles() {
  for (const row of getDatabase().prepare('SELECT workspace_id FROM workspace_memory_state').all()) materializeMemories(row.workspace_id);
}
function memoryVersions(workspaceId, versionIds, withCurrent = false) {
  if (versionIds !== undefined && (!Array.isArray(versionIds) || !versionIds.length || versionIds.some(id => typeof id !== 'string'))) fail(400, '版本列表无效');
  const db = getDatabase();
  let versions = db.prepare(`SELECT c.id,c.label,c.created_at AS createdAt,n.number FROM checkpoints c
    LEFT JOIN workspace_version_numbers n ON n.workspace_id=c.workspace_id AND n.version_id=c.id
    WHERE c.workspace_id=? ORDER BY julianday(c.created_at),c.rowid`).all(workspaceId).map(version => ({
      ...version, number: version.number == null ? null : readableNumber('V', version.number),
    }));
  if (withCurrent || versionIds?.includes('current')) {
    const current = db.prepare('SELECT revision,updated_at AS createdAt FROM documents WHERE id=?').get(workspaceId);
    if (current) versions.push({ id: 'current', label: '当前工作稿', number: '工作稿 r' + current.revision, ...current });
  }
  if (versionIds) {
    for (const id of versionIds) if (!versions.some(version => version.id === id)) fail(404, '此工作区不存在所选版本');
    versions = versions.filter(version => versionIds.includes(version.id));
  }
  return versions;
}
function noteSource(comment) {
  return { comment_id: comment.id, block_id: comment.blockId, language: comment.lang, quote: comment.quote || '',
    body: comment.body || '', resolution: comment.resolution || '', completed: !!comment.resolvedAt,
    origin: comment.origin || (/^(AI|Gemini|ChatGPT|Claude)/i.test(comment.actor || '') ? 'ai' : 'human'),
    author: comment.authorName || comment.actor || '', completed_by: comment.resolvedByIdentity?.username || comment.resolvedBy || '', completed_provider: comment.resolvedByIdentity?.provider || '', updated_at: comment.updatedAt || comment.createdAt || '', created_at: comment.createdAt || '', completed_at: comment.resolvedAt || null };
}

function memoryCache(db) {
  let cache = memoryCaches.get(db);
  if (!cache) {
    cache = { snapshots: new Map(), bytes: 0, indexes: new Map(), indexSize: 0 };
    memoryCaches.set(db, cache);
  }
  return cache;
}
const sameSnapshot = (cached, version) => cached && cached.revision === version.revision && cached.createdAt === version.createdAt;

function snapshotSources(workspaceId, version) {
  const db = getDatabase(), cache = memoryCache(db);
  const id = JSON.stringify([workspaceId, version.id]);
  const cached = cache.snapshots.get(id);
  if (cached) {
    cache.snapshots.delete(id);
    if (sameSnapshot(cached, version)) {
      cache.snapshots.set(id, cached);
      return cached;
    }
    cache.bytes -= cached.bytes;
  }
  // Retained payloads are immutable. A live draft projection is tied to its revision.
  const row = version.id === 'current'
    ? db.prepare("SELECT json_extract(payload,'$.comments') AS comments FROM documents WHERE id=?").get(workspaceId)
    : db.prepare("SELECT json_extract(payload,'$.comments') AS comments FROM checkpoints WHERE workspace_id=? AND id=?").get(workspaceId, version.id);
  const raw = row?.comments || '[]';
  const versionTime = Date.parse(version.createdAt) || 0;
  const comments = JSON.parse(raw).filter(comment => !comment.deletedAt)
    .sort((a, b) => (Date.parse(a.createdAt) || versionTime) - (Date.parse(b.createdAt) || versionTime));
  const entries = comments.map(comment => {
    const note = noteSource(comment);
    // Only changes to the instruction or its handling redefine the source.
    const fingerprint = digest({ body: note.body, quote: note.quote, resolution: note.resolution, completed: note.completed });
    return { note, fingerprint, key: note.comment_id + ':' + fingerprint };
  });
  const bytes = raw.length * 2 + entries.length * 512;
  const snapshot = { revision: version.revision, createdAt: version.createdAt, entries, keys: new Set(entries.map(entry => entry.key)), bytes };
  if (bytes <= snapshotCacheLimit) {
    while (cache.bytes + bytes > snapshotCacheLimit || cache.snapshots.size >= 128) {
      const oldest = cache.snapshots.keys().next().value;
      cache.bytes -= cache.snapshots.get(oldest).bytes;
      cache.snapshots.delete(oldest);
    }
    cache.snapshots.set(id, snapshot);
    cache.bytes += bytes;
  }
  return snapshot;
}

function overviewIndex(workspaceId, snapshots) {
  const cache = memoryCache(getDatabase()), previous = cache.indexes.get(workspaceId);
  if (previous) {
    cache.indexes.delete(workspaceId);
    if (previous.byVersion.size === snapshots.length && snapshots.every(version => sameSnapshot(previous.byVersion.get(version.id), version))) {
      cache.indexes.set(workspaceId, previous);
      return previous;
    }
    cache.indexSize -= previous.size;
  }
  // The overview only needs fingerprints, even when annotation details expire from the cache.
  const byVersion = new Map(), all = new Set();
  let size = snapshots.length;
  for (const version of snapshots) {
    const cached = previous?.byVersion.get(version.id);
    const keys = sameSnapshot(cached, version) ? cached.keys : snapshotSources(workspaceId, version).keys;
    byVersion.set(version.id, { revision: version.revision, createdAt: version.createdAt, keys });
    size += keys.size;
    for (const key of keys) all.add(key);
  }
  const index = { byVersion, all, size: size + all.size };
  if (index.size <= overviewCacheLimit) {
    while (cache.indexSize + index.size > overviewCacheLimit || cache.indexes.size >= 32) {
      const oldest = cache.indexes.keys().next().value;
      cache.indexSize -= cache.indexes.get(oldest).size;
      cache.indexes.delete(oldest);
    }
    cache.indexes.set(workspaceId, index);
    cache.indexSize += index.size;
  }
  return index;
}

const sourceKey = source => source.comment_id + ':' + source.fingerprint;
function summarizedSourceKeys(workspaceId) {
  return new Set(getDatabase().prepare('SELECT comment_id,fingerprint FROM workspace_memory_sources WHERE workspace_id=?').all(workspaceId).map(sourceKey));
}
function pendingSourceKeys(workspaceId, version, known, force = false) {
  return [...snapshotSources(workspaceId, version).keys].filter(key => force || !known.has(key));
}
function sourcesFor(workspaceId, snapshots, force = false, known = summarizedSourceKeys(workspaceId)) {
  const sources = new Map(), versions = [];
  const numbers = new Map(getDatabase().prepare('SELECT comment_id,number FROM workspace_annotation_numbers WHERE workspace_id=?').all(workspaceId)
    .map(row => [row.comment_id, readableNumber('C', row.number)]));
  for (const version of snapshots) {
    const notes = [];
    for (const { note, fingerprint, key } of snapshotSources(workspaceId, version).entries) {
      const summarized = known.has(key);
      if (!numbers.has(note.comment_id)) numbers.set(note.comment_id, annotationNumber(workspaceId, note.comment_id));
      notes.push({ id: note.comment_id, number: numbers.get(note.comment_id), body: note.body, origin: note.origin, completed: note.completed, summarized, createdAt: note.created_at });
      if (summarized && !(force === true || force instanceof Set && force.has(version.id))) continue;
      let source = sources.get(key);
      if (!source) { source = { ...note, fingerprint, summarized, versions: [], version_refs: [] }; sources.set(key, source); }
      source.versions.push(version.id); source.version_refs.push({ id: version.id, number: version.number, label: version.label, createdAt: version.createdAt });
    }
    versions.push({ id: version.id, number: version.number, label: version.label, createdAt: version.createdAt, total: notes.length, summarized: notes.filter(note => note.summarized).length, pending: notes.filter(note => !note.summarized).length, notes });
  }
  return { sources: [...sources.values()], versions };
}
function summarySelection(workspaceId, versionIds, force) {
  if (Array.isArray(versionIds) && versionIds.length > 100) fail(400, '一次最多选择 100 个版本');
  const selected = memoryVersions(workspaceId, versionIds);
  // A selected new version cannot jump over pending older versions. Replaying
  // old instructions also replays newer opinions, including the live draft last.
  const all = memoryVersions(workspaceId, undefined, force || selected.some(version => version.id === 'current'));
  const first = selected.length ? all.findIndex(version => selected.some(item => item.id === version.id)) : force ? 0 : -1;
  const last = force ? all.length - 1 : Math.max(-1, ...all.map((version, index) => selected.some(item => item.id === version.id) ? index : -1));
  return { version_ids: all.slice(0, last + 1).map(version => version.id),
    force_version_ids: force && first >= 0 ? all.slice(first).map(version => version.id) : [] };
}
function orderedJobs(workspaceId) {
  return getDatabase().prepare(`SELECT j.*,c.created_at AS versionCreatedAt FROM workspace_memory_jobs j
    LEFT JOIN checkpoints c ON c.workspace_id=j.workspace_id AND c.id=j.version_id
    WHERE j.workspace_id=? ORDER BY CASE WHEN j.version_id='current' THEN 1 ELSE 0 END,julianday(c.created_at),c.rowid,j.created_at,j.id`).all(workspaceId);
}
function overviewFor(workspaceId, snapshots, known) {
  const db = getDatabase();
  const { byVersion, all } = overviewIndex(workspaceId, snapshots);
  let covered = 0;
  for (const key of known) if (all.has(key)) covered++;
  const coverage = { total: all.size, completed: covered, remaining: all.size - covered };
  const enabled = !!db.prepare('SELECT enabled FROM workspace_memory_settings WHERE workspace_id=?').get(workspaceId)?.enabled;
  const jobs = orderedJobs(workspaceId), eligible = jobs.filter(job => (!job.automatic || enabled) && ['queued', 'running', 'failed'].includes(job.status));
  const head = eligible[0], active = !!head && head.status !== 'failed';
  const queueId = head?.queue_id || 'legacy';
  const cohort = jobs.filter(job => (job.queue_id || 'legacy') === queueId && (!job.automatic || enabled || job.status === 'done'));
  const keys = new Set(), completed = new Set(), forced = new Set();
  if (head) for (const job of cohort) {
    const planned = JSON.parse(job.source_keys), processed = JSON.parse(job.processed_sources);
    const versionKeys = byVersion.get(job.version_id)?.keys || [];
    const plannedKeys = planned.length ? planned : [...processed, ...[...versionKeys].filter(key => job.force || !known.has(key))];
    for (const key of plannedKeys) { keys.add(key); if (job.force) forced.add(key); }
    for (const key of processed) completed.add(key);
  }
  // External agents use the same visible progress without exposing batch data.
  // Keep a committed page visible until its continuation finishes or expires.
  const batches = db.prepare('SELECT * FROM workspace_memory_batches WHERE workspace_id=? AND expires_at>? ORDER BY created_at DESC,rowid DESC').all(workspaceId, Date.now());
  const seen = new Set(), users = new Set(), revision = state(workspaceId).revision;
  const liveKeys = byVersion.get('current')?.keys;
  let external = false;
  for (const batch of batches) {
    const options = JSON.parse(batch.options);
    if (options.job_id || !options.queue_id || seen.has(options.queue_id) || users.has(batch.user_id)) continue;
    seen.add(options.queue_id);
    users.add(batch.user_id);
    if (revision !== batch.revision + (batch.consumed_at ? 1 : 0) || batch.consumed_at && !options.remaining) continue;
    if (!batch.consumed_at && JSON.parse(batch.sources).some(source => source.versions.includes('current') && !liveKeys?.has(sourceKey(source)))) continue;
    external = true;
    for (const key of options.queue_keys || []) keys.add(key);
    for (const key of options.forced_keys || []) forced.add(key);
    for (const key of JSON.parse(batch.processed_sources)) completed.add(key);
    if (batch.consumed_at) for (const source of JSON.parse(batch.sources)) completed.add(sourceKey(source));
  }
  for (const key of keys) if (all.has(key) && known.has(key) && !forced.has(key)) completed.add(key);
  const done = [...keys].filter(key => completed.has(key)).length;
  return { coverage, progress: { active: (active || external) && keys.size > done, running: jobs.some(job => job.status === 'running') || external,
    total: keys.size, completed: done, remaining: keys.size - done } };
}
export function memoryOverview(workspaceId, userId) {
  requireWorkspace(userId, workspaceId);
  return overviewFor(workspaceId, memoryVersions(workspaceId, undefined, true), summarizedSourceKeys(workspaceId));
}
export function readMemory(workspaceId, userId, filename) {
  const access = requireWorkspace(userId, workspaceId), files = memoryFiles(workspaceId), summary = state(workspaceId);
  const workspace = getDatabase().prepare('SELECT name FROM workspaces WHERE id=?').get(workspaceId);
  if (filename !== undefined) {
    memoryFilename(filename);
    const file = files.find(file => file.filename === filename); if (!file) fail(404, '未找到此主题记忆');
    materializeMemories(workspaceId);
    return { workspace_name: workspace.name, ...summary, ...file };
  }
  return { workspace_name: workspace.name, ...summary, index: indexOf(files),
    files: files.map(({ content, manual_rules, ...file }) => ({ ...file, manual_rule_count: manual_rules.length })), can_edit: access.canEdit };
}
export function memoryStatus(workspaceId, userId) {
  requireWorkspace(userId, workspaceId);
  const snapshots = memoryVersions(workspaceId, undefined, true);
  const known = summarizedSourceKeys(workspaceId);
  const versions = sourcesFor(workspaceId, snapshots, false, known).versions;
  const setting = getDatabase().prepare('SELECT enabled,model FROM workspace_memory_settings WHERE workspace_id=?').get(workspaceId) || { enabled: 0, model: '' };
  const jobs = getDatabase().prepare('SELECT id,version_id AS versionId,status,error,automatic,created_at AS createdAt,updated_at AS updatedAt FROM workspace_memory_jobs WHERE workspace_id=? ORDER BY created_at DESC LIMIT 30').all(workspaceId);
  return { ...readMemory(workspaceId, userId), ...overviewFor(workspaceId, snapshots, known), settings: { enabled: !!setting.enabled, model: setting.model }, versions, jobs };
}
export function prepareMemorySummary(workspaceId, userId, input = {}, excluded = [], jobId, sourceBudget = summarySourceLimit) {
  requireWorkspace(userId, workspaceId, 'edit');
  const db = getDatabase();
  if (!jobId && db.prepare("SELECT 1 FROM workspace_memory_jobs WHERE workspace_id=? AND status='running'").get(workspaceId)) fail(409, '此工作区正在总结，请等待当前队列完成后再准备外部批次');
  let { version_ids, include_summarized = false, max_comments = 50 } = input;
  let options;
  if (input.continue_from_batch_id !== undefined) {
    if (typeof input.continue_from_batch_id !== 'string' || !input.continue_from_batch_id ||
      ['version_ids', 'include_summarized', 'max_comments'].some(key => input[key] !== undefined)) fail(400, '继续批次时只需传 continue_from_batch_id，不重新选择来源');
    const previous = db.prepare('SELECT * FROM workspace_memory_batches WHERE id=? AND workspace_id=? AND user_id=?').get(input.continue_from_batch_id, workspaceId, userId);
    if (!previous?.consumed_at || previous.expires_at <= Date.now()) fail(409, '上一批次未提交或已过期，请先检查总结状态');
    options = JSON.parse(previous.options);
    if (!Array.isArray(options.force_version_ids)) fail(409, '总结流程已更新，请重新准备总结批次');
    ({ version_ids, include_summarized, max_comments } = options);
    excluded = [...new Set([...excluded, ...JSON.parse(previous.processed_sources), ...JSON.parse(previous.sources).map(source => source.comment_id + ':' + source.fingerprint)])];
  }
  if (typeof include_summarized !== 'boolean' || !Number.isInteger(max_comments) || max_comments < 1 || max_comments > 100) fail(400, '总结批次参数无效');
  const selection = options || (jobId ? { version_ids, force_version_ids: include_summarized ? version_ids : [] } : summarySelection(workspaceId, version_ids, include_summarized));
  const available = selection.version_ids?.length ? sourcesFor(workspaceId, memoryVersions(workspaceId, selection.version_ids), new Set(selection.force_version_ids || [])) : { sources: [], versions: [] }, sources = [];
  const excludedKeys = new Set(excluded);
  available.sources = available.sources.filter(source => !excludedKeys.has(sourceKey(source)));
  const limit = Math.min(summarySourceLimit, sourceBudget);
  let size = 0;
  for (const source of available.sources) {
    // The fingerprint accounts for the public source and annotation IDs when sizing the batch.
    const length = JSON.stringify(source).length + (sources.length ? 1 : 0);
    if (sources.length && (sources.length >= max_comments || size + length > limit)) break;
    sources.push({ source_id: saveMemoryReference(workspaceId, source), ...source, annotation_number: annotationNumber(workspaceId, source.comment_id) }); size += length;
  }
  const index = readMemory(workspaceId, userId);
  if (!sources.length) return { ...index, batch_id: null, sources: [], remaining: 0, versions: available.versions.map(({ notes, ...version }) => version), instructions: MEMORY_INSTRUCTIONS, rules_version: MEMORY_RULES_VERSION };
  const id = randomUUID(), stamp = now();
  const remaining = available.sources.length - sources.length;
  options = { ...selection, rules_version: MEMORY_RULES_VERSION, include_summarized, max_comments, remaining, ...(jobId ? { job_id: jobId } : {
    queue_id: options?.queue_id || id, queue_keys: options?.queue_keys || available.sources.map(sourceKey),
    forced_keys: options?.forced_keys || available.sources.filter(source => source.versions.some(id => selection.force_version_ids.includes(id))).map(sourceKey),
  }) };
  db.prepare('DELETE FROM workspace_memory_batches WHERE expires_at<?').run(Date.now());
  db.prepare('INSERT INTO workspace_memory_batches(id,workspace_id,user_id,revision,sources,options,processed_sources,created_at,expires_at) VALUES(?,?,?,?,?,?,?,?,?)')
    .run(id, workspaceId, userId, index.revision, JSON.stringify(sources), JSON.stringify(options), JSON.stringify(excluded), stamp, Date.now() + 2 * 3600000);
  return { ...index, batch_id: id, sources: sources.map(({ fingerprint, ...source }) => source), remaining,
    next_batch_args: remaining ? { workspace_name: index.workspace_name, continue_from_batch_id: id } : null, instructions: MEMORY_INSTRUCTIONS, rules_version: MEMORY_RULES_VERSION };
}
// The website's authenticated editor supplies this option in code; it is never
// taken from tool/JSON parameters, so agents cannot bypass summary attribution.
export function updateMemory(workspaceId, userId, input, jobId, manualEdit) {
  requireWorkspace(userId, workspaceId, 'edit');
  if (!Number.isInteger(input.expected_memory_revision) || !Array.isArray(input.files) || input.files.length > 50) fail(400, '请提供记忆修订号和 files 数组');
  const deleted = input.delete_files || [], ignored = input.ignored_sources || [];
  if (!Array.isArray(deleted) || deleted.length > 50 || !Array.isArray(ignored) || ignored.some(value => typeof value !== 'string')) fail(400, '记忆更新参数无效');
  const files = input.files.map(file => ({ filename: memoryFilename(file.filename), title: line(file.title, '主题', 100), description: line(file.description, '一句话描述', 300), content: text(file.content, '记忆正文', 64000), source_ids: file.source_ids || [] }));
  const names = files.map(file => file.filename);
  if (new Set(names).size !== names.length || new Set(deleted).size !== deleted.length || deleted.some(name => names.includes(memoryFilename(name)))) fail(400, '同一主题不能重复更新或同时删除');
  for (const file of files) if (!Array.isArray(file.source_ids) || file.source_ids.some(id => typeof id !== 'string')) fail(400, '记忆来源参数无效');
  const db = getDatabase(), stamp = now();
  db.exec('BEGIN IMMEDIATE');
  try {
    requireWorkspace(userId, workspaceId, 'edit');
    if (state(workspaceId).revision !== input.expected_memory_revision) fail(409, '记忆已更新，请重新读取索引并合并');
    let batch, sources = [];
    if (input.batch_id) {
      if (!jobId && db.prepare("SELECT 1 FROM workspace_memory_jobs WHERE workspace_id=? AND status='running'").get(workspaceId)) fail(409, '此工作区正在总结，请等待当前队列完成后重新准备批次');
      batch = db.prepare('SELECT * FROM workspace_memory_batches WHERE id=? AND workspace_id=? AND user_id=?').get(input.batch_id, workspaceId, userId);
      if (!batch || batch.consumed_at || batch.expires_at <= Date.now()) fail(409, '总结批次已过期或已提交，请重新获取待总结批注');
      if (batch.revision !== input.expected_memory_revision) fail(409, '批次对应的记忆已更新，请重新准备总结');
      if (JSON.parse(batch.options).rules_version !== MEMORY_RULES_VERSION) fail(409, '总结规则已更新，请重新准备批次并按统一规则总结');
      sources = JSON.parse(batch.sources);
      const assigned = files.flatMap(file => file.source_ids), covered = new Set([...assigned, ...ignored]), expected = new Set(sources.map(source => source.source_id));
      if (covered.size !== expected.size || [...covered].some(id => !expected.has(id)) || ignored.some(id => assigned.includes(id))) fail(400, '每条待总结来源须分配给主题或明确忽略，不能遗漏或虚构来源');
      // A live annotation may change while an external agent is summarizing.
      // Immutable versions are stable; compare the exact live source before marking it.
      if (sources.some(source => source.versions.includes('current'))) {
        const [current] = memoryVersions(workspaceId, ['current']);
        const live = snapshotSources(workspaceId, current).keys;
        for (const source of sources.filter(source => source.versions.includes('current')))
          if (!live.has(sourceKey(source))) fail(409, '当前批注已变化，请重新准备总结');
      }
    } else if (ignored.length || files.some(file => file.source_ids.length)) fail(400, '标记来源前必须先准备总结批次');
    const existing = memoryFiles(workspaceId);
    if (manualEdit) {
      const original = manualEdit.originalFilename;
      if (original !== null && !existing.some(file => file.filename === original)) fail(404, '原记忆已不存在，请重新读取索引');
      if (existing.some(file => file.filename !== original && file.filename.toLowerCase() === files[0].filename.toLowerCase())) fail(409, '此文件名已被其他主题使用，请更换英文文件名');
    }
    // Rules without annotation citations are legitimate: citations are required
    // only for experience traced to specific summarized annotations. Classify
    // every uncited rule as manual provenance; metadata-only edits keep the
    // stored classification so legacy uncertainty is never silently relabeled.
    for (const file of files) {
      const original = manualEdit ? existing.find(item => item.filename === manualEdit.originalFilename) : undefined;
      file.manual_rules = original?.content === file.content ? original.manual_rules : uncitedMemoryRules(file.content);
    }
    const merged = existing.filter(file => !deleted.includes(file.filename) && !names.includes(file.filename)).concat(files);
    validateMemoryCitations(workspaceId, files, merged, sources);
    if (merged.length > 100 || merged.reduce((sum, file) => sum + file.content.length, 0) > 1000000) fail(400, '记忆总量超过限制，请合并重复主题并精简内容');
    if (!files.length && !deleted.length && !sources.length) fail(400, '没有可提交的更新');
    for (const filename of deleted) {
      if (!existing.some(file => file.filename === filename)) fail(404, '待删除的记忆文件不存在');
      db.prepare('DELETE FROM workspace_memories WHERE workspace_id=? AND filename=?').run(workspaceId, filename);
    }
    for (const file of files) db.prepare(`INSERT INTO workspace_memories(workspace_id,filename,title,description,content,manual_rules,updated_at,updated_by) VALUES(?,?,?,?,?,?,?,?)
      ON CONFLICT(workspace_id,filename) DO UPDATE SET title=excluded.title,description=excluded.description,content=excluded.content,manual_rules=excluded.manual_rules,updated_at=excluded.updated_at,updated_by=excluded.updated_by`)
      .run(workspaceId, file.filename, file.title, file.description, file.content, JSON.stringify(file.manual_rules), stamp, userId);
    for (const source of sources) db.prepare(`INSERT INTO workspace_memory_sources(workspace_id,comment_id,fingerprint,versions,summarized_at,batch_id) VALUES(?,?,?,?,?,?)
      ON CONFLICT(workspace_id,comment_id,fingerprint) DO UPDATE SET versions=excluded.versions,summarized_at=excluded.summarized_at,batch_id=excluded.batch_id`)
      .run(workspaceId, source.comment_id, source.fingerprint, JSON.stringify(source.versions), stamp, input.batch_id);
    if (!jobId && sources.length) {
      const known = summarizedSourceKeys(workspaceId);
      const waiting = db.prepare("SELECT id,version_id FROM workspace_memory_jobs WHERE workspace_id=? AND force=0 AND status IN ('queued','failed')").all(workspaceId);
      if (waiting.length) {
        const versions = new Map(memoryVersions(workspaceId, waiting.map(job => job.version_id)).map(version => [version.id, version]));
        for (const job of waiting) {
          if (!pendingSourceKeys(workspaceId, versions.get(job.version_id), known).length)
            db.prepare("UPDATE workspace_memory_jobs SET status='done',error=NULL,updated_at=? WHERE id=?").run(stamp, job.id);
        }
      }
    }
    if (jobId) {
      const job = db.prepare("SELECT * FROM workspace_memory_jobs WHERE id=? AND workspace_id=? AND status='running'").get(jobId, workspaceId);
      if (!job) fail(409, '后台总结已停止，请重新读取记忆');
      if (job.automatic && !db.prepare('SELECT enabled FROM workspace_memory_settings WHERE workspace_id=?').get(workspaceId)?.enabled) fail(409, '自动沉淀已关闭，本次结果未提交');
      const processed = [...new Set([...JSON.parse(job.processed_sources), ...sources.map(source => source.comment_id + ':' + source.fingerprint)])];
      db.prepare('UPDATE workspace_memory_jobs SET processed_sources=? WHERE id=?').run(JSON.stringify(processed), jobId);
    }
    if (batch) db.prepare('UPDATE workspace_memory_batches SET consumed_at=? WHERE id=?').run(stamp, batch.id);
    db.prepare(`INSERT INTO workspace_memory_state(workspace_id,revision,updated_at) VALUES(?,1,?)
      ON CONFLICT(workspace_id) DO UPDATE SET revision=revision+1,updated_at=excluded.updated_at`).run(workspaceId, stamp);
    db.exec('COMMIT');
  } catch (error) { db.exec('ROLLBACK'); throw error; }
  materializeMemories(workspaceId, deleted);
  return { success: true, ...readMemory(workspaceId, userId), summarized_comments: input.batch_id ? JSON.parse(db.prepare('SELECT sources FROM workspace_memory_batches WHERE id=?').get(input.batch_id).sources).length : 0 };
}

export function saveMemoryFile(workspaceId, userId, input) {
  requireWorkspace(userId, workspaceId, 'edit');
  const original = input.original_filename ?? null;
  if (original !== null) memoryFilename(original);
  const file = input.file;
  if (!file || typeof file !== 'object' || Array.isArray(file)) fail(400, '请填写记忆主题、描述、英文文件名和正文');
  if (typeof file.filename !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9_.-]{0,95}\.md$/.test(file.filename)) fail(400, '文件名须使用英文字母、数字、短横线或下划线，并以 .md 结尾');
  const result = updateMemory(workspaceId, userId, {
    expected_memory_revision: input.expected_memory_revision,
    files: [{ filename: file.filename, title: file.title, description: file.description, content: file.content }],
    delete_files: original !== null && original !== file.filename ? [original] : [],
  }, undefined, { originalFilename: original });
  return { ...result, file: readMemory(workspaceId, userId, file.filename) };
}

export function saveMemorySettings(workspaceId, userId, input) {
  requireWorkspace(userId, workspaceId, 'owner');
  if (typeof input.enabled !== 'boolean' || typeof input.model !== 'string' || input.model.length > 200 || /[\r\n\x00-\x1f]/.test(input.model)) fail(400, '自动总结设置无效');
  getDatabase().prepare(`INSERT INTO workspace_memory_settings(workspace_id,enabled,model,user_id,updated_at) VALUES(?,?,?,?,?)
    ON CONFLICT(workspace_id) DO UPDATE SET enabled=excluded.enabled,model=excluded.model,user_id=excluded.user_id,updated_at=excluded.updated_at`)
    .run(workspaceId, +input.enabled, input.model.trim(), userId, now());
  // A configuration change is an explicit retry of previously failed jobs.
  getDatabase().prepare("UPDATE workspace_memory_jobs SET status='queued',error=NULL WHERE workspace_id=? AND automatic=1 AND status='failed'").run(workspaceId);
  return memoryStatus(workspaceId, userId);
}
function queueIdentity(workspaceId) {
  return orderedJobs(workspaceId).find(job => ['queued', 'running', 'failed'].includes(job.status))?.queue_id || randomUUID();
}
function initializeQueuePlans() {
  const db = getDatabase(), queues = new Map();
  for (const job of db.prepare("SELECT * FROM workspace_memory_jobs WHERE queue_id='' AND status!='done' ORDER BY created_at,id").all()) {
    if (!queues.has(job.workspace_id)) queues.set(job.workspace_id, randomUUID());
    const [version] = memoryVersions(job.workspace_id, [job.version_id]);
    const pending = pendingSourceKeys(job.workspace_id, version, summarizedSourceKeys(job.workspace_id), !!job.force);
    const keys = [...new Set([...JSON.parse(job.processed_sources), ...pending])];
    db.prepare('UPDATE workspace_memory_jobs SET queue_id=?,source_keys=? WHERE id=?').run(queues.get(job.workspace_id), JSON.stringify(keys), job.id);
  }
}
export function discoverMemoryJobs() {
  const db = getDatabase();
  const missing = db.prepare(`SELECT s.workspace_id,s.user_id,s.model,c.id,c.created_at AS createdAt
    FROM workspace_memory_settings s JOIN checkpoints c ON c.workspace_id=s.workspace_id
    WHERE s.enabled=1 AND NOT EXISTS (
      SELECT 1 FROM workspace_memory_jobs j WHERE j.workspace_id=s.workspace_id AND j.version_id=c.id
    ) ORDER BY s.workspace_id,julianday(c.created_at),c.rowid`);
  if (!missing.get() && !db.prepare("SELECT 1 FROM workspace_memory_jobs WHERE queue_id='' AND status!='done' LIMIT 1").get()) return;
  const stamp = now();
  db.exec('BEGIN IMMEDIATE');
  try {
    initializeQueuePlans();
    const queues = new Map();
    const insert = db.prepare(`INSERT INTO workspace_memory_jobs(id,workspace_id,version_id,user_id,model,automatic,status,queue_id,source_keys,created_at,updated_at)
      VALUES(?,?,?,?,?,1,'queued',?,?,?,?)`);
    for (const version of missing.all()) {
      const { workspace_id: workspace, user_id: user, model } = version;
      let queue = queues.get(workspace);
      if (!queue) {
        queue = { id: queueIdentity(workspace), known: summarizedSourceKeys(workspace) };
        queues.set(workspace, queue);
      }
      const keys = pendingSourceKeys(workspace, version, queue.known);
      insert.run(randomUUID(), workspace, version.id, user, model, queue.id, JSON.stringify(keys), stamp, stamp);
    }
    db.exec('COMMIT');
  } catch (error) { db.exec('ROLLBACK'); throw error; }
}
export function queueMemorySummary(workspaceId, userId, { version_ids, include_summarized = false, model = '' } = {}) {
  requireWorkspace(userId, workspaceId, 'edit');
  if (typeof model !== 'string' || model.length > 200 || /[\r\n\x00-\x1f]/.test(model) || typeof include_summarized !== 'boolean') fail(400, '总结参数无效');
  const selection = summarySelection(workspaceId, version_ids, include_summarized), db = getDatabase(), stamp = now();
  const versions = selection.version_ids.length ? memoryVersions(workspaceId, selection.version_ids) : [];
  const forced = new Set(selection.force_version_ids);
  let queued = 0;
  db.exec('BEGIN IMMEDIATE');
  try {
    if (db.prepare("SELECT 1 FROM workspace_memory_jobs WHERE workspace_id=? AND status='running'").get(workspaceId)) fail(409, '此工作区正在总结，请等待完成后再更新');
    initializeQueuePlans();
    const queueId = include_summarized ? randomUUID() : queueIdentity(workspaceId);
    if (include_summarized) db.prepare("UPDATE workspace_memory_jobs SET queue_id=? WHERE workspace_id=? AND status IN ('queued','failed')").run(queueId, workspaceId);
    const known = summarizedSourceKeys(workspaceId);
    for (const version of versions) {
      const keys = pendingSourceKeys(workspaceId, version, known, forced.has(version.id));
      if (!keys.length && !forced.has(version.id)) continue;
      db.prepare(`INSERT INTO workspace_memory_jobs(id,workspace_id,version_id,user_id,model,force,automatic,status,queue_id,source_keys,created_at,updated_at) VALUES(?,?,?,?,?,?,0,'queued',?,?,?,?)
        ON CONFLICT(workspace_id,version_id) DO UPDATE SET user_id=excluded.user_id,model=excluded.model,force=excluded.force,automatic=0,status='queued',error=NULL,lease_until=0,processed_sources='[]',queue_id=excluded.queue_id,source_keys=excluded.source_keys,updated_at=excluded.updated_at`)
        .run(randomUUID(), workspaceId, version.id, userId, model.trim(), +forced.has(version.id), queueId, JSON.stringify(keys), stamp, stamp);
      queued++;
    }
    db.exec('COMMIT');
  } catch (error) { db.exec('ROLLBACK'); throw error; }
  return { queued, ...readMemory(workspaceId, userId), ...memoryOverview(workspaceId, userId), message: '后台总结已按版本及批注时间排队，可再次读取查看进度。' };
}
