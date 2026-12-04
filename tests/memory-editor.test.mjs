import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, existsSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createHash } from 'node:crypto';

const data = mkdtempSync(join(tmpdir(), 'gaojian-memory-editor-'));
process.env.DATA_DIR = data;
const { getDatabase } = await import('../server/database.mjs');
const { saveMemoryFile, readMemory, updateMemory, prepareMemorySummary, readMemoryReference } = await import('../server/memory-store.mjs');
let db = getDatabase(); const checks = [];
const file = { filename: 'wording.md', title: '措辞选择', description: '记录可复用的措辞取舍。', content: '- 优先使用能说明具体动作的动词。' };
const save = (entry, original = null, revision = readMemory('main', '1').revision, user = '1', workspace = 'main') => saveMemoryFile(workspace, user, { file: entry, original_filename: original, expected_memory_revision: revision });
const folder = join(data, 'memories', createHash('sha256').update('main').digest('hex'));
try {
  db.prepare('INSERT INTO workspace_memories(workspace_id,filename,title,description,content,updated_at,updated_by) VALUES(?,?,?,?,?,?,?)')
    .run('main', 'legacy.md', '旧总结', '无逐条来源的旧总结。', '- An existing legacy preference.', '2024-01-01', '1');
  const legacy = db.prepare('SELECT content FROM workspace_memories WHERE filename=?').get('legacy.md').content;
  db.exec('ALTER TABLE workspace_memories DROP COLUMN manual_rules; PRAGMA user_version=14;');
  db.close(); delete globalThis.__piMafDatabase; db = getDatabase();
  assert.equal(db.prepare('PRAGMA user_version').get().user_version, 15);
  assert.equal(readMemory('main', '1', 'legacy.md').content, legacy);
  assert.equal(readMemory('main', '1', 'legacy.md').uncited_rules, 1);
  checks.push('v14 migration preserves existing memory text and does not invent manual provenance');

  const created = save(file);
  assert.equal(created.revision, 1); assert.equal(created.file.content, file.content);
  assert.deepEqual(created.file.manual_rules, [file.content]); assert.equal(created.file.uncited_rules, 0);
  assert.equal(created.files.find(item => item.filename === file.filename).manual_rule_count, 1);
  assert(!JSON.stringify(created.files).includes(file.content), 'indexes must not expose body via provenance');
  assert.equal(readFileSync(join(folder, file.filename), 'utf8'), file.content);
  assert.equal(db.prepare('SELECT count(*) AS n FROM workspace_memory_sources').get().n, 0);
  checks.push('manual creation needs no annotation/model and persists Markdown without changing summary markers or leaking bodies in indexes');

  const renamed = { ...file, filename: 'verb-choice.md', title: '动词选择', description: '用动词准确表达动作。', content: '- 用动词明确描述动作，避免空泛名词。' };
  const changed = save(renamed, file.filename);
  assert.equal(changed.revision, 2); assert.equal(changed.file.title, renamed.title); assert.equal(changed.file.description, renamed.description);
  assert(!existsSync(join(folder, file.filename))); assert.equal(readFileSync(join(folder, renamed.filename), 'utf8'), renamed.content);
  assert.match(changed.index, /\[动词选择\]\(verb-choice.md\)/);
  assert.throws(() => readMemory('main', '1', file.filename), { status: 404 });
  const snapshot = readMemory('main', '1');
  assert.throws(() => save({ ...renamed, filename: 'legacy.md' }, renamed.filename), { status: 409 });
  assert.throws(() => save({ ...file, filename: 'VERB-CHOICE.md' }), { status: 409 });
  assert.throws(() => save(renamed, renamed.filename, 1), { status: 409 });
  assert.deepEqual(readMemory('main', '1'), snapshot);
  for (const filename of ['../escape.md', 'index.md', 'Index.md', '目录.md', 'no-extension', 'two..dots.md']) assert.throws(() => save({ ...file, filename }), { status: 400 });
  for (const content of [' ', '# Only a title']) assert.throws(() => save({ ...file, filename: 'invalid.md', content }), { status: 400 });
  assert.throws(() => save({ ...file, filename: 'missing.md' }, 'not-here.md'), { status: 404 });
  assert.deepEqual(readMemory('main', '1'), snapshot);
  checks.push('four editable fields and rename commit together; collisions, paths, stale revisions and invalid bodies leave all files unchanged');

  db.prepare('INSERT INTO checkpoints(id,label,payload,created_at,actor,workspace_id) VALUES(?,?,?,?,?,?)').run('review', 'Review', JSON.stringify({ comments: [{ id: 'note', body: '首次写出全称。', resolution: '已在首次出现时写出全称。', resolvedAt: '2024-01-02', createdAt: '2024-01-01', actor: 'Author' }] }), '2024-01-03', 'Author', 'main');
  const history = db.prepare('SELECT * FROM checkpoints').all();
  const batch = prepareMemorySummary('main', '1'), ref = batch.sources[0].source_id;
  const mixed = renamed.content + `\n\n- 首次出现术语时给出全称。[${ref}](#memory-${ref})`;
  updateMemory('main', '1', { expected_memory_revision: batch.revision, batch_id: batch.batch_id, files: [{ ...renamed, content: mixed, source_ids: [ref] }] });
  assert.equal(readMemory('main', '1', renamed.filename).uncited_rules, 0);
  assert.deepEqual(readMemory('main', '1', renamed.filename).manual_rules, [renamed.content]);
  const current = readMemory('main', '1').revision;
  // Client-claimed provenance is ignored; uncited rules are classified server-side.
  updateMemory('main', '1', { expected_memory_revision: current, files: [{ ...renamed, content: mixed + '\n\n- Invented uncited rule.', manual_rules: [] }] });
  assert.deepEqual(readMemory('main', '1', renamed.filename).manual_rules, [renamed.content, '- Invented uncited rule.']);
  const again = save({ ...renamed, filename: 'clear-verbs.md', content: mixed }, renamed.filename);
  assert.deepEqual(again.file.citations, [ref]); assert.deepEqual(again.file.manual_rules, [renamed.content]);
  assert.equal(readMemoryReference('main', '1', ref).resolution, '已在首次出现时写出全称。');
  assert.deepEqual(db.prepare('SELECT * FROM checkpoints').all(), history);
  checks.push('uncited rules are allowed and classified server-side as manual provenance; renaming preserves annotation evidence and retained history');

  const before = readMemory('main', '1', 'legacy.md');
  save({ ...before, filename: 'legacy-renamed.md', title: '旧总结改名' }, before.filename);
  const after = readMemory('main', '1', 'legacy-renamed.md');
  assert.equal(after.content, legacy); assert.equal(after.uncited_rules, 1); assert.deepEqual(after.manual_rules, []);
  db.prepare('INSERT INTO workspaces(id,name,created_at) VALUES(?,?,?)').run('other', 'Other', '2024-01-01');
  assert.throws(() => save({ ...file, content: `A foreign reference. [${ref}](#memory-${ref})` }, null, 0, '1', 'other'), { status: 400 });
  db.prepare('INSERT INTO workspace_members(workspace_id,user_id,can_edit,created_at) VALUES(?,?,?,?)').run('main', 'reader', 0, '2024-01-01');
  assert.throws(() => save(file, null, readMemory('main', '1').revision, 'reader'), { status: 403 });
  assert.throws(() => save(file, null, 0, 'outsider'), { status: 403 });
  db.prepare('UPDATE workspace_members SET can_edit=1 WHERE user_id=?').run('reader');
  save({ ...file, content: '- 在小节中先说明适用条件。' }, null, readMemory('main', '1').revision, 'reader');
  db.close(); delete globalThis.__piMafDatabase; db = getDatabase();
  assert.equal(readMemory('main', '1', 'clear-verbs.md').content, mixed);
  assert.deepEqual(readMemory('main', '1', 'clear-verbs.md').manual_rules, [renamed.content]);
  checks.push('metadata-only edits preserve legacy uncertainty; access rules and workspace boundaries hold, and manual provenance survives restart');
  console.log(JSON.stringify({ passed: checks.length, checks }, null, 2));
} finally { db.close(); delete globalThis.__piMafDatabase; rmSync(data, { recursive: true, force: true }); }
