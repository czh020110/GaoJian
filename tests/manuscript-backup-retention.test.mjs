import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { test } from 'node:test';

test('migrates legacy recovery versions and expires their data without reusing version numbers', async (t) => {
  const data = mkdtempSync(join(tmpdir(), 'gaojian-manuscript-expiry-'));
  process.env.DATA_DIR = data;
  t.after(() => rmSync(data, { recursive: true, force: true }));

  const now = Date.UTC(2026, 11, 8, 12);
  t.mock.method(Date, 'now', () => now);
  const cutoff = now - 48 * 60 * 60 * 1000;
  const snapshots = [
    ['manual', '恢复前自动备份 · 自定义标签', cutoff - 1000, 'checkpoint'],
    ['restored', 'Renamed recovery point', cutoff - 1, 'restore'],
    ['at-cutoff', 'Existing backup', cutoff, 'import'],
    ['unknown', '导入前自动备份 · 无活动记录', cutoff - 2000, null],
    ['same-time-first', 'First of two snapshots', cutoff - 3000, 'restore'],
    ['same-time-second', 'Second of two snapshots', cutoff - 3000, null],
    ['imported', 'Backup before import', cutoff - 4000, 'import'],
  ];
  const legacy = new DatabaseSync(join(data, 'pimaf.sqlite'));
  try {
    legacy.exec(`CREATE TABLE workspaces(id TEXT PRIMARY KEY);
      INSERT INTO workspaces VALUES('main');
      CREATE TABLE checkpoints(id TEXT PRIMARY KEY,label TEXT NOT NULL,payload TEXT NOT NULL,created_at TEXT NOT NULL,actor TEXT NOT NULL,workspace_id TEXT NOT NULL);
      CREATE TABLE activity(id TEXT PRIMARY KEY,kind TEXT NOT NULL,detail TEXT NOT NULL,created_at TEXT NOT NULL,actor TEXT NOT NULL,workspace_id TEXT NOT NULL);
      CREATE TABLE workspace_version_numbers(
        workspace_id TEXT NOT NULL REFERENCES workspaces(id),version_id TEXT PRIMARY KEY REFERENCES checkpoints(id) ON DELETE CASCADE,
        number INTEGER NOT NULL,UNIQUE(workspace_id,number)
      );
      CREATE TRIGGER checkpoint_readable_number AFTER INSERT ON checkpoints BEGIN
        INSERT INTO workspace_version_numbers(workspace_id,version_id,number)
          SELECT NEW.workspace_id,NEW.id,COALESCE(MAX(number),0)+1 FROM workspace_version_numbers WHERE workspace_id=NEW.workspace_id;
      END;
      CREATE TABLE workspace_memory_jobs(workspace_id TEXT NOT NULL,version_id TEXT NOT NULL,PRIMARY KEY(workspace_id,version_id));
      PRAGMA user_version=16;`);
    const save = legacy.prepare("INSERT INTO checkpoints VALUES(?,?,?,?,'Author','main')");
    const log = legacy.prepare("INSERT INTO activity VALUES(?,?,'{}',?,'Author','main')");
    for (const [id, label, time, kind] of snapshots) {
      const stamp = new Date(time).toISOString();
      save.run(id, label, JSON.stringify({ id }), stamp);
      if (kind) log.run(id, kind, stamp);
    }
    legacy.exec("INSERT INTO workspace_memory_jobs VALUES('main','manual'),('main','restored');");
  } finally {
    legacy.close();
  }

  const { getDatabase, pruneExpiredManuscriptBackups } = await import('../server/database.mjs');
  const db = getDatabase();
  try {
    assert.equal(db.prepare('PRAGMA user_version').get().user_version, 17);
    const rows = db.prepare('SELECT id FROM checkpoints WHERE automatic_backup=1 ORDER BY id').all();
    assert.deepEqual(rows.map(row => row.id), ['at-cutoff', 'imported', 'restored']);
    db.exec(`INSERT INTO workspace_version_summaries VALUES
      ('main','restored','test','',1,'{}'),('main','manual','test','',1,'{}');`);
    assert.equal(pruneExpiredManuscriptBackups(), 2);
    assert.equal(pruneExpiredManuscriptBackups(), 0);
    const retained = db.prepare('SELECT id FROM checkpoints ORDER BY id').all();
    assert.deepEqual(retained.map(row => row.id), ['at-cutoff', 'manual', 'same-time-first', 'same-time-second', 'unknown']);
    assert.equal(db.prepare('SELECT payload FROM checkpoints WHERE id=?').get('manual').payload, '{"id":"manual"}');
    assert.deepEqual(db.prepare('SELECT version_id FROM workspace_memory_jobs').all().map(row => row.version_id), ['manual']);
    assert.deepEqual(db.prepare('SELECT version_id FROM workspace_version_summaries').all().map(row => row.version_id), ['manual']);

    const number = db.prepare('SELECT number FROM workspace_version_numbers WHERE workspace_id=? AND version_id=?');
    assert.equal(number.get('main', 'imported').number, snapshots.length);
    assert.equal(number.get('main', 'manual').number, 1);
    db.prepare("INSERT INTO checkpoints(id,label,payload,created_at,actor,workspace_id) VALUES('next','Next','{}',?,'Author','main')")
      .run(new Date(now).toISOString());
    assert.equal(number.get('main', 'next').number, snapshots.length + 1);
    assert.deepEqual(db.prepare('PRAGMA foreign_key_check').all(), []);
  } finally {
    db.close();
    delete globalThis.__piMafDatabase;
  }
});
