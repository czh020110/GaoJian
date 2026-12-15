import { sessionFromRequest } from "../../../server/auth.mjs";
import { requireWorkspace } from "../../../server/collaboration.mjs";
import { getDatabase } from "../../../server/database.mjs";
import { annotationReadKey, countsAsUnread, isLiveAnnotation, type AnnotationReadSnapshot } from "../../../lib/annotation-reads";
import { checkOrigin, errorResponse, json } from "../../../lib/http";
import { AppError, getDocument } from "../../../lib/repository";
import type { Comment } from "../../../lib/types";
import { workspaceFromRequest } from "../../../lib/workspaces";
import { visibleAnnotations } from "../../../lib/workspace-visibility";

const validId = (value: unknown): value is string => typeof value === "string" && value.length > 0 && value.length <= 256;

function readScope(req: Request) {
  const session = sessionFromRequest(req);
  if (!session) throw new AppError(401, "请先登录");
  const workspaceId = workspaceFromRequest(req);
  const access = requireWorkspace(session.userId, workspaceId);
  const manuscriptId = new URL(req.url).searchParams.get("manuscript");
  if (!validId(manuscriptId)) throw new AppError(400, "缺少文稿标识");
  return { workspaceId, manuscriptId, userId: session.userId as string, access };
}

export async function GET(req: Request) {
  try {
    const { workspaceId, manuscriptId, userId, access } = readScope(req);
    const db = getDatabase();
    const { since } = db.prepare("SELECT since FROM annotation_read_epoch").get() as { since: string };
    const rows = db.prepare(`SELECT comment_id, reply_id FROM annotation_reads
      WHERE workspace_id=? AND user_id=? AND manuscript_id=?`).all(workspaceId, userId, manuscriptId) as { comment_id: string; reply_id: string }[];
    let read = rows.map(row => annotationReadKey(row.comment_id, row.reply_id));
    if (read.length && (!access.canViewAiContributions || !access.canViewEarlierAnnotations)) {
      const { state } = await getDocument(workspaceId);
      const allowed = new Set<string>();
      if (state.manuscriptId === manuscriptId) {
        for (const comment of visibleAnnotations(state.comments, workspaceId, access)) {
          allowed.add(annotationReadKey(comment.id));
          for (const reply of comment.replies ?? []) allowed.add(annotationReadKey(comment.id, reply.id));
        }
      }
      read = read.filter(key => allowed.has(key));
    }
    return json({ since, read } satisfies AnnotationReadSnapshot);
  } catch (error) { return errorResponse(error); }
}

export async function POST(req: Request) {
  try {
    checkOrigin(req);
    const { workspaceId, manuscriptId, userId, access } = readScope(req);
    const input = await req.json().catch(() => null);
    const { commentId, replyId } = input ?? {};
    if (!validId(commentId) || (replyId !== undefined && !validId(replyId))) throw new AppError(400, "无效的批注或追评标识");
    const db = getDatabase();
    // Reading is a private action: project only this thread from the live document, without changing its revision.
    const row = db.prepare(`SELECT thread.value AS payload FROM documents d, json_each(d.payload, '$.comments') thread
      WHERE d.id=? AND COALESCE(NULLIF(json_extract(d.payload, '$.manuscriptId'), ''), 'initial')=?
        AND json_extract(thread.value, '$.id')=? LIMIT 1`).get(workspaceId, manuscriptId, commentId) as { payload: string } | undefined;
    const comment: Comment | undefined = row && visibleAnnotations([JSON.parse(row.payload)], workspaceId, access)[0];
    if (!comment || !isLiveAnnotation(comment)) throw new AppError(404, "未找到当前批注");
    const reply = replyId === undefined ? undefined : comment.replies?.find(item => item.id === replyId);
    if (replyId !== undefined && !reply) throw new AppError(404, "未找到追评");
    const { since } = db.prepare("SELECT since FROM annotation_read_epoch").get() as { since: string };
    if (countsAsUnread(comment, reply, since, userId)) {
      db.prepare(`INSERT INTO annotation_reads (workspace_id, user_id, manuscript_id, comment_id, reply_id)
        VALUES (?, ?, ?, ?, ?) ON CONFLICT DO NOTHING`).run(workspaceId, userId, manuscriptId, commentId, replyId ?? "");
    }
    return json({ ok: true });
  } catch (error) { return errorResponse(error); }
}
