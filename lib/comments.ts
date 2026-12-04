import type { Comment } from "./types";

export const maxAnnotationReplyLength = 10000;

export function isOpenAnnotation(comment: Comment) {
  return !comment.resolvedAt && !comment.archivedIn && !comment.deletedAt;
}

export function annotationReplyIndicator(comment: Pick<Comment, "replies">) {
  const origins = new Set(comment.replies?.map(reply => reply.author.origin));
  return {
    origins: [...origins].join(" ") || undefined,
    label: [origins.has("human") && "有人工追评", origins.has("ai") && "有 AI 追评"].filter(Boolean).join(" "),
  };
}

export function commentOrigin(comment: Pick<Comment, "origin" | "actor">) {
  if (comment.origin === "ai" || comment.origin === "human") return comment.origin;
  return /^(AI\b|AI协作者|agent\b)/i.test(comment.actor || "") ? "ai" : "human";
}

export function commentSourceLabel(comment: Pick<Comment, "origin" | "actor">) {
  return commentOrigin(comment) === "ai" ? "AI 批注" : "人工批注";
}
