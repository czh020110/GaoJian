import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
process.env.DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'gaojian-migration-'));
const { getDatabase } = await import('../server/database.mjs');
const { createAgentSession, addMessage, saveAgentConfig, agentConfig } = await import('../server/agent-store.mjs');
let db = getDatabase();
const sid = createAgentSession('initial');
addMessage(sid, 'user', {text:'Preserve the old message'});
saveAgentConfig({apiKey:'migration-fixture-key',model:'existing-model'});
// Recreate the previously deployed schema before exercising the real v2 migration.
db.exec("DROP TABLE agent_attachments; ALTER TABLE agent_sessions DROP COLUMN model; ALTER TABLE agent_sessions DROP COLUMN title_source; ALTER TABLE agent_sessions DROP COLUMN deleted_at; PRAGMA user_version=1;");
const tables = ['agent_sessions','agent_messages','agent_settings','documents','checkpoints','workspaces','accounts'];
const snapshot = () => Object.fromEntries(tables.map(table => [table, db.prepare('SELECT * FROM '+table+' ORDER BY 1').all().map(row => {
  const copy={...row};if(table==='agent_sessions') {delete copy.model;delete copy.title_source;delete copy.deleted_at;}return copy;
})]));
const before=snapshot();const key=fs.readFileSync(path.join(process.env.DATA_DIR,'agent-secret.key'));
await new Promise(resolve => setImmediate(resolve));
db.close();delete globalThis.__piMafDatabase;
try {
  db=getDatabase();
  assert.equal(db.prepare('PRAGMA user_version').get().user_version,8);
  assert.equal(db.prepare("SELECT COUNT(*) AS n FROM sqlite_master WHERE type='index' AND name='agent_messages_session'").get().n,1);
  assert.deepEqual(snapshot(),before);
  assert.equal(agentConfig().apiKey,'migration-fixture-key');
  assert.deepEqual(fs.readFileSync(path.join(process.env.DATA_DIR,'agent-secret.key')),key);
  const row=db.prepare('SELECT * FROM agent_sessions WHERE id=?').get(sid);
  assert.equal(row.model,'');assert.equal(row.title_source,'fallback');assert.equal(row.deleted_at,null);
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM agent_attachments').get().n,0);
  console.log(JSON.stringify({migration:'passed',checks:['v1 rows preserved','encrypted settings and key preserved','new defaults and empty attachment table']}));
} finally {db.close();fs.rmSync(process.env.DATA_DIR,{recursive:true,force:true});}
