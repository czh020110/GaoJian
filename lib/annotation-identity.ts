import { commentOrigin } from "./comments";
import type { AnnotationIdentity, AnnotationModelTarget, Comment } from "./types";

function legacyIdentity(actor: string): AnnotationIdentity {
  const origin = /^(AI\b|AI协作者|agent\b)/i.test(actor) ? "ai" : "human";
  const username = origin === "ai" ? actor.replace(/^(?:AI|agent)\s*[·:：-]\s*/i, "") : actor;
  const owner = ["本人", "AI", "AI 协作者", "AI协作者", "agent"].includes(actor);
  return { ...(owner ? { userId: "1" } : {}), username: username || "Unknown", origin };
}

export function annotationCreator(comment: Comment): AnnotationIdentity {
  return {
    ...legacyIdentity(comment.actor || ""),
    userId: comment.authorUserId || "1",
    origin: commentOrigin(comment),
    ...(commentOrigin(comment) === "ai" && comment.modelProvider ? { provider: comment.modelProvider } : {}),
  };
}

export function annotationHandler(comment: Comment): AnnotationIdentity | undefined {
  if (!comment.resolvedAt) return undefined;
  return comment.resolvedByIdentity || (comment.resolvedBy ? legacyIdentity(comment.resolvedBy) : undefined);
}

export function annotationModelIdentity(comment: Comment, target: AnnotationModelTarget) {
  return target === "completion" ? annotationHandler(comment) : annotationCreator(comment);
}

export function withAnnotationModel(comment: Comment, target: AnnotationModelTarget, provider: string, at?: string): Comment {
  if (target === "completion") {
    const handler = annotationHandler(comment);
    if (!handler || handler.origin !== "ai") return comment;
    return { ...comment, resolvedByIdentity: { ...handler, provider,
      originalProvider: handler.originalProvider || handler.provider,
      ...(at ? { providerCorrectedAt: at } : {}),
    } };
  }
  return { ...comment, originalModelProvider: comment.originalModelProvider || comment.modelProvider, modelProvider: provider,
    ...(at ? { modelCorrectedAt: at } : {}),
  };
}

export function annotationAttributions(comment: Comment) {
  const rows = [{ action: "Created", identity: annotationCreator(comment), at: comment.createdAt }];
  const handler = annotationHandler(comment);
  if (handler) rows.push({ action: "Completed", identity: handler, at: comment.resolvedAt! });
  return rows;
}
