import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const directory = mkdtempSync(join(tmpdir(), "gaojian-share-invites-"));
process.env.DATA_DIR = directory;
const { getDatabase } = await import("../server/database.mjs");
const { digest } = await import("../server/auth.mjs");
const { acceptInvite, createInvite, inviteLinkToken, listShares, revokeInvite, workspaceAccess } =
  await import("../server/collaboration.mjs");

function closeDatabase() {
  globalThis.__piMafDatabase?.close();
  delete globalThis.__piMafDatabase;
}

try {
  const legacyToken = "gi_" + randomBytes(32).toString("base64url");
  const beforeMigration = getDatabase();
  beforeMigration.exec("ALTER TABLE workspace_invites DROP COLUMN token_payload; PRAGMA user_version=18;");
  beforeMigration.prepare(`INSERT INTO workspace_invites(id,token_hash,workspace_id,created_by,created_at,can_edit)
    VALUES ('old',?,'main','1','2026-01-01T12:00:00.000Z',1)`).run(digest(legacyToken));
  closeDatabase();

  const db = getDatabase();
  const savedInvite = id => db.prepare("SELECT * FROM workspace_invites WHERE id=?").get(id);
  assert.equal(db.prepare("PRAGMA user_version").get().user_version, 19);
  assert.equal(inviteLinkToken("1", "main", "old"), null);
  assert.equal(savedInvite("old").token_hash, digest(legacyToken));
  assert.equal(listShares("1", "main").invites[0].canEdit, true);
  // Existing URLs work even when their original token has never been saved.
  assert.deepEqual(acceptInvite("member", legacyToken), { workspaceId: "main" });
  const boundInvite = { ...savedInvite("old") };
  const granted = workspaceAccess("member", "main");

  const created = createInvite("1", "main", { canComment: false, canUseAgent: true });
  assert(savedInvite(created.id).token_payload);
  assert(!savedInvite(created.id).token_payload.includes(created.token));
  const listed = listShares("1", "main").invites.find(invite => invite.id === created.id);
  assert.equal(listed.canComment, false);
  assert.equal(listed.canUseAgent, true);
  assert(!Object.hasOwn(listed, "token") && !Object.hasOwn(listed, "token_payload") && !Object.hasOwn(listed, "token_hash"));
  assert.throws(() => inviteLinkToken("member", "main", created.id), { status: 403 });
  db.exec("INSERT INTO workspaces(id,name,created_at) VALUES ('other','Other','2026-01-01');");
  assert.throws(() => inviteLinkToken("1", "other", created.id), { status: 404 });
  assert.throws(() => inviteLinkToken("1", "main", "old", created.token), { status: 400 });
  assert.equal(savedInvite("old").token_payload, null);

  assert.equal(inviteLinkToken("1", "main", "old", legacyToken), legacyToken);
  const { token_payload: sealedOriginal, ...restored } = savedInvite("old");
  assert(sealedOriginal && !sealedOriginal.includes(legacyToken));
  assert.deepEqual(restored, Object.fromEntries(Object.entries(boundInvite).filter(([key]) => key !== "token_payload")));
  assert.deepEqual(workspaceAccess("member", "main"), granted);
  closeDatabase();

  assert.equal(inviteLinkToken("1", "main", created.id), created.token);
  assert.equal(inviteLinkToken("1", "main", "old"), legacyToken);
  assert.deepEqual(acceptInvite("member", legacyToken), { workspaceId: "main" });
  assert.throws(() => acceptInvite("another", legacyToken), { status: 409 });
  revokeInvite("1", "main", created.id);
  assert.throws(() => inviteLinkToken("1", "main", created.id), { status: 404 });
  assert.throws(() => inviteLinkToken("1", "main", created.id, created.token), { status: 404 });
  assert.throws(() => acceptInvite("another", created.token), { status: 404 });
  console.log("PASS: original invites survive migration, reload, and restoration with their grants; only the owner can retrieve active links");
} finally {
  closeDatabase();
  rmSync(directory, { recursive: true, force: true });
}
