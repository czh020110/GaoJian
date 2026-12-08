import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { test } from 'node:test';

test('rotates only expired scheduled backups after completing a fresh copy', async (t) => {
  const data = mkdtempSync(join(tmpdir(), 'gaojian-backup-retention-'));
  process.env.DATA_DIR = data;
  t.after(() => rmSync(data, { recursive: true, force: true }));
  const { backupDatabase, getDatabase } = await import('../server/database.mjs');
  const db = getDatabase();
  try {
    const now = Date.UTC(2026, 11, 8, 12);
    t.mock.method(Date, 'now', () => now);
    const folder = join(data, 'backups');
    mkdirSync(folder);
    const snapshot = (time, label) => join(folder, `${new Date(time).toISOString().replaceAll(':', '-')}-${label}.sqlite`);
    const cutoff = now - 48 * 60 * 60 * 1000;
    const old = snapshot(cutoff - 1, 'auto');
    const orphanKey = `${snapshot(cutoff - 2, 'auto')}.key`;
    const keep = [snapshot(cutoff, 'auto'), snapshot(cutoff + 1, 'auto'),
      snapshot(cutoff - 1, 'manual'), snapshot(cutoff - 1, 'before-upgrade')];
    const unrelated = join(folder, 'reference-auto.sqlite');
    const key = Buffer.alloc(32, 7);
    for (const file of [old, ...keep]) {
      writeFileSync(file, 'backup fixture');
      writeFileSync(`${file}.key`, key);
    }
    writeFileSync(orphanKey, key);
    writeFileSync(unrelated, 'backup fixture');
    writeFileSync(join(data, 'agent-secret.key'), key);
    db.prepare('INSERT INTO checkpoints(id,workspace_id,label,payload,actor,created_at) VALUES(?,?,?,?,?,?)')
      .run('retained-version', 'main', 'A retained version', '{}', 'Fixture', '2026-12-08');

    const manual = await backupDatabase('manual');
    assert.ok(existsSync(old), 'manual backups should leave scheduled backups alone');

    const automatic = snapshot(now, 'auto');
    mkdirSync(`${automatic}.key`);
    await assert.rejects(backupDatabase(), { code: 'EISDIR' });
    assert.ok(existsSync(old) && existsSync(`${old}.key`), 'a failed backup must preserve the existing recovery point');
    rmSync(`${automatic}.key`, { recursive: true });

    assert.equal(await backupDatabase(), automatic);
    for (const file of [old, `${old}.key`, orphanKey]) assert.ok(!existsSync(file), file);
    for (const file of [...keep, manual]) assert.deepEqual(readFileSync(`${file}.key`), key);
    for (const file of [...keep, manual, unrelated]) assert.ok(existsSync(file), file);
    assert.deepEqual(readFileSync(`${automatic}.key`), key);
    const saved = new DatabaseSync(automatic, { readOnly: true });
    try {
      assert.equal(saved.prepare('PRAGMA quick_check').get().quick_check, 'ok');
      assert.equal(saved.prepare('SELECT COUNT(*) AS n FROM checkpoints').get().n, 1);
    } finally {
      saved.close();
    }
    assert.equal(db.prepare('SELECT COUNT(*) AS n FROM checkpoints').get().n, 1);
  } finally {
    db.close();
    delete globalThis.__piMafDatabase;
  }
});
