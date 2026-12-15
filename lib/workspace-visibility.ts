import { getDatabase } from "../server/database.mjs";
import { isAiProvider } from "./ai-provider";
import { annotationHandler } from "./annotation-identity";
import { commentOrigin } from "./comments";
import type { ChangeRun, ChangeTracking, Comment, Content, DocState, Envelope } from "./types";
import { workspaceVisibilityKey, type WorkspaceAccess } from "./workspaces";

export function canViewVersionAnnotations(access: WorkspaceAccess, createdAt: string) {
  return access.canViewEarlierAnnotations ||
    Date.parse(createdAt) >= Date.parse(access.joinedAt ?? "");
}

export function isAiActor(actor?: string) {
  return Boolean(actor && (commentOrigin({ actor }) === "ai" || isAiProvider(actor)));
}

export function visibleActor(actor?: string) {
  if (!isAiActor(actor)) return actor;
  const username = actor?.match(/^(?:AI|agent)\s*[·:：-]\s*(.+)$/i)?.[1];
  return username || undefined;
}

export function isAiAnnotation(comment: Comment) {
  return commentOrigin(comment) === "ai" || (comment.origin === undefined && isAiActor(comment.actor));
}

export function visibleAnnotations(comments: Comment[], workspaceId: string, access: WorkspaceAccess, versionCreatedAt?: string) {
  if (versionCreatedAt !== undefined && !canViewVersionAnnotations(access, versionCreatedAt)) return [];
  let visible = comments;
  if (!access.canViewEarlierAnnotations && comments.some(comment => comment.archivedIn)) {
    // Later snapshots also contain archived discussions from earlier versions.
    const rows = getDatabase().prepare("SELECT id,created_at FROM checkpoints WHERE workspace_id=?").all(workspaceId) as { id: string; created_at: string }[];
    const versions = new Set(rows.filter(row => canViewVersionAnnotations(access, row.created_at)).map(row => row.id));
    visible = visible.filter(comment => !comment.archivedIn || versions.has(comment.archivedIn));
  }
  if (access.canViewAiContributions) return visible;
  return visible.filter(comment => !isAiAnnotation(comment)).map(comment => {
    const aiHandler = annotationHandler(comment)?.origin === "ai" ||
      (!comment.resolvedByIdentity && isAiActor(comment.resolvedBy));
    return {
      ...comment,
      modelProvider: undefined,
      originalModelProvider: undefined,
      modelCorrectedAt: undefined,
      deletedBy: visibleActor(comment.deletedBy),
      ...(aiHandler ? { resolvedBy: undefined, resolvedByIdentity: undefined } : {}),
      replies: comment.replies?.filter(reply => reply.author.origin !== "ai"),
    };
  });
}

function humanTracking(tracking?: ChangeTracking): ChangeTracking | undefined {
  if (!tracking) return undefined;
  const humanRun = (run: ChangeRun) => {
    if (!run.by?.provider) return run;
    const { provider: _provider, ...by } = run.by;
    return { ...run, by };
  };
  return { runs: tracking.runs.map(humanRun), deleted: tracking.deleted.map(humanRun) };
}

function humanBlockTracking(tracking?: Content["changeTracking"]) {
  return tracking && { en: humanTracking(tracking.en), zh: humanTracking(tracking.zh) };
}

export function humanContent(content: Content): Content {
  return {
    ...content,
    actor: visibleActor(content.actor),
    changeTracking: humanBlockTracking(content.changeTracking),
  };
}

function projectEntries<T, U>(entries: Record<string, T>, project: (entry: T) => U) {
  return Object.fromEntries(Object.entries(entries).map(([id, entry]) => [id, project(entry)]));
}

export function visibleState(state: DocState, workspaceId: string, access: WorkspaceAccess, versionCreatedAt?: string): DocState {
  const comments = visibleAnnotations(state.comments, workspaceId, access, versionCreatedAt);
  if (access.canViewAiContributions) return comments === state.comments ? state : { ...state, comments };
  return {
    ...state,
    comments,
    humanAttributionOnly: true,
    blocks: projectEntries(state.blocks, humanContent),
    baseline: projectEntries(state.baseline, humanContent),
    removedBlocks: state.removedBlocks && projectEntries(state.removedBlocks, item => ({
      ...item,
      content: humanContent(item.content),
      baseline: humanContent(item.baseline),
      deletionTracking: humanBlockTracking(item.deletionTracking),
    })),
    sourceDrafts: state.sourceDrafts && projectEntries(state.sourceDrafts, draft => ({
      ...draft,
      changeTracking: draft.changeTracking && {
        base: humanTracking(draft.changeTracking.base)!,
        current: humanTracking(draft.changeTracking.current)!,
      },
    })),
    projectTrash: state.projectTrash && projectEntries(state.projectTrash, item => ({
      ...item, actor: visibleActor(item.actor) || "",
    })),
  };
}

export function visibleDocument(doc: Envelope, workspaceId: string, access: WorkspaceAccess): Envelope {
  return { ...doc, state: visibleState(doc.state, workspaceId, access), visibilityKey: workspaceVisibilityKey(access) };
}
