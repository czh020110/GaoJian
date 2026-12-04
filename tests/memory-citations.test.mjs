import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const data = mkdtempSync(join(tmpdir(), 'gaojian-citations-'));
process.env.DATA_DIR = data;
const { getDatabase } = await import('../server/database.mjs');
const { prepareMemorySummary, updateMemory, readMemory, readMemoryReference, memoryStatus, MEMORY_INSTRUCTIONS, MEMORY_RULES_VERSION } = await import('../server/memory-store.mjs');
const { annotationNumber, versionNumber } = await import('../server/reference-identifiers.mjs');
let db = getDatabase(); const checks = [];
const old = { id: 'same-note', blockId: 'paragraph', lang: 'en', quote: 'training alignment', body: 'Should this mechanism be removed?', resolution: 'Keep it and state that it is used only during training.', resolvedAt: '2024-01-02T09:00:00Z', resolvedBy: 'Author', actor: 'Reviewer', origin: 'human', createdAt: '2024-01-01T09:00:00Z' };
const latest = { ...old, resolution: 'State the training scope; do not claim it runs at inference.', resolvedAt: '2024-02-02T09:00:00Z' };
const retain = (id, comments, date) => db.prepare('INSERT INTO checkpoints(id,label,payload,created_at,actor,workspace_id) VALUES(?,?,?,?,?,?)').run(id, id, JSON.stringify({ comments }), date, 'Author', 'main');
const cite = id => `[${id}](#memory-${id})`;
const file = (content, ids = []) => ({ filename: 'training-scope.md', title: '训练机制适用阶段', description: '明确训练机制与推理阶段的边界。', content, source_ids: ids });
try {
  // Exercise the real v13 -> v14 migration, including time-based backfill.
  db.exec('ALTER TABLE workspace_memories DROP COLUMN manual_rules; DROP TRIGGER checkpoint_readable_number; DROP TABLE workspace_version_numbers; DROP TABLE workspace_annotation_numbers; DROP TABLE workspace_memory_references; PRAGMA user_version=13;');
  retain('a-newer', [latest], '2024-02-03T00:00:00Z'); retain('z-older', [old], '2024-01-03T00:00:00Z');
  const history = db.prepare('SELECT * FROM checkpoints ORDER BY id').all();
  db.close(); delete globalThis.__piMafDatabase; db = getDatabase();
  assert.equal(versionNumber('main', 'z-older'), 'V001'); assert.equal(versionNumber('main', 'a-newer'), 'V002');
  retain('next-version', [], '2024-03-01T00:00:00Z'); assert.equal(versionNumber('main', 'next-version'), 'V003');
  assert.deepEqual(db.prepare("SELECT * FROM checkpoints WHERE id!='next-version' ORDER BY id").all(), history);
  checks.push('readable version numbers backfill by time, increment automatically and leave retained snapshots unchanged');

  let batch = prepareMemorySummary('main', '1', { max_comments: 1 });
  assert.equal(batch.instructions, readFileSync('skills/gaojian/references/memory-rules.md', 'utf8').trim());
  assert.equal(batch.instructions, MEMORY_INSTRUCTIONS); assert.equal(batch.rules_version, MEMORY_RULES_VERSION);
  const first = batch.sources[0]; assert.match(first.source_id, /^R\d{3,}$/); assert.match(first.annotation_number, /^C\d{3,}$/);
  assert.equal(first.body, old.body); assert.equal(first.resolution, old.resolution); assert(first.completed);
  assert.equal(first.version_refs[0].number, 'V001');
  const update = files => updateMemory('main', '1', { expected_memory_revision: batch.revision, batch_id: batch.batch_id, files });
  assert.throws(() => update([file('Keep the mechanism.', [first.source_id])]), { status: 400 });
  assert.throws(() => update([file('Keep the mechanism. ' + cite('R999'), [first.source_id])]), { status: 400 });
  assert.equal(readMemory('main', '1').revision, 0); assert.equal(db.prepare('SELECT count(*) AS n FROM workspace_memory_sources').get().n, 0);
  const oldBody = '- Keep the mechanism and state its training-only scope. ' + cite(first.source_id);
  update([file(oldBody, [first.source_id])]);
  assert.equal(readMemory('main', '1', 'training-scope.md').uncited_rules, 0);
  assert.deepEqual(readMemory('main', '1', 'training-scope.md').citations, [first.source_id]);
  assert(!oldBody.includes(old.body)); assert(!oldBody.includes(old.resolution));
  const evidence = readMemoryReference('main', '1', first.source_id);
  assert.equal(evidence.body, old.body); assert.equal(evidence.resolution, old.resolution); assert.equal(evidence.completed_by, 'Author');
  checks.push('one canonical policy and short citations carry paired problem/result; missing or fabricated citations reject atomically');

  batch = prepareMemorySummary('main', '1', { continue_from_batch_id: batch.batch_id });
  const second = batch.sources[0]; assert.equal(second.annotation_number, first.annotation_number); assert.notEqual(second.source_id, first.source_id);
  assert.equal(second.version_refs[0].number, 'V002'); assert.equal(second.resolution, latest.resolution);
  assert(!Object.hasOwn(batch, 'existing_sources'));
  assert(!JSON.stringify(batch).includes(old.resolution));
  const newBody = '- Explain training scope without claiming inference execution. ' + cite(second.source_id);
  update([file(newBody, [second.source_id])]);
  assert.equal(readMemory('main', '1').files.length, 1); assert.equal(readMemory('main', '1', 'training-scope.md').content, newBody);
  assert.equal(readMemoryReference('main', '1', first.source_id).resolution, old.resolution);
  db.prepare('DELETE FROM workspace_memory_batches').run();
  assert.equal(readMemoryReference('main', '1', second.source_id).resolution, latest.resolution);
  assert.equal(memoryStatus('main', '1').versions[0].notes[0].number, first.annotation_number);
  checks.push('newer result replaces an old rule in the same topic; references survive expired batches and preserve earlier results');

  const current = { ...latest, resolution: 'A draft answer that has not been accepted.' }; delete current.resolvedAt;
  db.prepare('INSERT INTO documents(id,revision,payload,last_operation,updated_at) VALUES(?,4,?,?,?)').run('main', JSON.stringify({ comments: [current] }), 'test', '2024-03-02T00:00:00Z');
  const live = prepareMemorySummary('main', '1', { version_ids: ['current'] });
  const draft = live.sources.find(source => !source.completed); assert(draft); assert.equal(draft.resolution, current.resolution);
  db.prepare('UPDATE documents SET payload=?,revision=5 WHERE id=?').run('{"comments":[]}', 'main');
  assert.equal(readMemoryReference('main', '1', draft.source_id).resolution, current.resolution);
  assert.equal(readMemoryReference('main', '1', draft.source_id).completed, false);
  assert.throws(() => updateMemory('main', '1', { expected_memory_revision: 2, batch_id: live.batch_id, files: [], ignored_sources: live.sources.map(s => s.source_id) }), { status: 409 });
  assert.throws(() => updateMemory('main', '1', { expected_memory_revision: 2, files: [file(newBody), { ...file(newBody), filename: 'duplicate.md' }] }), { status: 400 });
  // Citations are provenance, not formatting: rules without annotation
  // evidence are allowed and honestly classified as manual additions.
  updateMemory('main', '1', { expected_memory_revision: 2, files: [file(newBody + '\n\n- A general rule unrelated to a specific annotation.')] });
  const mixed = readMemory('main', '1', 'training-scope.md');
  assert.deepEqual(mixed.manual_rules, ['- A general rule unrelated to a specific annotation.']);
  assert.equal(mixed.uncited_rules, 0); assert.deepEqual(mixed.citations, [second.source_id]);
  checks.push('draft results remain explicitly uncompleted; changed live batches and duplicated topics reject; uncited rules stay allowed as manual additions');

  db.prepare('INSERT INTO workspaces(id,name,created_at) VALUES(?,?,?)').run('other', 'Other', '2024-01-01');
  assert.throws(() => readMemoryReference('other', '1', first.source_id), { status: 404 });
  assert.throws(() => readMemoryReference('main', 'outsider', first.source_id), { status: 403 });
  const stableNumber = annotationNumber('main', old.id);
  db.close(); delete globalThis.__piMafDatabase; db = getDatabase();
  assert.equal(annotationNumber('main', old.id), stableNumber); assert.equal(readMemoryReference('main', '1', first.source_id).body, old.body);
  // Old files lack per-rule attribution. Expose that honestly, never invent it.
  db.prepare('UPDATE workspace_memories SET content=? WHERE workspace_id=?').run('An old rule without verified inline citations.', 'main');
  assert.equal(readMemory('main', '1', 'training-scope.md').uncited_rules, 1);
  const originalRefs = db.prepare('SELECT count(*) AS count FROM workspace_memory_references').get().count;
  const recovery = prepareMemorySummary('main', '1');
  assert.equal(recovery.batch_id, null); assert(!Object.hasOwn(recovery, 'existing_sources'));
  assert.equal(db.prepare('SELECT count(*) AS count FROM workspace_memory_references').get().count, originalRefs);
  const replay = prepareMemorySummary('main', '1', { version_ids: ['z-older'], include_summarized: true, max_comments: 1 });
  assert.equal(replay.sources[0].source_id, first.source_id); assert.equal(replay.sources[0].resolution, old.resolution);
  assert.equal(readMemory('main', '1', 'training-scope.md').content, 'An old rule without verified inline citations.');
  checks.push('workspace/access isolation and restart preserve IDs; legacy citations can be reviewed via explicit replay without bundling history');
  console.log(JSON.stringify({ passed: checks.length, checks }, null, 2));
} finally { db.close(); delete globalThis.__piMafDatabase; rmSync(data, { recursive: true, force: true }); }
