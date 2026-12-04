import { commentOrigin } from "./comments";
import type { AnnotationReply, Comment } from "./types";

export type AnnotationReadSnapshot = { since: string; read: string[] };

export const annotationReadKey = (commentId: string, replyId = "") => JSON.stringify([commentId, replyId]);

export function isLiveAnnotation(comment: Comment) {
  return !comment.archivedIn && !comment.deletedAt;
}

export function countsAsUnread(comment: Comment, reply: AnnotationReply | undefined, since: string, userId: string) {
  if (!isLiveAnnotation(comment) || (reply ?? comment).createdAt <= since) return false;
  const origin = reply ? reply.author.origin : commentOrigin(comment);
  const authorId = reply ? reply.author.userId : comment.authorUserId;
  // AI activity belongs to an account for attribution, but isn't authored by the human reader.
  return origin === "ai" || authorId !== userId;
}

export function unreadAnnotations(comments: Comment[], since: string, userId: string, read: ReadonlySet<string>) {
  const threads = new Map<string, { original: boolean; replies: Set<string> }>();
  let count = 0;
  for (const comment of comments) {
    if (!isLiveAnnotation(comment)) continue;
    const original = countsAsUnread(comment, undefined, since, userId) && !read.has(annotationReadKey(comment.id));
    const replies = new Set((comment.replies ?? []).filter(reply =>
      countsAsUnread(comment, reply, since, userId) && !read.has(annotationReadKey(comment.id, reply.id)),
    ).map(reply => reply.id));
    if (original || replies.size) {
      threads.set(comment.id, { original, replies });
      count += Number(original) + replies.size;
    }
  }
  return { count, threads };
}
