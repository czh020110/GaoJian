import { getDatabase } from './database.mjs';
import { requireWorkspace } from './collaboration.mjs';
import { annotationNumber, readableNumber } from './reference-identifiers.mjs';

const fail = (status, message) => { throw Object.assign(new Error(message), { status }); };
export function citationIds(content) {
  return [...new Set([...content.matchAll(/\[(R\d{3,})\]\(#memory-\1\)/g)].map(match => match[1]))];
}
export function ruleBlocks(content) {
  const rules = []; let current = '', code = false;
  const flush = () => { if (current.trim()) rules.push(current.trim()); current = ''; };
  for (const line of content.split('\n')) {
    if (/^\s*```/.test(line)) { code = !code; current += '\n' + line; continue; }
    if (code) { current += '\n' + line; continue; }
    if (/^\s*#{1,6}\s/.test(line)) { flush(); continue; }
    if (!line.trim()) { flush(); continue; }
    if (/^\s*(?:[-*+] |\d+[.)] )/.test(line)) flush();
    current += (current ? '\n' : '') + line;
  }
  flush(); return rules;
}
export function uncitedMemoryRules(content) {
  return ruleBlocks(content).filter(rule => !citationIds(rule).length || !/\[R\d{3,}\]\(#memory-R\d{3,}\)\s*[。.!！?？]*$/.test(rule));
}
export function memoryCitationInfo(content, manualRules = []) {
  return { citations: citationIds(content), uncited_rules: uncitedMemoryRules(content).filter(rule => !manualRules.includes(rule)).length };
}
export function saveMemoryReference(workspaceId, source) {
  const db = getDatabase(), annotation = annotationNumber(workspaceId, source.comment_id);
  const { source_id: _sourceId, summarized: _summarized, ...snapshot } = source;
  const payload = { ...snapshot, annotation_number: annotation };
  db.prepare(`INSERT INTO workspace_memory_references(workspace_id,number,comment_id,fingerprint,payload,created_at)
    SELECT ?,COALESCE(MAX(number),0)+1,?,?,?,? FROM workspace_memory_references WHERE workspace_id=?
    ON CONFLICT(workspace_id,comment_id,fingerprint) DO NOTHING`)
    .run(workspaceId, source.comment_id, source.fingerprint, JSON.stringify(payload), new Date().toISOString(), workspaceId);
  const row = db.prepare('SELECT number,payload FROM workspace_memory_references WHERE workspace_id=? AND comment_id=? AND fingerprint=?').get(workspaceId, source.comment_id, source.fingerprint);
  const old = JSON.parse(row.payload), refs = new Map((old.version_refs || []).map(version => [version.id, version]));
  for (const version of source.version_refs || []) if (!refs.has(version.id)) refs.set(version.id, version);
  if (refs.size !== (old.version_refs || []).length) db.prepare('UPDATE workspace_memory_references SET payload=? WHERE workspace_id=? AND number=?')
    .run(JSON.stringify({ ...old, versions: [...refs.keys()], version_refs: [...refs.values()] }), workspaceId, row.number);
  return readableNumber('R', row.number);
}
export function readMemoryReference(workspaceId, userId, referenceId) {
  requireWorkspace(userId, workspaceId);
  if (typeof referenceId !== 'string' || !/^R\d{3,}$/.test(referenceId)) fail(400, '请填写有效的引用编号，如 R001');
  const row = getDatabase().prepare('SELECT payload FROM workspace_memory_references WHERE workspace_id=? AND number=?').get(workspaceId, Number(referenceId.slice(1)));
  if (!row) fail(404, '此工作区不存在该批注引用');
  const { fingerprint: _fingerprint, ...source } = JSON.parse(row.payload);
  const versions = source.version_refs || [];
  const content = `### ${referenceId} · ${source.annotation_number}\n\n${versions.map(version => `${version.number || '工作稿'} · ${version.label}`).join(' / ')}\n\n${source.quote ? '> ' + source.quote.replaceAll('\n', '\n> ') + '\n\n' : ''}**原批注**\n\n${source.body}\n\n**${source.completed ? '处理结果' : '处理结果草稿'}**\n\n${source.resolution || '无处理结果'}\n\n${source.author || ''}${source.created_at ? ' · ' + source.created_at : ''}${source.completed_at ? '\n\n完成：' + [source.completed_provider, source.completed_by, source.completed_at].filter(Boolean).join(' · ') : ''}`;
  return { reference_id: referenceId, ...source, content };
}
export function validateMemoryCitations(workspaceId, files, merged, sources) {
  const db = getDatabase(), rules = new Map();
  for (const file of files) {
    const cited = new Set(citationIds(file.content));
    if (!ruleBlocks(file.content).length) fail(400, '记忆正文须包含具体规则，不能只有标题');
    for (const id of cited) if (!db.prepare('SELECT 1 FROM workspace_memory_references WHERE workspace_id=? AND number=?').get(workspaceId, Number(id.slice(1)))) fail(400, '引用不存在于此工作区：' + id);
    // Citations are optional for rules without annotation evidence, but every
    // source assigned from a summary batch is a concrete annotation and must
    // stay traceable inside the topic it supports.
    for (const id of file.source_ids) if (!cited.has(id)) fail(400, '分配给主题的来源必须出现在规则引用中：' + id);
    // Preserve support when rewriting an existing topic, including merges.
    for (const id of cited) if (sources.some(source => source.source_id === id) && !file.source_ids.includes(id)) fail(400, '使用本批引用时须把它分配给该主题：' + id);
  }
  for (const file of merged) for (const rule of ruleBlocks(file.content)) {
    const normalized = rule.replace(/\[R\d+\]\(#memory-R\d+\)/g, '').replace(/^\s*(?:[-*+] |\d+[.)] )/, '').replace(/[\s\p{P}\p{S}]/gu, '').toLowerCase();
    if (!normalized) continue;
    if (rules.has(normalized) && (files.some(item => item.filename === file.filename) || files.some(item => item.filename === rules.get(normalized)))) fail(400, '发现重复规则，请合并到已有主题并整合引用');
    rules.set(normalized, file.filename);
  }
}
