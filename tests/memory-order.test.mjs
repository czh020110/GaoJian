import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const folder = mkdtempSync(join(tmpdir(), 'gaojian-memory-order-'));
process.env.DATA_DIR = folder;
const { getDatabase } = await import('../server/database.mjs');
const { prepareMemorySummary, updateMemory, memoryOverview, memoryStatus, queueMemorySummary, discoverMemoryJobs } = await import('../server/memory-store.mjs');
let db = getDatabase(), passed = 0;
const note = (id, body, createdAt) => ({ id, body, createdAt, blockId: 'b1', lang: 'en', origin: 'human' });
const early = note('early', 'Older early preference', '2025-01-01T09:00:00Z');
const late = note('late', 'Older late preference', '2025-01-03T09:00:00Z');
const revised = { ...early, body: 'Newer replacement preference' };
const newest = note('newest', 'Newest preference', '2025-02-01T09:00:00Z');
function seed(workspace, current = false) {
  db.prepare('INSERT INTO workspaces(id,name,created_at) VALUES(?,?,?)').run(workspace, workspace, '2025-01-01');
  const add = (id, comments, stamp) => db.prepare('INSERT INTO checkpoints(id,label,payload,created_at,actor,workspace_id) VALUES(?,?,?,?,?,?)').run(workspace + '-' + id, id, JSON.stringify({ comments }), stamp, 'Test author', workspace);
  // Deliberately insert the newer version first and give it an earlier ID.
  add('a-new', [newest, revised], '2025-02-10T09:00:00Z');
  add('z-old', [late, early], '2025-01-10T09:00:00Z');
  if (current) db.prepare('INSERT INTO documents(id,revision,payload,last_operation,updated_at) VALUES(?,1,?,?,?)').run(workspace, JSON.stringify({ comments: [newest, revised, note('live', 'Unretained preference', '2025-03-01T09:00:00Z')] }), 'test', '2025-03-02T09:00:00Z');
}
function commit(workspace, batch, jobId) {
  return updateMemory(workspace, '1', { expected_memory_revision: batch.revision, batch_id: batch.batch_id, files: [], ignored_sources: batch.sources.map(source => source.source_id) }, jobId);
}
try {
  // Recreate the v12 layout, then verify the additive migration keeps its rows.
  db.exec("ALTER TABLE workspace_memories DROP COLUMN manual_rules; DROP TRIGGER checkpoint_readable_number; DROP TABLE workspace_version_numbers; DROP TABLE workspace_annotation_numbers; DROP TABLE workspace_memory_references; DROP INDEX workspace_memory_queue; ALTER TABLE workspace_memory_jobs DROP COLUMN queue_id; ALTER TABLE workspace_memory_jobs DROP COLUMN source_keys; PRAGMA user_version=12;");
  db.prepare('INSERT INTO checkpoints(id,label,payload,created_at,actor,workspace_id) VALUES(?,?,?,?,?,?)').run('migration-fixture', 'Saved review', '{"comments":[]}', '2024-01-01', 'Test author', 'main');
  db.close(); delete globalThis.__piMafDatabase; db = getDatabase();
  assert.equal(db.prepare('PRAGMA user_version').get().user_version, 15);
  assert.equal(db.prepare('SELECT payload FROM checkpoints WHERE id=?').get('migration-fixture').payload, '{"comments":[]}');
  passed++;

  seed('External lab', true);
  let batch = prepareMemorySummary('External lab', '1', { version_ids: ['External lab-a-new'], max_comments: 1 });
  assert.equal(batch.sources[0].comment_id, 'early');
  assert.equal(batch.remaining, 3, 'selecting a new version includes pending older sources');
  assert.deepEqual(memoryOverview('External lab', '1').coverage, { total: 5, completed: 0, remaining: 5 });
  assert.deepEqual(memoryOverview('External lab', '1').progress, { active: true, running: true, total: 4, completed: 0, remaining: 4 });
  const order = [];
  while (batch.batch_id) {
    order.push(batch.sources[0].body);
    commit('External lab', batch);
    const progress = memoryOverview('External lab', '1').progress;
    assert.equal(progress.completed, batch.remaining ? order.length : 0);
    if (!batch.next_batch_args) break;
    batch = prepareMemorySummary('External lab', '1', batch.next_batch_args);
  }
  assert.deepEqual(order, [early.body, late.body, revised.body, newest.body]);
  assert.equal(memoryOverview('External lab', '1').progress.active, false);
  assert.deepEqual(memoryOverview('External lab', '1').coverage, { total: 5, completed: 4, remaining: 1 });
  passed++;

  batch = prepareMemorySummary('External lab', '1', { version_ids: ['External lab-z-old'], include_summarized: true, max_comments: 1 });
  const replay = [];
  while (batch.batch_id) {
    replay.push(batch.sources[0].body);
    commit('External lab', batch);
    if (!batch.next_batch_args) break;
    batch = prepareMemorySummary('External lab', '1', batch.next_batch_args);
  }
  assert.deepEqual(replay, [...order, 'Unretained preference']);
  assert.deepEqual(memoryOverview('External lab', '1').coverage, { total: 5, completed: 5, remaining: 0 });
  assert.deepEqual(memoryStatus('External lab', '1').versions.map(version => version.id), ['External lab-z-old', 'External lab-a-new', 'current']);
  passed++;

  seed('Built-in lab');
  queueMemorySummary('Built-in lab', '1', { version_ids: ['Built-in lab-a-new'] });
  assert.equal(db.prepare('SELECT count(*) AS n FROM workspace_memory_jobs WHERE workspace_id=?').get('Built-in lab').n, 2);
  const job = db.prepare('SELECT * FROM workspace_memory_jobs WHERE version_id=?').get('Built-in lab-z-old');
  db.prepare("UPDATE workspace_memory_jobs SET status='running' WHERE id=?").run(job.id);
  batch = prepareMemorySummary('Built-in lab', '1', { version_ids: [job.version_id], max_comments: 1 }, [], job.id);
  assert.equal(batch.remaining, 1, 'the worker processes only its own version before continuing');
  assert.throws(() => prepareMemorySummary('Built-in lab', '1'), error => error.status === 409);
  commit('Built-in lab', batch, job.id);
  assert.deepEqual(memoryOverview('Built-in lab', '1').progress, { active: true, running: true, total: 4, completed: 1, remaining: 3 });
  db.prepare("UPDATE workspace_memory_jobs SET status='failed' WHERE id=?").run(job.id);
  assert.equal(memoryOverview('Built-in lab', '1').progress.active, false, 'failed older work blocks the queue');
  queueMemorySummary('Built-in lab', '1', { version_ids: [job.version_id], include_summarized: true });
  assert.equal(memoryOverview('Built-in lab', '1').progress.completed, 0, 'a forced replay starts a fresh queue rather than reusing prior progress');
  passed++;

  seed('Automatic lab');
  db.prepare('INSERT INTO workspace_memory_settings(workspace_id,enabled,model,user_id,updated_at) VALUES(?,1,?,?,?)').run('Automatic lab', 'test-model', '1', '2025-04-01');
  discoverMemoryJobs();
  const automatic = db.prepare('SELECT * FROM workspace_memory_jobs WHERE workspace_id=?').all('Automatic lab');
  assert.equal(automatic.length, 2); assert.equal(new Set(automatic.map(item => item.queue_id)).size, 1);
  assert.deepEqual(memoryOverview('Automatic lab', '1').progress, { active: true, running: false, total: 4, completed: 0, remaining: 4 });
  assert.throws(() => memoryOverview('Automatic lab', 'outsider'), error => error.status === 403);
  assert.equal(memoryOverview('main', '1').coverage.total, 0, 'other workspaces never share progress or memory');
  passed++;

  const prepare = db.prepare, payloadReads = [];
  db.prepare = function(sql) {
    if (/^\s*SELECT\b/i.test(sql) && /\bpayload\b/i.test(sql)) payloadReads.push(sql);
    return prepare.call(this, sql);
  };
  try {
    const expected = memoryOverview('Automatic lab', '1');
    discoverMemoryJobs();
    assert.deepEqual(memoryOverview('Automatic lab', '1'), expected);
    assert.deepEqual(payloadReads, [], 'idle discovery and status reuse indexed annotation sources');

    const pending = note('pending', 'A newly retained preference', '2025-05-01');
    db.prepare('INSERT INTO checkpoints(id,label,payload,created_at,actor,workspace_id) VALUES(?,?,?,?,?,?)')
      .run('Automatic lab-next', 'Next', JSON.stringify({ comments: [pending] }), '2025-05-02', 'Test author', 'Automatic lab');
    discoverMemoryJobs();
    assert.equal(payloadReads.length, 1, 'discovery reads only the newly retained version');
    assert.equal(memoryOverview('Automatic lab', '1').coverage.total, 5);
    assert.equal(payloadReads.length, 1, 'overview reuses the new version projection');

    db.prepare('INSERT INTO documents(id,revision,payload,last_operation,updated_at) VALUES(?,1,?,?,?)')
      .run('Automatic lab', JSON.stringify({ comments: [pending] }), 'test', '2025-05-03');
    assert.equal(memoryOverview('Automatic lab', '1').coverage.total, 5);
    db.prepare('UPDATE documents SET revision=2,payload=? WHERE id=?')
      .run(JSON.stringify({ comments: [{ ...pending, body: 'Edited live preference' }] }), 'Automatic lab');
    assert.equal(memoryOverview('Automatic lab', '1').coverage.total, 6);
    assert.equal(payloadReads.length, 3, 'two live revisions each load just their own annotation projection');
    passed++;
  } finally { db.prepare = prepare; }
  console.log(JSON.stringify({ passed, additiveMigration: true, externalOrdering: true, replayNewerOpinions: true, coverageDeduplication: true, persistentQueueCounts: true, isolation: true, incrementalSnapshotReads: true }));
} finally { db.close(); delete globalThis.__piMafDatabase; rmSync(folder, { recursive: true, force: true }); }
