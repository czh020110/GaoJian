import { DatabaseSync, backup } from "node:sqlite";
import fs from "node:fs";
import path from "node:path";
export const dataDir = process.env.DATA_DIR || path.join(process.cwd(), "var");
export const legacyPaperDir = path.join(dataDir, "legacy-paper");
export const legacySeedPath = path.join(legacyPaperDir, "seed.json");
const createCheckpointNumberTrigger = `CREATE TRIGGER checkpoint_readable_number AFTER INSERT ON checkpoints BEGIN
  INSERT INTO workspace_version_numbers(workspace_id,version_id,number)
    SELECT NEW.workspace_id,NEW.id,COALESCE(MAX(number),0)+1 FROM workspace_version_numbers WHERE workspace_id=NEW.workspace_id;
END;`;

export function getDatabase() {
  if (globalThis.__piMafDatabase) return globalThis.__piMafDatabase;
  fs.mkdirSync(dataDir, { recursive: true, mode: 0o700 });
  const db = new DatabaseSync(path.join(dataDir, "pimaf.sqlite"), {
    timeout: 5000,
  });
  db.exec(`PRAGMA journal_mode=WAL; PRAGMA synchronous=FULL; PRAGMA foreign_keys=ON; PRAGMA busy_timeout=5000;
 CREATE TABLE IF NOT EXISTS documents(id TEXT PRIMARY KEY,revision INTEGER NOT NULL,payload TEXT NOT NULL,last_operation TEXT NOT NULL,updated_at TEXT NOT NULL);
 CREATE TABLE IF NOT EXISTS checkpoints(id TEXT PRIMARY KEY,label TEXT NOT NULL,payload TEXT NOT NULL,created_at TEXT NOT NULL,actor TEXT NOT NULL);
 CREATE TABLE IF NOT EXISTS activity(id TEXT PRIMARY KEY,kind TEXT NOT NULL,detail TEXT NOT NULL,created_at TEXT NOT NULL,actor TEXT NOT NULL);
 CREATE TABLE IF NOT EXISTS accounts(id INTEGER PRIMARY KEY CHECK(id=1),username TEXT NOT NULL UNIQUE,password_hash TEXT NOT NULL,created_at TEXT NOT NULL,updated_at TEXT NOT NULL);
 CREATE TABLE IF NOT EXISTS sessions(token_hash TEXT PRIMARY KEY,expires_at INTEGER NOT NULL,created_at INTEGER NOT NULL);
 CREATE TABLE IF NOT EXISTS access_tokens(id TEXT PRIMARY KEY,name TEXT NOT NULL,token_hash TEXT NOT NULL UNIQUE,created_at TEXT NOT NULL,expires_at INTEGER,revoked_at TEXT);
 CREATE TABLE IF NOT EXISTS auth_attempts(client TEXT PRIMARY KEY,failures INTEGER NOT NULL,reset_at INTEGER NOT NULL);
 CREATE TABLE IF NOT EXISTS manuscripts(id TEXT PRIMARY KEY,payload TEXT NOT NULL,created_at TEXT NOT NULL);
 CREATE TABLE IF NOT EXISTS agent_settings(id TEXT PRIMARY KEY,payload TEXT NOT NULL);
 CREATE TABLE IF NOT EXISTS agent_sessions(id TEXT PRIMARY KEY,title TEXT NOT NULL,manuscript_id TEXT NOT NULL,created_at TEXT NOT NULL,updated_at TEXT NOT NULL,run_id TEXT,run_started_at TEXT);
 CREATE TABLE IF NOT EXISTS agent_messages(id TEXT PRIMARY KEY,session_id TEXT NOT NULL REFERENCES agent_sessions(id),role TEXT NOT NULL,payload TEXT NOT NULL,created_at TEXT NOT NULL);
 CREATE INDEX IF NOT EXISTS agent_messages_session ON agent_messages(session_id);
 CREATE TABLE IF NOT EXISTS oauth_attempts(state TEXT PRIMARY KEY,payload TEXT NOT NULL,expires_at INTEGER NOT NULL);
 `);
  if (db.prepare("PRAGMA user_version").get().user_version < 1) {
    db.exec("BEGIN IMMEDIATE");
    try {
      db.exec(`CREATE TABLE IF NOT EXISTS workspaces(
        id TEXT PRIMARY KEY,name TEXT NOT NULL,created_at TEXT NOT NULL,
        original_manuscript_id TEXT
      )`);
      const legacyDocument = db.prepare("SELECT 1 FROM documents WHERE id='main'").get();
      const original = legacyDocument || fs.existsSync(legacySeedPath) ? "initial" : null;
      db.prepare("INSERT OR IGNORE INTO workspaces(id,name,created_at,original_manuscript_id) VALUES ('main',?,?,?)")
        .run("默认工作区", new Date().toISOString(), original);
      for (const table of ["checkpoints", "activity", "manuscripts", "agent_sessions"]) {
        const columns = db.prepare("PRAGMA table_info(" + table + ")").all();
        if (!columns.some((column) => column.name === "workspace_id"))
          db.exec("ALTER TABLE " + table + " ADD COLUMN workspace_id TEXT NOT NULL DEFAULT 'main'");
        db.exec("CREATE INDEX IF NOT EXISTS " + table + "_workspace ON " + table + "(workspace_id,created_at)");
      }
      db.exec("PRAGMA user_version=1; COMMIT");
    } catch (error) {
      db.exec("ROLLBACK");
      db.close();
      throw error;
    }
  }
  if (db.prepare("PRAGMA user_version").get().user_version < 2) {
    db.exec("BEGIN IMMEDIATE");
    try {
      const columns = db.prepare("PRAGMA table_info(agent_sessions)").all();
      for (const [name, definition] of [["model", "TEXT NOT NULL DEFAULT ''"], ["title_source", "TEXT NOT NULL DEFAULT 'fallback'"], ["deleted_at", "TEXT"]])
        if (!columns.some(column => column.name === name)) db.exec("ALTER TABLE agent_sessions ADD COLUMN " + name + " " + definition);
      db.exec(`CREATE TABLE IF NOT EXISTS agent_attachments(
        id TEXT PRIMARY KEY,workspace_id TEXT NOT NULL REFERENCES workspaces(id),
        session_id TEXT NOT NULL REFERENCES agent_sessions(id),message_id TEXT REFERENCES agent_messages(id),
        name TEXT NOT NULL,mime TEXT NOT NULL,size INTEGER NOT NULL,kind TEXT NOT NULL,created_at TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS agent_attachments_session ON agent_attachments(session_id,message_id);
      PRAGMA user_version=2; COMMIT`);
    } catch (error) {
      db.exec("ROLLBACK"); db.close(); throw error;
    }
  }
  if (db.prepare("PRAGMA user_version").get().user_version < 3) {
    db.exec("BEGIN IMMEDIATE");
    try {
      const columns = db.prepare("PRAGMA table_info(access_tokens)").all();
      for (const [name, definition] of [["workspace_id", "TEXT"], ["last_used_at", "TEXT"]])
        if (!columns.some(column => column.name === name)) db.exec("ALTER TABLE access_tokens ADD COLUMN " + name + " " + definition);
      db.exec("PRAGMA user_version=3; COMMIT");
    } catch (error) { db.exec("ROLLBACK"); db.close(); throw error; }
  }
  if (db.prepare("PRAGMA user_version").get().user_version < 4) {
    db.exec("BEGIN IMMEDIATE");
    try {
      // Keep the original account/session/token tables intact for existing
      // installations. New identities and grants use separate tables.
      db.exec(`
        CREATE TABLE IF NOT EXISTS collab_users(id TEXT PRIMARY KEY,username TEXT NOT NULL UNIQUE,password_hash TEXT NOT NULL,created_at TEXT NOT NULL,updated_at TEXT NOT NULL);
        CREATE TABLE IF NOT EXISTS collab_sessions(token_hash TEXT PRIMARY KEY,user_id TEXT NOT NULL,expires_at INTEGER NOT NULL,created_at INTEGER NOT NULL);
        CREATE TABLE IF NOT EXISTS collab_tokens(id TEXT PRIMARY KEY,user_id TEXT NOT NULL,name TEXT NOT NULL,token_hash TEXT NOT NULL UNIQUE,created_at TEXT NOT NULL,expires_at INTEGER,revoked_at TEXT,workspace_id TEXT,last_used_at TEXT);
        CREATE TABLE IF NOT EXISTS user_profiles(user_id TEXT PRIMARY KEY,avatar_mime TEXT,avatar BLOB,updated_at TEXT NOT NULL);
        CREATE TABLE IF NOT EXISTS workspace_owners(workspace_id TEXT PRIMARY KEY REFERENCES workspaces(id),user_id TEXT NOT NULL);
        CREATE TABLE IF NOT EXISTS workspace_members(workspace_id TEXT NOT NULL REFERENCES workspaces(id),user_id TEXT NOT NULL,can_comment INTEGER NOT NULL DEFAULT 1,can_edit INTEGER NOT NULL DEFAULT 0,can_manage_files INTEGER NOT NULL DEFAULT 0,revoked_at TEXT,created_at TEXT NOT NULL,PRIMARY KEY(workspace_id,user_id));
        CREATE TABLE IF NOT EXISTS workspace_invites(id TEXT PRIMARY KEY,token_hash TEXT NOT NULL UNIQUE,workspace_id TEXT NOT NULL REFERENCES workspaces(id),created_by TEXT NOT NULL,bound_user_id TEXT,can_comment INTEGER NOT NULL DEFAULT 1,can_edit INTEGER NOT NULL DEFAULT 0,can_manage_files INTEGER NOT NULL DEFAULT 0,created_at TEXT NOT NULL,revoked_at TEXT);
        CREATE INDEX IF NOT EXISTS workspace_members_user ON workspace_members(user_id,revoked_at);
        CREATE INDEX IF NOT EXISTS workspace_invites_workspace ON workspace_invites(workspace_id);
        PRAGMA user_version=4; COMMIT`);
    } catch (error) { db.exec("ROLLBACK"); db.close(); throw error; }
  }
  if (db.prepare("PRAGMA user_version").get().user_version < 5) {
    db.exec("BEGIN IMMEDIATE");
    try {
      db.exec(`CREATE TABLE IF NOT EXISTS annotation_model_overrides(
        workspace_id TEXT NOT NULL REFERENCES workspaces(id),comment_id TEXT NOT NULL,
        model_provider TEXT NOT NULL,changed_by TEXT NOT NULL,updated_at TEXT NOT NULL,
        PRIMARY KEY(workspace_id,comment_id)
      ); PRAGMA user_version=5; COMMIT`);
    } catch (error) { db.exec("ROLLBACK"); db.close(); throw error; }
  }
  if (db.prepare("PRAGMA user_version").get().user_version < 6) {
    db.exec("BEGIN IMMEDIATE");
    try {
      const columns = db.prepare("PRAGMA table_info(agent_sessions)").all();
      if (!columns.some((column) => column.name === "user_id"))
        db.exec("ALTER TABLE agent_sessions ADD COLUMN user_id TEXT NOT NULL DEFAULT '1'");
      db.exec("CREATE INDEX IF NOT EXISTS agent_sessions_user_workspace_updated ON agent_sessions(user_id,workspace_id,updated_at); PRAGMA user_version=6; COMMIT");
    } catch (error) { db.exec("ROLLBACK"); db.close(); throw error; }
  }
  if (db.prepare("PRAGMA user_version").get().user_version < 7) {
    db.exec("BEGIN IMMEDIATE");
    try {
      const owner = db.prepare("SELECT username FROM accounts WHERE id=1").get()?.username || "本人";
      const legacyAuthor = { userId: "1", username: owner, provider: "ChatGPT", at: "" };
      const rewriteTracking = tracking => {
        if (!tracking) return;
        for (const run of [...(tracking.runs || []), ...(tracking.deleted || [])])
          if (!run.by || run.by.username === "Unknown") run.by = { ...legacyAuthor };
      };
      const rewriteState = payload => {
        const state = JSON.parse(payload);
        for (const block of Object.values(state.blocks || {})) {
          for (const tracking of Object.values(block.changeTracking || {})) rewriteTracking(tracking);
          if (block.actor === "本人" || block.actor === "Unknown") block.actor = owner;
        }
        for (const item of Object.values(state.removedBlocks || {})) {
          for (const tracking of Object.values(item.deletionTracking || {})) rewriteTracking(tracking);
        }
        for (const draft of Object.values(state.sourceDrafts || {})) {
          rewriteTracking(draft.changeTracking?.base);
          rewriteTracking(draft.changeTracking?.current);
        }
        return JSON.stringify(state);
      };
      for (const table of ["documents", "checkpoints"]) {
        for (const row of db.prepare("SELECT rowid,payload FROM " + table).all())
          db.prepare("UPDATE " + table + " SET payload=? WHERE rowid=?").run(rewriteState(row.payload), row.rowid);
      }
      for (const row of db.prepare("SELECT rowid,payload FROM manuscripts").all()) {
        const paper = JSON.parse(row.payload);
        if (!paper.importedBy) {
          paper.importedBy = owner;
          paper.importedByUserId = "1";
          db.prepare("UPDATE manuscripts SET payload=? WHERE rowid=?").run(JSON.stringify(paper), row.rowid);
        }
      }
      db.prepare("UPDATE checkpoints SET actor=? WHERE actor IN ('本人','Unknown')").run(owner);
      db.prepare("UPDATE activity SET actor=? WHERE actor IN ('本人','Unknown')").run(owner);
      db.exec("PRAGMA user_version=7; COMMIT");
    } catch (error) { db.exec("ROLLBACK"); db.close(); throw error; }
  }
  if (db.prepare("PRAGMA user_version").get().user_version < 8) {
    db.exec("BEGIN IMMEDIATE");
    try {
      db.exec(`CREATE TABLE IF NOT EXISTS mcp_token_workspaces(
        token_kind TEXT NOT NULL,
        token_id TEXT NOT NULL,
        workspace_id TEXT NOT NULL REFERENCES workspaces(id),
        PRIMARY KEY(token_kind,token_id,workspace_id)
      );
      CREATE INDEX IF NOT EXISTS mcp_token_workspaces_workspace ON mcp_token_workspaces(workspace_id,token_kind,token_id);`);
      db.exec(`INSERT OR IGNORE INTO mcp_token_workspaces(token_kind,token_id,workspace_id)
        SELECT 'access',id,workspace_id FROM access_tokens WHERE workspace_id IS NOT NULL;
        INSERT OR IGNORE INTO mcp_token_workspaces(token_kind,token_id,workspace_id)
        SELECT 'collab',id,workspace_id FROM collab_tokens WHERE workspace_id IS NOT NULL;`);
      db.exec("PRAGMA user_version=8; COMMIT");
    } catch (error) { db.exec("ROLLBACK"); db.close(); throw error; }
  }
  if (db.prepare("PRAGMA user_version").get().user_version < 9) {
    db.exec(`BEGIN IMMEDIATE;
      CREATE TABLE IF NOT EXISTS mcp_token_secrets(
        token_kind TEXT NOT NULL,token_id TEXT NOT NULL,payload TEXT NOT NULL,
        PRIMARY KEY(token_kind,token_id)
      );
      PRAGMA user_version=9; COMMIT`);
  }
  if (db.prepare("PRAGMA user_version").get().user_version < 10) {
    db.exec(`BEGIN IMMEDIATE;
      CREATE TABLE IF NOT EXISTS mcp_oauth_clients(
        client_id TEXT PRIMARY KEY,client_name TEXT NOT NULL,secret_hash TEXT,
        redirect_uris TEXT NOT NULL,redirect_policy TEXT,
        auth_method TEXT NOT NULL,created_at INTEGER NOT NULL,disabled_at INTEGER
      );
      CREATE TABLE IF NOT EXISTS mcp_oauth_requests(
        id TEXT PRIMARY KEY,client_id TEXT NOT NULL REFERENCES mcp_oauth_clients(client_id),
        redirect_uri TEXT NOT NULL,state TEXT NOT NULL,code_challenge TEXT NOT NULL,
        resource TEXT NOT NULL,scope TEXT NOT NULL,expires_at INTEGER NOT NULL,
        session_hash TEXT,csrf_hash TEXT
      );
      CREATE TABLE IF NOT EXISTS mcp_oauth_grants(
        id TEXT PRIMARY KEY,user_id TEXT NOT NULL,
        client_id TEXT NOT NULL REFERENCES mcp_oauth_clients(client_id),
        resource TEXT NOT NULL,scope TEXT NOT NULL,workspace_ids TEXT NOT NULL,
        created_at INTEGER NOT NULL,last_used_at INTEGER,revoked_at INTEGER
      );
      CREATE INDEX IF NOT EXISTS mcp_oauth_grants_user ON mcp_oauth_grants(user_id,revoked_at);
      CREATE TABLE IF NOT EXISTS mcp_oauth_codes(
        code_hash TEXT PRIMARY KEY,grant_id TEXT NOT NULL REFERENCES mcp_oauth_grants(id),
        redirect_uri TEXT NOT NULL,code_challenge TEXT NOT NULL,
        expires_at INTEGER NOT NULL,consumed_at INTEGER
      );
      CREATE TABLE IF NOT EXISTS mcp_oauth_access_tokens(
        token_hash TEXT PRIMARY KEY,grant_id TEXT NOT NULL REFERENCES mcp_oauth_grants(id),
        expires_at INTEGER NOT NULL
      );
      CREATE INDEX IF NOT EXISTS mcp_oauth_access_grant ON mcp_oauth_access_tokens(grant_id);
      CREATE TABLE IF NOT EXISTS mcp_oauth_refresh_tokens(
        token_hash TEXT PRIMARY KEY,grant_id TEXT NOT NULL REFERENCES mcp_oauth_grants(id),
        expires_at INTEGER NOT NULL,used_at INTEGER
      );
      CREATE INDEX IF NOT EXISTS mcp_oauth_refresh_grant ON mcp_oauth_refresh_tokens(grant_id);
      PRAGMA user_version=10; COMMIT`);
  }
  if (db.prepare("PRAGMA user_version").get().user_version < 11) {
    db.exec("BEGIN IMMEDIATE");
    try {
      db.exec(`ALTER TABLE annotation_model_overrides RENAME TO annotation_model_overrides_previous;
        CREATE TABLE annotation_model_overrides(
          workspace_id TEXT NOT NULL REFERENCES workspaces(id),comment_id TEXT NOT NULL,
          target TEXT NOT NULL CHECK(target IN ('creator','completion')),event_at TEXT NOT NULL,
          model_provider TEXT NOT NULL,changed_by TEXT NOT NULL,updated_at TEXT NOT NULL,
          PRIMARY KEY(workspace_id,comment_id,target,event_at)
        );
        INSERT INTO annotation_model_overrides(workspace_id,comment_id,target,event_at,model_provider,changed_by,updated_at)
          SELECT workspace_id,comment_id,'creator','',model_provider,changed_by,updated_at FROM annotation_model_overrides_previous;
        DROP TABLE annotation_model_overrides_previous;
        PRAGMA user_version=11; COMMIT`);
    } catch (error) { db.exec("ROLLBACK"); db.close(); throw error; }
  }
  if (db.prepare("PRAGMA user_version").get().user_version < 12) {
    db.exec(`BEGIN IMMEDIATE;
      CREATE TABLE workspace_memory_state(
        workspace_id TEXT PRIMARY KEY REFERENCES workspaces(id),revision INTEGER NOT NULL DEFAULT 0,updated_at TEXT
      );
      CREATE TABLE workspace_memories(
        workspace_id TEXT NOT NULL REFERENCES workspaces(id),filename TEXT NOT NULL,
        title TEXT NOT NULL,description TEXT NOT NULL,content TEXT NOT NULL,
        updated_at TEXT NOT NULL,updated_by TEXT NOT NULL,
        PRIMARY KEY(workspace_id,filename)
      );
      CREATE TABLE workspace_memory_sources(
        workspace_id TEXT NOT NULL REFERENCES workspaces(id),comment_id TEXT NOT NULL,fingerprint TEXT NOT NULL,
        versions TEXT NOT NULL,summarized_at TEXT NOT NULL,batch_id TEXT NOT NULL,
        PRIMARY KEY(workspace_id,comment_id,fingerprint)
      );
      CREATE TABLE workspace_memory_batches(
        id TEXT PRIMARY KEY,workspace_id TEXT NOT NULL REFERENCES workspaces(id),user_id TEXT NOT NULL,
        revision INTEGER NOT NULL,sources TEXT NOT NULL,options TEXT NOT NULL,processed_sources TEXT NOT NULL DEFAULT '[]',
        created_at TEXT NOT NULL,expires_at INTEGER NOT NULL,consumed_at TEXT
      );
      CREATE TABLE workspace_memory_settings(
        workspace_id TEXT PRIMARY KEY REFERENCES workspaces(id),enabled INTEGER NOT NULL DEFAULT 0,
        model TEXT NOT NULL DEFAULT '',user_id TEXT NOT NULL,updated_at TEXT NOT NULL
      );
      CREATE TABLE workspace_memory_jobs(
        id TEXT PRIMARY KEY,workspace_id TEXT NOT NULL REFERENCES workspaces(id),version_id TEXT NOT NULL,
        user_id TEXT NOT NULL,model TEXT NOT NULL DEFAULT '',force INTEGER NOT NULL DEFAULT 0,
        automatic INTEGER NOT NULL DEFAULT 1,status TEXT NOT NULL DEFAULT 'queued',
        lease_until INTEGER NOT NULL DEFAULT 0,processed_sources TEXT NOT NULL DEFAULT '[]',error TEXT,created_at TEXT NOT NULL,updated_at TEXT NOT NULL,
        UNIQUE(workspace_id,version_id)
      );
      CREATE UNIQUE INDEX workspace_memory_running ON workspace_memory_jobs(workspace_id) WHERE status='running';
      PRAGMA user_version=12; COMMIT`);
  }
  if (db.prepare("PRAGMA user_version").get().user_version < 13) {
    db.exec(`BEGIN IMMEDIATE;
      ALTER TABLE workspace_memory_jobs ADD COLUMN queue_id TEXT NOT NULL DEFAULT '';
      ALTER TABLE workspace_memory_jobs ADD COLUMN source_keys TEXT NOT NULL DEFAULT '[]';
      CREATE INDEX workspace_memory_queue ON workspace_memory_jobs(workspace_id,queue_id);
      PRAGMA user_version=13; COMMIT`);
  }
  if (db.prepare("PRAGMA user_version").get().user_version < 14) {
    db.exec(`BEGIN IMMEDIATE;
      CREATE TABLE workspace_version_numbers(
        workspace_id TEXT NOT NULL REFERENCES workspaces(id),version_id TEXT PRIMARY KEY REFERENCES checkpoints(id) ON DELETE CASCADE,
        number INTEGER NOT NULL,UNIQUE(workspace_id,number)
      );
      INSERT INTO workspace_version_numbers(workspace_id,version_id,number)
        SELECT workspace_id,id,ROW_NUMBER() OVER(PARTITION BY workspace_id ORDER BY julianday(created_at),rowid) FROM checkpoints;
      ${createCheckpointNumberTrigger}
      CREATE TABLE workspace_annotation_numbers(
        workspace_id TEXT NOT NULL REFERENCES workspaces(id),comment_id TEXT NOT NULL,number INTEGER NOT NULL,
        PRIMARY KEY(workspace_id,comment_id),UNIQUE(workspace_id,number)
      );
      CREATE TABLE workspace_memory_references(
        workspace_id TEXT NOT NULL REFERENCES workspaces(id),number INTEGER NOT NULL,comment_id TEXT NOT NULL,
        fingerprint TEXT NOT NULL,payload TEXT NOT NULL,created_at TEXT NOT NULL,
        PRIMARY KEY(workspace_id,number),UNIQUE(workspace_id,comment_id,fingerprint)
      );
      PRAGMA user_version=14; COMMIT`);
  }
  if (db.prepare("PRAGMA user_version").get().user_version < 15) {
    db.exec(`BEGIN IMMEDIATE;
      ALTER TABLE workspace_memories ADD COLUMN manual_rules TEXT NOT NULL DEFAULT '[]';
      PRAGMA user_version=15; COMMIT`);
  }
  if (db.prepare("PRAGMA user_version").get().user_version < 16) {
    db.exec(`BEGIN IMMEDIATE;
      CREATE TABLE annotation_read_epoch(since TEXT NOT NULL);
      INSERT INTO annotation_read_epoch(since) VALUES (strftime('%Y-%m-%dT%H:%M:%fZ','now'));
      CREATE TABLE annotation_reads(
        workspace_id TEXT NOT NULL REFERENCES workspaces(id), user_id TEXT NOT NULL,
        manuscript_id TEXT NOT NULL, comment_id TEXT NOT NULL, reply_id TEXT NOT NULL,
        PRIMARY KEY(workspace_id,user_id,manuscript_id,comment_id,reply_id)
      );
      PRAGMA user_version=16; COMMIT`);
  }
  if (db.prepare("PRAGMA user_version").get().user_version < 17) {
    db.exec("BEGIN IMMEDIATE");
    try {
      if (db.prepare("PRAGMA user_version").get().user_version < 17) {
        // Labels can be changed. Classify only old snapshots with unambiguous creation activity.
        db.exec(`ALTER TABLE checkpoints ADD COLUMN automatic_backup INTEGER NOT NULL DEFAULT 0;
          UPDATE checkpoints AS c SET automatic_backup=1
            WHERE EXISTS (SELECT 1 FROM activity a WHERE a.workspace_id=c.workspace_id AND a.created_at=c.created_at AND a.kind IN ('restore','import'))
              AND NOT EXISTS (SELECT 1 FROM activity a WHERE a.workspace_id=c.workspace_id AND a.created_at=c.created_at AND a.kind='checkpoint')
              AND (SELECT COUNT(*) FROM checkpoints other WHERE other.workspace_id=c.workspace_id AND other.created_at=c.created_at)=1;
          CREATE INDEX checkpoints_automatic_backup_time ON checkpoints(julianday(created_at)) WHERE automatic_backup=1;`);

        // Keep the number reservation after expiry so later snapshots cannot reuse a published number.
        db.exec(`DROP TRIGGER checkpoint_readable_number;
          CREATE TABLE version_number_reservations(
            workspace_id TEXT NOT NULL REFERENCES workspaces(id),version_id TEXT PRIMARY KEY,
            number INTEGER NOT NULL,UNIQUE(workspace_id,number)
          );
          INSERT INTO version_number_reservations(workspace_id,version_id,number)
            SELECT workspace_id,version_id,number FROM workspace_version_numbers;
          DROP TABLE workspace_version_numbers;
          ALTER TABLE version_number_reservations RENAME TO workspace_version_numbers;
          ${createCheckpointNumberTrigger}
          CREATE TABLE IF NOT EXISTS workspace_version_summaries(
            workspace_id TEXT NOT NULL,version_id TEXT NOT NULL,created_at TEXT NOT NULL,
            override_stamp TEXT NOT NULL,summary_version INTEGER NOT NULL,payload TEXT NOT NULL,
            PRIMARY KEY(workspace_id,version_id)
          );
          CREATE TRIGGER checkpoint_remove_derived_data AFTER DELETE ON checkpoints BEGIN
            DELETE FROM workspace_version_summaries WHERE workspace_id=OLD.workspace_id AND version_id=OLD.id;
            DELETE FROM workspace_memory_jobs WHERE workspace_id=OLD.workspace_id AND version_id=OLD.id;
          END;
          PRAGMA user_version=17;`);
      }
      db.exec("COMMIT");
    } catch (error) {
      db.exec("ROLLBACK");
      db.close();
      throw error;
    }
  }
  if (db.prepare("PRAGMA user_version").get().user_version < 18) {
    db.exec("BEGIN IMMEDIATE");
    try {
      if (db.prepare("PRAGMA user_version").get().user_version < 18) {
        for (const table of ["workspace_members", "workspace_invites"]) {
          db.exec(`ALTER TABLE ${table} ADD COLUMN can_view_earlier_annotations INTEGER NOT NULL DEFAULT 0;
            ALTER TABLE ${table} ADD COLUMN can_use_agent INTEGER NOT NULL DEFAULT 0;
            ALTER TABLE ${table} ADD COLUMN can_view_ai_contributions INTEGER NOT NULL DEFAULT 0;`);
        }
        // Existing conversations could have read every annotation in the workspace.
        db.exec("ALTER TABLE agent_sessions ADD COLUMN annotation_view INTEGER NOT NULL DEFAULT 3; PRAGMA user_version=18;");
      }
      db.exec("COMMIT");
    } catch (error) {
      db.exec("ROLLBACK");
      db.close();
      throw error;
    }
  }
  if (db.prepare("PRAGMA user_version").get().user_version < 19) {
    db.exec("BEGIN IMMEDIATE");
    try {
      if (db.prepare("PRAGMA user_version").get().user_version < 19)
        db.exec("ALTER TABLE workspace_invites ADD COLUMN token_payload TEXT; PRAGMA user_version=19;");
      db.exec("COMMIT");
    } catch (error) {
      db.exec("ROLLBACK");
      db.close();
      throw error;
    }
  }
  fs.chmodSync(path.join(dataDir, "pimaf.sqlite"), 0o600);
  globalThis.__piMafDatabase = db;
  return db;
}

// Public URLs may use a workspace name while persisted rows continue to use
// the immutable internal workspace id. The old id form remains valid for
// existing links and clients.
export function resolveWorkspaceIdentifier(identifier) {
  if (typeof identifier !== "string" || !identifier.trim()) return null;
  const value = identifier.trim();
  const row = getDatabase().prepare("SELECT id FROM workspaces WHERE id=? OR name=? COLLATE NOCASE LIMIT 1").get(value, value);
  return row?.id || null;
}

const automaticBackupRetentionMs = 48 * 60 * 60 * 1000;
const automaticBackupFile = /^\d{4}-\d{2}-\d{2}T\d{2}-\d{2}-\d{2}\.\d{3}Z-auto\.sqlite(?:\.key)?$/;

export function pruneExpiredManuscriptBackups() {
  const cutoff = new Date(Date.now() - automaticBackupRetentionMs).toISOString();
  return getDatabase().prepare("DELETE FROM checkpoints WHERE automatic_backup=1 AND julianday(created_at)<julianday(?)")
    .run(cutoff).changes;
}

function backupTimestamp(time) {
  return new Date(time).toISOString().replaceAll(":", "-");
}

function pruneAutomaticBackups(folder, time) {
  const cutoff = `${backupTimestamp(time - automaticBackupRetentionMs)}-auto.sqlite`;
  const expired = fs.readdirSync(folder, { withFileTypes: true })
    .filter((entry) => entry.isFile() && entry.name < cutoff && automaticBackupFile.test(entry.name))
    .map((entry) => entry.name)
    .sort();
  // Remove each database before its key so a failed deletion leaves the backup usable.
  for (const name of expired) fs.rmSync(path.join(folder, name), { force: true });
}

export async function backupDatabase(label = "auto") {
  const folder = path.join(dataDir, "backups");
  fs.mkdirSync(folder, { recursive: true, mode: 0o700 });
  const time = Date.now();
  const filename = path.join(folder, `${backupTimestamp(time)}-${label}.sqlite`);
  await backup(getDatabase(), filename);
  fs.chmodSync(filename, 0o600);
  const key = path.join(dataDir, "agent-secret.key");
  if (fs.existsSync(key)) {
    fs.copyFileSync(key, filename + ".key");
    fs.chmodSync(filename + ".key", 0o600);
  }
  if (label === "auto") {
    try {
      pruneAutomaticBackups(folder, time);
    } catch (error) {
      console.error("Backup cleanup failed:", error.message);
    }
  }
  return filename;
}
