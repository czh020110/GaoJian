import { getDatabase } from './database.mjs';

export const readableNumber = (prefix, number) => prefix + String(number).padStart(3, '0');
export function versionNumber(workspaceId, versionId) {
  if (versionId === 'original') return 'V000';
  if (versionId === 'current') return '工作稿';
  const row = getDatabase().prepare('SELECT number FROM workspace_version_numbers WHERE workspace_id=? AND version_id=?').get(workspaceId, versionId);
  return row ? readableNumber('V', row.number) : null;
}
export function annotationNumber(workspaceId, commentId) {
  const db = getDatabase();
  const existing = db.prepare('SELECT number FROM workspace_annotation_numbers WHERE workspace_id=? AND comment_id=?').get(workspaceId, commentId);
  if (existing) return readableNumber('C', existing.number);
  db.prepare(`INSERT INTO workspace_annotation_numbers(workspace_id,comment_id,number)
    SELECT ?,?,COALESCE(MAX(number),0)+1 FROM workspace_annotation_numbers WHERE workspace_id=?
    ON CONFLICT(workspace_id,comment_id) DO NOTHING`).run(workspaceId, commentId, workspaceId);
  return readableNumber('C', db.prepare('SELECT number FROM workspace_annotation_numbers WHERE workspace_id=? AND comment_id=?').get(workspaceId, commentId).number);
}
