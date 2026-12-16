import { readFileSync } from "node:fs";
import { setImmediate } from "node:timers/promises";
import { versionNumber } from "../server/reference-identifiers.mjs";
import { applyTextPatches, PatchError } from "./patch";
import { alignContent, contentSync, editContent } from "./content-state";
import { commentOrigin, isOpenAnnotation, maxAnnotationReplyLength } from "./comments";
import { annotationModelIdentity, withAnnotationModel } from "./annotation-identity";
import { applySource, maxSourceLength, sourceKey, sourceTarget, SourceError, validateSource } from "./source-edit";
import { mergeSources, moveSourceConflicts, rebaseSourceConflicts, type SourceMergePreview } from "./source-merge";
import { recoverParagraphPartitions } from "./source-partitions";
import { applyProjectFileAction, ProjectFileError } from "./project-files";
import { database } from "./sqlite";
import { getDatabase, legacySeedPath } from "../server/database.mjs";
import { workspaceAccess, requireWorkspace, requireAction } from "../server/collaboration.mjs";
import { DEFAULT_WORKSPACE, workspacePath, type Workspace, type WorkspaceAccess } from "./workspaces";
import { canViewVersionAnnotations, humanContent, isAiActor, visibleActor, visibleAnnotations, visibleState } from "./workspace-visibility";
import { currentCitations, currentReferences, enrichManuscript, manuscriptSource, metadata, SOURCE_INDEX_VERSION, type Manuscript } from "./manuscript";
import { isAiProvider } from "./ai-provider";
import { trackChanges, trackSourceDraft } from "./change-tracking";
import { attributeAppliedDraft } from "./draft-tracking";
import { computeVersionSummary } from "./review-state";
import { blockHistoryLabels, isBlockHistoryChanged, type BlockRevision } from "./version-comparison";
import type { Action, ActorIdentity, AnnotationModelTarget, Comment, Content, DocState, Envelope } from "./types";

const DB = () => database();
const now = () => new Date().toISOString();
const manuscriptCache = new Map<string, Manuscript>();
const emptyManuscript = enrichManuscript({
  filename: "", original: "", bib: "", blocks: [], cites: {}, refs: {}, bibliography: {},
});

export class AppError extends Error {
  constructor(
    public status: number,
    message: string,
    public extra: unknown = {},
  ) {
    super(message);
  }
}

export function annotationModelTarget(value: unknown): AnnotationModelTarget {
  if (value === undefined || value === "creator") return "creator";
  if (value === "completion") return value;
  throw new AppError(400, "供应商修改对象须为 creator 或 completion");
}

function requireAnnotationModelAccess(comment: Comment | undefined, target: AnnotationModelTarget, userId: string, owner: boolean) {
  const subject = comment && annotationModelIdentity(comment, target);
  if (!subject || subject.origin !== "ai") throw new AppError(404, target === "completion" ? "未找到 AI 处理署名" : "未找到 AI 批注");
  if (!owner && subject.userId !== userId) throw new AppError(403, "只有 AI 所属用户或工作区所有者可以修改供应商名称");
}

function requireVisibleAnnotation(action: Action, comments: Comment[], workspaceId: string, access: WorkspaceAccess) {
  if (!action.commentId) return;
  const comment = comments.find(item => item.id === action.commentId);
  if (!comment || !visibleAnnotations([comment], workspaceId, access).length)
    throw new AppError(404, "未找到批注");
  if (action.kind === "annotation_model" && !access.canViewAiContributions)
    throw new AppError(404, "未找到 AI 署名");
}

export function getWorkspace(id = DEFAULT_WORKSPACE): Workspace & { originalManuscriptId: string | null } {
  const row = getDatabase().prepare(
    "SELECT id,name,created_at AS createdAt,original_manuscript_id AS originalManuscriptId FROM workspaces WHERE id=?",
  ).get(id) as any;
  if (!row) throw new AppError(404, "工作区不存在");
  return row;
}

export function getSeed(state?: DocState): Manuscript {
  if (state?.sourceManuscript) {
    if (state.sourceManuscript.textCoverageVersion !== 1 || state.sourceManuscript.sourceIndexVersion !== SOURCE_INDEX_VERSION)
      state.sourceManuscript = enrichManuscript(state.sourceManuscript);
    return state.sourceManuscript;
  }
  const workspaceId = state?.workspaceId || DEFAULT_WORKSPACE;
  const id = state?.manuscriptId || "initial";
  if (id === "empty") return emptyManuscript;
  const key = workspaceId + ":" + id;
  const cached = manuscriptCache.get(key);
  if (cached) return cached;
  let payload: string;
  if (workspaceId === DEFAULT_WORKSPACE && id === "initial") {
    try {
      payload = readFileSync(legacySeedPath, "utf8");
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
      throw new AppError(503, "缺少旧版初始文稿，请按升级说明恢复数据目录中的文稿资料");
    }
  } else {
    const row = getDatabase()
      .prepare("SELECT payload FROM manuscripts WHERE id=? AND workspace_id=?")
      .get(id, workspaceId) as { payload: string } | undefined;
    if (!row) throw new AppError(404, "论文不属于此工作区");
    payload = row.payload;
  }
  const paper = enrichManuscript(JSON.parse(payload));
  manuscriptCache.set(key, paper);
  return paper;
}

function initialState(
  paper: Manuscript,
  manuscriptId = "initial",
  workspaceId = DEFAULT_WORKSPACE,
): DocState {
  const blocks: Record<string, Content> = {};
  for (const block of paper.blocks)
    blocks[block.id] = {
      en: block.en,
      zh: block.zh || "",
      sync: block.zh ? "aligned" : "en-updated",
    };
  return {
    schemaVersion: 2,
    workspaceId,
    manuscriptId,
    blocks,
    baseline: structuredClone(blocks),
    comments: [],
    checkpoint: {
      id: "original",
      label: manuscriptId === "empty" ? "尚未导入论文" : "原始导入 · " + paper.metadata!.shortTitle,
      createdAt: paper.importedAt || new Date().toISOString(),
    },
    recentOps: [],
  };
}

function initialWorkspaceState(workspaceId: string, originalManuscriptId: string | null) {
  if (workspaceId === DEFAULT_WORKSPACE && originalManuscriptId === "initial") {
    const paper = getSeed({ workspaceId, manuscriptId: originalManuscriptId } as DocState);
    return initialState(paper, originalManuscriptId, workspaceId);
  }
  return initialState(emptyManuscript, "empty", workspaceId);
}

function normalizeState(state: DocState, workspaceId = DEFAULT_WORKSPACE) {
  if (state.workspaceId && state.workspaceId !== workspaceId)
    throw new AppError(409, "文稿不属于此工作区");
  state.workspaceId = workspaceId;
  const paper = getSeed(state);
  recoverParagraphPartitions(paper, state);
  for (const block of paper.blocks) {
    const value: Content = {
      en: block.en,
      zh: block.zh || "",
      sync: block.zh ? "aligned" : "en-updated",
    };
    state.blocks[block.id] ||= structuredClone(value);
    state.baseline[block.id] ||= structuredClone(value);
    state.baseline[block.id].sync = contentSync(state.baseline[block.id], value);
    state.blocks[block.id].sync = contentSync(state.blocks[block.id], state.baseline[block.id]);
  }
  state.manuscriptId ||= "initial";
  if (!state.schemaVersion) {
    for (const comment of state.comments)
      if (
        comment.resolvedAt &&
        comment.resolvedAt <= state.checkpoint.createdAt
      )
        comment.archivedIn ||= state.checkpoint.id;
    state.schemaVersion = 2;
  }
  return state;
}

export function getDocumentRevision(workspaceId: string) {
  const row = getDatabase().prepare("SELECT revision FROM documents WHERE id=?").get(workspaceId) as { revision: number } | undefined;
  return row?.revision;
}

export async function getDocument(workspaceId = DEFAULT_WORKSPACE): Promise<Envelope> {
  const workspace = getWorkspace(workspaceId);
  let row = await DB()
    .prepare("SELECT revision,payload,updated_at FROM documents WHERE id=?")
    .bind(workspaceId)
    .first<any>();
  if (!row && workspaceId === DEFAULT_WORKSPACE) {
    await DB()
      .prepare("INSERT OR IGNORE INTO documents (id,revision,payload,last_operation,updated_at) VALUES (?,0,?,?,?)")
      .bind(workspaceId, JSON.stringify(initialWorkspaceState(workspaceId, workspace.originalManuscriptId)), "initial", now())
      .run();
    row = await DB()
      .prepare("SELECT revision,payload,updated_at FROM documents WHERE id=?")
      .bind(workspaceId)
      .first<any>();
  }
  if (!row) throw new AppError(404, "工作区文稿不存在");
  return {
    revision: row.revision,
    state: normalizeState(JSON.parse(row.payload), workspaceId),
    updatedAt: row.updated_at,
  };
}

export function listWorkspaces(userId = "1"): Workspace[] {
  const rows = getDatabase().prepare(
    "SELECT w.id,w.name,w.created_at AS createdAt,w.original_manuscript_id AS originalManuscriptId,d.updated_at AS updatedAt,d.payload FROM workspaces w LEFT JOIN documents d ON d.id=w.id ORDER BY w.created_at,w.id",
  ).all() as any[];
  return rows.filter(row => workspaceAccess(userId, row.id)).map(({ payload, originalManuscriptId, ...workspace }) => {
    const state = payload ? JSON.parse(payload) : initialWorkspaceState(workspace.id, originalManuscriptId);
    state.workspaceId = workspace.id;
    return { ...workspace, paperTitle: metadata(buildSource(state)).title };
  });
}

function workspaceName(name: string) {
  if (typeof name !== "string" || !name.trim() || name.trim().length > 80)
    throw new AppError(400, "工作区名称需为 1–80 个字符");
  return name.trim();
}

export function renameWorkspace(id: string, name: string, baseName: string) {
  const nextName = workspaceName(name);
  if (typeof id !== "string" || !id) throw new AppError(400, "工作区编号无效");
  if (typeof baseName !== "string") throw new AppError(400, "缺少当前工作区名称");
  getWorkspace(id);
  if (getDatabase().prepare("SELECT id FROM workspaces WHERE name=? COLLATE NOCASE AND id<>?").get(nextName, id))
    throw new AppError(409, "工作区名称已存在，请使用其他名称");
  const result = getDatabase().prepare(
    "UPDATE workspaces SET name=? WHERE id=? AND (name=? OR name=?)",
  ).run(nextName, id, baseName, nextName);
  if (!result.changes) {
    const workspace = getWorkspace(id);
    throw new AppError(409, `工作区已更名为“${workspace.name}”，请核对后再次保存`, { workspace });
  }
  return getWorkspace(id);
}

export function createWorkspace(name: string, id: string, ownerId = "1") {
  const nextName = workspaceName(name);
  if (typeof id !== "string" || !/^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/i.test(id))
    throw new AppError(400, "工作区编号无效");
  const db = getDatabase();
  const stamp = now();
  db.exec("BEGIN IMMEDIATE");
  try {
    const existing = db.prepare("SELECT id,name FROM workspaces WHERE id=?").get(id) as any;
    if (existing && (existing.name !== nextName || !workspaceAccess(ownerId, id)?.owner))
      throw new AppError(409, "此工作区编号已被使用");
    if (!existing && db.prepare("SELECT id FROM workspaces WHERE name=? COLLATE NOCASE").get(nextName))
      throw new AppError(409, "工作区名称已存在，请使用其他名称");
    if (!existing) {
      db.prepare("INSERT INTO workspaces(id,name,created_at) VALUES (?,?,?)").run(id, nextName, stamp);
      db.prepare("INSERT INTO workspace_owners(workspace_id,user_id) VALUES (?,?)").run(id, ownerId);
      db.prepare("INSERT INTO documents(id,revision,payload,last_operation,updated_at) VALUES (?,0,?,?,?)")
        .run(id, JSON.stringify(initialState(emptyManuscript, "empty", id)), "created", stamp);
    }
    db.exec("COMMIT");
  } catch (error) {
    db.exec("ROLLBACK");
    throw error;
  }
  return getWorkspace(id);
}

export function buildSource(state: DocState) {
  return manuscriptSource(getSeed(state), state);
}

function prepareSourceMerge(state: DocState, value: unknown) {
  const paper = getSeed(state);
  if (!paper.original) throw new AppError(400, "请先导入论文");
  if (state.sourceConflicts?.length) throw new AppError(409, "请先处理当前工作稿中的合并冲突");
  if (typeof value !== "string" || value.length > maxSourceLength)
    throw new AppError(400, "请粘贴完整的 LaTeX，源码不能超过 200 万字符");
  const current = manuscriptSource(paper, state);
  const base = state.sourceBaseline?.tex ?? manuscriptSource(paper, { blocks: state.baseline });
  try {
    validateSource(value);
    let merged = mergeSources(base, current, value);
    if (merged.text !== current) {
      try { validateSource(merged.text); }
      catch (error) {
        if (!(error instanceof SourceError)) throw error;
        // TeX delimiters can link otherwise independent word edits on the same line.
        merged = mergeSources(base, current, value, { refineLines: false });
        if (merged.text !== current) validateSource(merged.text);
      }
      if (merged.text.length > maxSourceLength) throw new SourceError(400, "合并后的源码不能超过 200 万字符");
    }
    return { ...merged, paper, current };
  } catch (error) {
    if (error instanceof SourceError) throw new AppError(error.status, error.message);
    throw error;
  }
}

export function previewSourceMerge({ state, revision }: Envelope, value: unknown): SourceMergePreview {
  const { current, text, changes, conflicts } = prepareSourceMerge(state, value);
  return {
    revision, manuscriptId: state.manuscriptId, baselineId: state.checkpoint.id,
    baselineLabel: state.checkpoint.label, changes, conflictCount: conflicts.length,
    canApply: current !== text || conflicts.length > 0,
  };
}

export function applyAction(
  doc: DocState,
  action: Action,
  actor: string,
  identity?: ActorIdentity,
): {
  state: DocState;
  checkpoint?: { id: string; label: string; payload: string };
} {
  const stamp = now();
  let checkpoint;
  if (!action.id || typeof action.id !== "string" || action.id.length > 150)
    throw new AppError(400, "缺少操作编号");
  const changesVisibility = action.kind === "annotation_delete" || action.kind === "annotation_restore";
  const state = changesVisibility ? { ...doc } : structuredClone(doc);
  if (action.kind === "edit" || action.kind === "edit_batch") {
    const batch = action.kind === "edit_batch";
    const edits = batch ? action.edits : [action];
    if (!Array.isArray(edits) || !edits.length)
      throw new AppError(400, "缺少要修改的区块");
    const seen = new Set<string>();
    for (const edit of edits) {
      if (!edit || typeof edit.blockId !== "string" || !Object.hasOwn(state.blocks, edit.blockId) ||
        (edit.lang !== "en" && edit.lang !== "zh"))
        throw new AppError(400, "段落或语言无效");
      const { blockId, lang, base, value } = edit;
      const key = JSON.stringify([blockId, lang]);
      if (seen.has(key) || (batch && typeof base !== "string"))
        throw new AppError(400, "批量编辑包含重复区块或缺少原文");
      seen.add(key);
      if (typeof value !== "string" || value.length > 160000)
        throw new AppError(400, "内容长度无效");
      const block = state.blocks[blockId];
      if (block[lang] !== base && (batch || block[lang] !== value))
        throw new AppError(409, batch
          ? "有区块已被修改，本次操作未写入。请核对当前文稿。"
          : "这段文字已在另一处修改。你的草稿已保留，请对照后合并。",
          { blockId, lang, current: block[lang], draft: value });
      if (editContent(block, state.baseline[blockId], lang, value)) {
        block.updatedAt = stamp;
        block.actor = actor;
      }
    }
  } else if (action.kind === "patch") {
    if (!Number.isInteger(action.expectedRevision))
      throw new AppError(400, "应用补丁前需要读取当前修订号");
    try {
      const changes = applyTextPatches(state.blocks, action.patches!);
      for (const change of changes) {
        const block = state.blocks[change.blockId];
        if (editContent(block, state.baseline[change.blockId], change.lang, change.value)) {
          block.updatedAt = stamp;
          block.actor = actor;
        }
      }
    } catch (error) {
      if (error instanceof PatchError) throw new AppError(error.status, error.message);
      throw error;
    }
  } else if (action.kind === "revert") {
    if (!Number.isInteger(action.expectedRevision))
      throw new AppError(400, "取消修改前需要读取当前修订号");
    if (!action.blockId || !Object.hasOwn(state.blocks, action.blockId) || !state.baseline[action.blockId])
      throw new AppError(404, "未找到段落");
    if (action.baselineId !== undefined && action.baselineId !== state.checkpoint.id)
      throw new AppError(409, "对照版本已更新，请核对后再次取消修改");
    const block = state.blocks[action.blockId];
    if (action.baseContent !== undefined) {
      if (!action.baseContent || typeof action.baseContent.en !== "string" || typeof action.baseContent.zh !== "string")
        throw new AppError(400, "段落对照内容无效");
      if (block.en !== action.baseContent.en || block.zh !== action.baseContent.zh)
        throw new AppError(409, "这段文字已在另一处修改，请核对后再次取消修改");
    }
    state.blocks[action.blockId] = { ...structuredClone(state.baseline[action.blockId]), updatedAt: stamp, actor };
  } else if (action.kind === "source_merge" || action.kind === "source_merge_resolve") {
    if (!Number.isInteger(action.expectedRevision) || !action.manuscriptId)
      throw new AppError(400, "合并前需要读取当前文稿和修订号");
    try {
      if (action.kind === "source_merge") {
        if (action.baselineId !== state.checkpoint.id)
          throw new AppError(409, "最近保留版本已更新，请重新预览");
        const { text, conflicts, current, paper } = prepareSourceMerge(state, action.value);
        if (text === current && !conflicts.length) throw new AppError(400, "没有可合并的改动");
        if (text !== current) applySource(state, paper, "full", text, actor);
        if (conflicts.length) state.sourceConflicts = conflicts.map((conflict, index) => ({ ...conflict, id: action.id + ":" + index }));
      } else {
        const conflicts = state.sourceConflicts || [];
        const conflict = conflicts.find(item => item.id === action.sourceConflictId);
        if (!conflict) throw new AppError(409, "此处冲突已更新");
        const paper = getSeed(state);
        const source = manuscriptSource(paper, state);
        const current = source.slice(conflict.start, conflict.end);
        if (action.base !== current) throw new AppError(409, "冲突位置的内容已更新，请重新核对");
        const resolution = action.sourceResolution;
        if (resolution === "incoming" && conflict.manual)
          throw new AppError(409, "冲突范围已随其他编辑扩大，请手动合并或保留当前内容");
        const value = resolution === "current" ? current : resolution === "incoming" ? conflict.incoming
          : resolution === "manual" ? action.value : undefined;
        if (typeof value !== "string" || value.length > maxSourceLength) throw new AppError(400, "合并结果格式或长度无效");
        const remaining = conflicts.filter(item => item.id !== conflict.id);
        if (value === current) state.sourceConflicts = remaining;
        else {
          const next = source.slice(0, conflict.start) + value + source.slice(conflict.end);
          applySource(state, paper, "full", next, actor);
          state.sourceConflicts = moveSourceConflicts(remaining, [{ start: conflict.start, end: conflict.end, text: value }]);
        }
        if (!state.sourceConflicts.length) delete state.sourceConflicts;
      }
    } catch (error) {
      if (error instanceof SourceError) throw new AppError(error.status, error.message);
      throw error;
    }
  } else if (["source_draft", "source_discard", "source_apply", "source_patch"].includes(action.kind)) {
    const paper = getSeed(state);
    if (!paper.original) throw new AppError(400, "请先导入论文");
    const scope = action.sourceScope!;
    try {
      if (!["full", "chapter", "bib"].includes(scope)) throw new AppError(400, "源码范围无效");
      const key = sourceKey(scope, action.chapter);
      const existing = state.sourceDrafts?.[key];
      const target = action.kind === "source_discard" || (action.kind === "source_draft" && existing)
        ? { value: existing?.base || "" } : sourceTarget(paper, state, scope, action.chapter);
      if (action.kind === "source_draft") {
        if (typeof action.value !== "string" || action.value.length > maxSourceLength || typeof action.base !== "string" || typeof action.draftBase !== "string")
          throw new AppError(400, "源码草稿格式或长度无效");
        if ((existing && (existing.value !== action.draftBase || existing.base !== action.base)) || (!existing && (action.base !== target.value || action.draftBase !== target.value)))
          throw new AppError(409, "源码草稿已在另一处更新，请核对后继续", { sourceKey: key, current: existing?.value ?? target.value, draft: action.value, canOverwrite: true });
        state.sourceDrafts ||= {};
        const base=existing?.base ?? action.base;
        state.sourceDrafts[key] = { scope, chapter: action.chapter, base, value: action.value, updatedAt: stamp,
          ...(identity ? {changeTracking:trackSourceDraft(base,existing?.value ?? target.value,action.value,existing?.changeTracking,identity,stamp,action.id)} : existing?.changeTracking ? {changeTracking:existing.changeTracking} : {}) };
      } else {
        if (!Number.isInteger(action.expectedRevision)) throw new AppError(400, "更新源码前需要读取当前修订号");
        if (action.kind === "source_patch") {
          const patches = action.sourcePatches;
          if (!Array.isArray(patches) || !patches.length || patches.length > 100) throw new AppError(400, "一次源码补丁需要 1 至 100 处修改");
          const ranges = patches.map(patch => {
            if (typeof patch?.old_text !== "string" || typeof patch?.new_text !== "string" || (!patch.old_text && target.value)) throw new AppError(400, "源码补丁需要精确的原文上下文");
            const start = target.value.indexOf(patch.old_text);
            if (start < 0 || (patch.old_text && target.value.indexOf(patch.old_text, start + 1) >= 0)) throw new AppError(409, "源码补丁的原文未匹配或出现多次，请重新读取");
            return { start, end: start + patch.old_text.length, text: patch.new_text };
          }).sort((a,b) => a.start-b.start);
          for (let i=1;i<ranges.length;i++) if (ranges[i].start < ranges[i-1].end || ranges[i].start === ranges[i-1].start) throw new AppError(409, "源码补丁范围重叠");
          let value = target.value;
          for (const range of ranges.toReversed()) value = value.slice(0,range.start)+range.text+value.slice(range.end);
          applySource(state, paper, scope, value, actor, action.chapter);
        } else {
          if (!existing || existing.value !== action.value) throw new AppError(409, "源码草稿已更新，请重新读取后操作");
          if (action.kind === "source_apply") {
            if (target.value !== existing.base) throw new AppError(409, "正文或源码已在另一处修改。草稿已保留，请对照最新源码后再应用。", { current: target.value, draft: existing.value });
            if (existing.value !== existing.base) applySource(state, paper, scope, existing.value, actor, action.chapter);
          }
          delete state.sourceDrafts![key];
        }
      }
    } catch (error) {
      if (error instanceof SourceError) throw new AppError(error.status, error.message);
      throw error;
    }
  } else if (action.kind === "file") {
    try { applyProjectFileAction(state, getSeed(state), action, actor); }
    catch (error) {
      if (error instanceof ProjectFileError || error instanceof SourceError) throw new AppError(error.status, error.message);
      throw error;
    }
  } else if (action.kind === "comment") {
    const comment = action.comment;
    if (
      !comment ||
      !state.blocks[comment.blockId] ||
      !["en", "zh"].includes(comment.lang) ||
      !comment.body?.trim() ||
      comment.body.length > 10000 ||
      (comment.quote !== undefined && typeof comment.quote !== "string") ||
      comment.quote?.length > 20000 ||
      (comment.anchorSource !== undefined && (typeof comment.anchorSource !== "string" || comment.anchorSource.length > 2000000))
    )
      throw new AppError(400, "批注内容无效");
    if (!state.comments.some((item) => item.id === comment.id))
      state.comments.push({
        ...comment,
        body: comment.body.trim(),
        quote: comment.quote || "",
        anchorSource: comment.quote?.trim() ? comment.anchorSource ?? state.blocks[comment.blockId][comment.lang] : undefined,
        actor,
        origin: identity?.origin || commentOrigin({ actor }),
        authorUserId: identity?.userId,
        modelProvider: identity?.origin === "ai" ? identity.provider : undefined,
        createdAt: stamp,
        resolvedAt: undefined,
        resolvedBy: undefined,
        resolvedByIdentity: undefined,
        resolution: undefined,
        archivedIn: undefined,
        deletedAt: undefined,
        deletedBy: undefined,
        replies: undefined,
      });
  } else if (action.kind === "annotation_reply") {
    if (!identity) throw new AppError(401, "请先登录后追评");
    if (!Number.isInteger(action.expectedRevision)) throw new AppError(400, "追评前需要读取当前修订号");
    const comment = state.comments.find(item => item.id === action.commentId);
    if (!comment) throw new AppError(404, "未找到批注");
    if (!isOpenAnnotation(comment)) throw new AppError(409, "仅待处理批注可以追评");
    if (typeof action.body !== "string" || !action.body.trim() || action.body.length > maxAnnotationReplyLength)
      throw new AppError(400, `追评须为不超过 ${maxAnnotationReplyLength} 字符的非空文字`);
    if (identity.origin === "ai" && !isAiProvider(identity.provider))
      throw new AppError(400, "AI 追评必须填写 model_provider（供应商名称）");
    comment.replies ??= [];
    if (!comment.replies.some(reply => reply.id === action.id)) {
      comment.replies.push({
        id: action.id,
        body: action.body.trim(),
        createdAt: stamp,
        author: {
          userId: identity.userId,
          username: identity.username,
          origin: identity.origin,
          provider: identity.origin === "ai" ? identity.provider : undefined,
        },
      });
    }
  } else if (action.kind === "annotation_model") {
    const comment = state.comments.find(item => item.id === action.commentId);
    const target = annotationModelTarget(action.modelTarget);
    if (!comment || annotationModelIdentity(comment, target)?.origin !== "ai") throw new AppError(404, "未找到 AI 署名");
    if (target === "completion" && action.baseResolvedAt !== undefined && action.baseResolvedAt !== comment.resolvedAt)
      throw new AppError(409, "此批注的完成状态已更新，请刷新后重试");
    if (!isAiProvider(action.modelProvider)) throw new AppError(400, "AI 模型名称无效");
    Object.assign(comment, withAnnotationModel(comment, target, action.modelProvider, stamp));
    comment.updatedAt = stamp;
  } else if (changesVisibility) {
    if (!Number.isInteger(action.expectedRevision))
      throw new AppError(400, "删除或恢复批注前需要读取当前修订号");
    const index = state.comments.findIndex(item => item.id === action.commentId);
    if (index < 0) throw new AppError(404, "未找到批注");
    const comment = { ...state.comments[index], updatedAt: stamp };
    if (comment.archivedIn) throw new AppError(409, "此批注已归档到保留版本，历史批注保持不变");
    if (action.kind === "annotation_delete") {
      if (comment.deletedAt) throw new AppError(409, "此批注已删除");
      comment.deletedAt = stamp;
      comment.deletedBy = actor;
    } else {
      if (!comment.deletedAt) throw new AppError(409, "此批注未删除");
      delete comment.deletedAt;
      delete comment.deletedBy;
    }
    state.comments = state.comments.with(index, comment);
  } else if (action.kind === "resolve" || action.kind === "annotation") {
    const comment = state.comments.find((item) => item.id === action.commentId);
    if (!comment) throw new AppError(404, "未找到批注");
    const resolutionConflict = {
      commentId: comment.id, current: action.body !== undefined ? comment.body : comment.resolution || "", draft: action.resolution ?? action.body ?? "",
      canOverwrite: !comment.resolvedAt && !comment.archivedIn && !comment.deletedAt,
    };
    if (comment.deletedAt)
      throw new AppError(409, "此批注已删除，请先恢复后再编辑或处理", resolutionConflict);
    if (comment.archivedIn)
      throw new AppError(409, "此批注已归档到保留版本，请添加后续批注", resolutionConflict);
    if (
      (action.baseResolution !== undefined && action.baseResolution !== (comment.resolution || "") && action.resolution !== comment.resolution) ||
      (action.baseResolvedAt !== undefined && action.baseResolvedAt !== (comment.resolvedAt || ""))
    )
      throw new AppError(409, "批注的处理结果或状态已在另一处更新，请核对后重试", resolutionConflict);
    if (action.annotationStatus !== undefined && !["open", "completed"].includes(action.annotationStatus))
      throw new AppError(400, "批注状态无效");
    if (action.resolution !== undefined && (typeof action.resolution !== "string" || action.resolution.length > 10000))
      throw new AppError(400, "处理结果须为不超过 10000 字符的文字");
    const completing = action.kind === "resolve" || action.annotationStatus === "completed";
    if (completing && (identity?.origin === "ai" || (!identity && commentOrigin({ actor }) === "ai")) && !isAiProvider(identity?.provider))
      throw new AppError(400, "AI 完成批注必须填写 model_provider（供应商名称）");
    const resolution = action.resolution ?? comment.resolution ?? "";
    if (
      commentOrigin(comment) === "human" && !resolution.trim() &&
      (completing || (comment.resolvedAt && action.annotationStatus !== "open" && action.resolution !== undefined))
    )
      throw new AppError(400, "人工批注须填写处理结果后才能标为已处理；无需修改正文时，填写答复或说明即可");
    if (action.body !== undefined) {
      if (
        typeof action.body !== "string" ||
        !action.body.trim() ||
        action.body.length > 10000
      )
        throw new AppError(400, "批注内容无效");
      comment.body = action.body.trim();
    }
    if (action.resolution !== undefined) comment.resolution = action.resolution;
    if (completing) {
      comment.resolvedAt = stamp;
      comment.resolvedBy = actor;
      comment.resolvedByIdentity = identity ? {
        userId: identity.userId, username: identity.username, origin: identity.origin,
        ...(identity.origin === "ai" && identity.provider ? { provider: identity.provider } : {}),
      } : undefined;
      comment.resolution = resolution.trim();
    } else if (action.annotationStatus === "open") {
      delete comment.resolvedAt;
      delete comment.resolvedBy;
      delete comment.resolvedByIdentity;
    } else if (comment.resolvedAt && action.resolution !== undefined) {
      comment.resolution = resolution.trim();
    }
    comment.updatedAt = stamp;
  } else if (action.kind === "align") {
    if (!action.blockId || !state.blocks[action.blockId])
      throw new AppError(404, "未找到段落");
    alignContent(state.blocks[action.blockId]);
  } else if (action.kind === "checkpoint") {
    const id = crypto.randomUUID();
    const label = (action.label || "保留版本").trim().slice(0, 160);
    for (const comment of state.comments) {
      if (!comment.quote?.trim() || comment.archivedIn || comment.anchorSource !== undefined) continue;
      const before = (state.baseline[comment.blockId] || state.removedBlocks?.[comment.blockId]?.baseline)?.[comment.lang];
      const current = (state.blocks[comment.blockId] || state.removedBlocks?.[comment.blockId]?.content)?.[comment.lang];
      comment.anchorSource = before?.includes(comment.quote) ? before : current?.includes(comment.quote) ? current : before || current;
    }
    const historical = structuredClone(state);
    historical.reviewBase = { mode: "captured", manuscriptId: state.manuscriptId, checkpoint: structuredClone(state.checkpoint) };
    historical.checkpoint = { id, label, createdAt: stamp };
    // Preserve the review as it existed before the live baseline reset/archive.
    checkpoint = { id, label, payload: JSON.stringify(historical) };
    state.baseline = structuredClone(state.blocks);
    if (state.sourceBaseline) state.sourceBaseline = { tex: buildSource(state), bib: getSeed(state).bib };
    for (const removed of Object.values(state.removedBlocks || {})) removed.baseline = { en: "", zh: "", sync: "en-updated" };
    state.checkpoint = { id, label, createdAt: stamp };
    delete state.reviewBase;
    for (const comment of state.comments)
      if (comment.resolvedAt && !comment.archivedIn && !comment.deletedAt) comment.archivedIn = id;
  } else throw new AppError(400, "不支持此操作");
  const changesSource = ["edit", "edit_batch", "patch", "revert", "source_apply", "source_patch", "file"].includes(action.kind);
  if (changesSource && doc.sourceConflicts?.length)
    state.sourceConflicts = rebaseSourceConflicts(doc.sourceConflicts, buildSource(doc), buildSource(state));
  if (identity && (changesSource || action.kind === "source_merge" || action.kind === "source_merge_resolve")) {
    let reconcile:Parameters<typeof trackChanges>[5];
    if(action.kind==="source_apply" && action.sourceScope!=="bib"){
      const draft=doc.sourceDrafts?.[sourceKey(action.sourceScope!,action.chapter)];
      if(draft){
        const target=sourceTarget(getSeed(doc),doc,action.sourceScope!,action.chapter);
        const oldBlocks=new Map(target.blocks.map(block=>[block.id,block]));
        const newBlocks=new Map((state.sourceManuscript?.blocks||[]).map(block=>[block.id,block]));
        reconcile=change=>attributeAppliedDraft(change,draft,
          oldBlocks.has(change.id)?oldBlocks.get(change.id)!.start-target.start:undefined,
          newBlocks.has(change.id)?newBlocks.get(change.id)!.start-target.start:undefined,action.id);
      }
    }
    trackChanges(doc, state, identity, stamp, action.id, reconcile);
  }
  state.recentOps = [...state.recentOps.slice(-99), action.id];
  return { state, checkpoint };
}

export async function mutate(
  action: Action,
  actor = "本人",
  workspaceId = DEFAULT_WORKSPACE,
  identity?: ActorIdentity,
): Promise<Envelope> {
  for (let attempt = 0; attempt < 6; attempt++) {
    if (action.workspaceId && action.workspaceId !== workspaceId)
      throw new AppError(409, "操作不属于此工作区");
    const current = await getDocument(workspaceId);
    if (
      action.manuscriptId &&
      action.manuscriptId !== current.state.manuscriptId
    )
      throw new AppError(
        409,
        "The active manuscript has changed. Reload before editing.",
      );
    if (current.state.recentOps.includes(action.id)) {
      if (action.kind === "source_merge" || action.kind === "source_merge_resolve")
        return { ...current, seed: { ...getSeed(current.state), formatVersion: 3 } };
      return current;
    }
    if (
      action.expectedRevision !== undefined &&
      action.expectedRevision !== current.revision
    )
      throw new AppError(409, "文稿已更新，请重新读取后操作", {
        revision: current.revision,
      });
    if (identity && action.commentId)
      requireVisibleAnnotation(action, current.state.comments, workspaceId, requireWorkspace(identity.userId, workspaceId));
    let changed;
    if (action.kind === "restore") {
      if (action.expectedRevision === undefined)
        throw new AppError(400, "恢复版本前需要读取当前修订号");
      const restored = await readVersion(action.versionId || "", workspaceId);
      const target =
        action.versionId === "original"
          ? { label: "原始导入" }
          : await DB()
              .prepare("SELECT label FROM checkpoints WHERE id=? AND workspace_id=?")
              .bind(action.versionId, workspaceId)
              .first<any>();
      if (!target) throw new AppError(404, "版本不存在于此工作区");
      if (identity) trackChanges(current.state, restored, identity, now(), action.id);
      restored.baseline = structuredClone(restored.blocks);
      for (const removed of Object.values(restored.removedBlocks || {}))
        removed.baseline = { en: "", zh: "", sync: "en-updated" };
      delete restored.reviewBase;
      if (restored.sourceBaseline) restored.sourceBaseline = { tex: buildSource(restored), bib: getSeed(restored).bib };
      restored.recentOps = [...current.state.recentOps.slice(-99), action.id];
      restored.checkpoint = {
        id: action.versionId!,
        label: target.label,
        createdAt: now(),
      };
      for (const comment of restored.comments)
        if (comment.resolvedAt && !comment.deletedAt) comment.archivedIn ||= action.versionId;
      changed = {
        state: restored,
        checkpoint: {
          id: crypto.randomUUID(),
          label: "恢复前自动备份 · " + now(),
          payload: JSON.stringify(current.state),
        },
      };
    } else changed = applyAction(current.state, action, actor, identity);
    const stamp = now();
    const revision = current.revision + 1;
    const queries = [];
    if (changed.checkpoint) {
      const version = changed.checkpoint;
      queries.push(
        DB()
          .prepare(
            "INSERT INTO checkpoints (id,label,payload,created_at,actor,workspace_id,automatic_backup) SELECT ?,?,?,?,?,?,? FROM documents WHERE id=? AND revision=?",
          )
          .bind(
            version.id,
            version.label,
            version.payload,
            stamp,
            actor,
            workspaceId,
            Number(action.kind === "restore"),
            workspaceId,
            current.revision,
          ),
      );
    }
    const updateIndex = queries.length;
    queries.push(
      DB()
        .prepare(
          "UPDATE documents SET revision=?,payload=?,last_operation=?,updated_at=? WHERE id=? AND revision=?",
        )
        .bind(
          revision,
          JSON.stringify(changed.state),
          action.id,
          stamp,
          workspaceId,
          current.revision,
        ),
    );
    queries.push(
      DB()
        .prepare(
          "INSERT INTO activity (id,kind,detail,created_at,actor,workspace_id) SELECT ?,?,?,?,?,? FROM documents WHERE id=? AND revision=? AND last_operation=?",
        )
        .bind(
          crypto.randomUUID(),
          action.kind,
          JSON.stringify({
            blockId: action.blockId,
            lang: action.lang,
            commentId: action.commentId,
            ...(action.kind === "annotation_model" ? { modelTarget: action.modelTarget || "creator", modelProvider: action.modelProvider } : {}),
            label: action.label,
            ...(action.versionId ? { versionId: action.versionId } : {}),
            patches: action.patches?.map(({ block_id, language }) => ({ block_id, language })),
            edits: action.kind === "edit_batch" ? action.edits?.map(({ blockId, lang }) => ({ blockId, lang })) : undefined,
            ...(action.kind === "file" ? { operation: action.fileOperation, path: action.filePath, newPath: action.newPath } : {}),
          }),
          stamp,
          actor,
          workspaceId,
          workspaceId,
          revision,
          action.id,
        ),
    );
    if (identity && action.kind === "annotation_model") {
      const target = annotationModelTarget(action.modelTarget);
      const eventAt = target === "completion" ? current.state.comments.find(item => item.id === action.commentId)!.resolvedAt! : "";
      queries.push(DB().prepare(`INSERT INTO annotation_model_overrides(workspace_id,comment_id,target,event_at,model_provider,changed_by,updated_at)
        SELECT ?,?,?,?,?,?,? FROM documents WHERE id=? AND revision=? AND last_operation=?
        ON CONFLICT(workspace_id,comment_id,target,event_at) DO UPDATE SET model_provider=excluded.model_provider,changed_by=excluded.changed_by,updated_at=excluded.updated_at`)
        .bind(workspaceId,action.commentId,target,eventAt,action.modelProvider,identity.userId,stamp,workspaceId,revision,action.id));
    }
    const results = await DB().batch(queries, identity ? () => {
      if (action.commentId)
        requireVisibleAnnotation(action, current.state.comments, workspaceId, requireWorkspace(identity.userId, workspaceId));
      if (["comment", "annotation", "resolve", "annotation_delete", "annotation_restore", "annotation_model"].includes(action.kind)) {
        const access = requireAction(identity.userId, workspaceId, { kind: "comment" });
        if (action.kind === "annotation_model") {
          requireAnnotationModelAccess(current.state.comments.find(item => item.id === action.commentId), annotationModelTarget(action.modelTarget), identity.userId, Boolean(access?.owner));
        } else if (action.kind !== "comment") {
          const comment = current.state.comments.find(item => item.id === action.commentId);
          if (!comment || (!access?.owner && (comment.authorUserId || "1") !== identity.userId))
            throw new AppError(403, "只有批注所属用户或工作区所有者可以修改此批注");
        }
      } else {
        const access = requireAction(identity.userId, workspaceId, action);
        if (action.kind === "file" && !access?.canEdit && (buildSource(current.state) !== buildSource(changed.state) || getSeed(current.state).bib !== getSeed(changed.state).bib))
          throw new AppError(403, "此文件操作会修改主稿或参考文献，需要正文编辑权限");
      }
    } : undefined);
    if (results[updateIndex].meta.changes)
      return {
        revision, state: changed.state, updatedAt: stamp,
        ...(changed.state.structureId !== current.state.structureId || action.kind === "restore"
          ? { seed: { ...getSeed(changed.state), formatVersion: 3 } } : {}),
      };
  }
  throw new AppError(409, "同时编辑较多，请稍后重试");
}

export async function importManuscript(
  paper: Manuscript,
  expectedRevision: number,
  workspaceId = DEFAULT_WORKSPACE,
  identity?: ActorIdentity,
) {
  const current = await getDocument(workspaceId);
  if (current.revision !== expectedRevision)
    throw new AppError(409, "文稿已更新，请先同步后再导入");
  const db = getDatabase();
  const id = crypto.randomUUID();
  const stamp = now();
  const importedPaper = identity
    ? { ...paper, importedBy: identity.username, importedByUserId: identity.userId }
    : paper;
  const nextState = initialState(importedPaper, id, workspaceId);
  const actor = identity?.username || "本人";
  db.exec("BEGIN IMMEDIATE");
  try {
    if (identity) { requireAction(identity.userId, workspaceId, { kind: "file" }); requireWorkspace(identity.userId, workspaceId, "edit"); }
    const locked = db.prepare("SELECT revision FROM documents WHERE id=?").get(workspaceId) as any;
    if (locked.revision !== expectedRevision)
      throw new AppError(409, "文稿已更新，请先同步后再导入");
    if (current.state.manuscriptId !== "empty")
      db.prepare("INSERT INTO checkpoints (id,label,payload,created_at,actor,workspace_id,automatic_backup) VALUES (?,?,?,?,?,?,1)").run(
        crypto.randomUUID(),
        "导入前自动备份 · " + getSeed(current.state).metadata!.shortTitle,
        JSON.stringify(current.state), stamp, actor, workspaceId,
      );
    db.prepare("INSERT INTO manuscripts (id,payload,created_at,workspace_id) VALUES (?,?,?,?)")
      .run(id, JSON.stringify(importedPaper), stamp, workspaceId);
    db.prepare("UPDATE documents SET revision=?,payload=?,last_operation=?,updated_at=? WHERE id=?")
      .run(current.revision + 1, JSON.stringify(nextState), "import-" + id, stamp, workspaceId);
    db.prepare("UPDATE workspaces SET original_manuscript_id=COALESCE(original_manuscript_id,?) WHERE id=?")
      .run(id, workspaceId);
    db.prepare("INSERT INTO activity (id,kind,detail,created_at,actor,workspace_id) VALUES (?,?,?,?,?,?)")
      .run(crypto.randomUUID(), "import", JSON.stringify({ manuscriptId: id }), stamp, actor, workspaceId);
    db.exec("COMMIT");
  } catch (error) {
    db.exec("ROLLBACK");
    throw error;
  }
  manuscriptCache.set(workspaceId + ":" + id, importedPaper);
  return getDocument(workspaceId);
}

function originalState(workspaceId: string) {
  const workspace = getWorkspace(workspaceId);
  if (!workspace.originalManuscriptId) throw new AppError(404, "此工作区尚未导入论文");
  const state = { workspaceId, manuscriptId: workspace.originalManuscriptId } as DocState;
  const paper = getSeed(state);
  const original = initialState(paper, workspace.originalManuscriptId, workspaceId);
  original.checkpoint.createdAt = paper.importedAt || workspace.createdAt;
  return original;
}

export async function listVersions(workspaceId = DEFAULT_WORKSPACE, access?: WorkspaceAccess) {
  const workspace = getWorkspace(workspaceId);
  const result = await DB()
    .prepare("SELECT id,label,created_at AS createdAt,actor FROM checkpoints WHERE workspace_id=? ORDER BY created_at DESC")
    .bind(workspaceId).all();
  const numbered = result.results.map((version: any) => ({
    ...version, number: versionNumber(workspaceId, version.id),
    actor: access?.canViewAiContributions === false ? visibleActor(version.actor) : version.actor,
  }));
  if (!workspace.originalManuscriptId) return numbered;
  const original = originalState(workspaceId);
  const paper = getSeed(original);
  const owner = getDatabase().prepare("SELECT username FROM accounts WHERE id=1").get() as { username?: string } | undefined;
  return [...numbered, {
    id: "original", number: "V000", label: original.checkpoint.label,
    createdAt: paper.importedAt || workspace.createdAt, actor: paper.importedBy || owner?.username || "导入",
  }];
}

function historySnapshotBlocks(path: "$.blocks" | "$.baseline", each: "jsonb_each" | "json_each") {
  return `(SELECT json_group_object(key, CASE WHEN key=?3 THEN json(value) ELSE json_object(
      'en', value ->> '$.en', 'zh', value ->> '$.zh', 'sync', value ->> '$.sync', 'alignment', value -> '$.alignment'
    ) END) FROM ${each}(data,'${path}'))`;
}

export async function listBlockHistory(workspaceId: string, manuscriptId: string, blockId: string, access: WorkspaceAccess, signal?: AbortSignal): Promise<BlockRevision[]> {
  const workspace = getWorkspace(workspaceId);
  const original = getSeed({ workspaceId, manuscriptId } as DocState);
  const findBlock = (paper: Manuscript) => paper.blocks.find(block => block.id === blockId && blockHistoryLabels.has(block.type));
  const figureAssets = (paper: Manuscript, versionId?: string) => ({
    assetId: paper.assetId,
    assetEndpoint: versionId ? workspacePath("/api/files?figure=1&version=" + encodeURIComponent(versionId), workspaceId) : undefined,
  });
  const importedBlock = findBlock(original);
  const originalVersionId: string | undefined = workspace.originalManuscriptId === manuscriptId ? "original" : undefined;
  const empty: Content = { en: "", zh: "", sync: "en-updated" };
  let previous = {
    versionId: originalVersionId,
    paper: original,
    state: undefined as Pick<DocState, "blocks"> | undefined,
    block: importedBlock,
    content: importedBlock ? { ...empty, en: importedBlock.en, zh: importedBlock.zh || "" } : empty,
    label: originalVersionId ? "V000 · 原始导入" : "原始导入",
  };
  const history: BlockRevision[] = [];
  const db = getDatabase();
  const versions = db.prepare(`SELECT id,label,created_at AS createdAt FROM checkpoints
    WHERE workspace_id=? AND automatic_backup=0 ORDER BY julianday(created_at),rowid`).all(workspaceId) as {
      id: string; label: string; createdAt: string;
    }[];
  const { version: sqliteVersion } = db.prepare("SELECT sqlite_version() AS version").get() as { version: string };
  const [sqliteMajor, sqliteMinor] = sqliteVersion.split(".").map(Number);
  const each = sqliteMajor > 3 || sqliteMinor >= 51 ? "jsonb_each" : "json_each";
  // Keep the text and alignment used by legacy paragraph repair and citation numbering.
  // Only the selected paragraph needs its complete tracking history.
  const snapshot = db.prepare(`WITH snapshot AS MATERIALIZED (
      SELECT jsonb(payload) AS data FROM checkpoints WHERE workspace_id=?1 AND id=?2
    )
    SELECT data ->> '$.workspaceId' AS workspaceId, data -> '$.sourceManuscript' AS paper,
      ${historySnapshotBlocks("$.blocks", each)} AS blocks,
      ${historySnapshotBlocks("$.baseline", each)} AS baseline,
      data -> ?5 AS deletionTracking
    FROM snapshot WHERE COALESCE(data ->> '$.manuscriptId','initial')=?4`);
  const deletionPath = `$.removedBlocks.${JSON.stringify(blockId)}.deletionTracking`;
  for (const version of versions) {
    await setImmediate(undefined, { signal });
    const { id, label, createdAt } = version;
    const row = snapshot.get(workspaceId, id, blockId, manuscriptId, deletionPath) as {
      workspaceId: string | null; paper: string | null; blocks: string; baseline: string; deletionTracking: string | null;
    } | undefined;
    if (!row) continue;
    if (row.workspaceId && row.workspaceId !== workspaceId) throw new AppError(409, "文稿不属于此工作区");
    const state: DocState = {
      workspaceId, manuscriptId, checkpoint: version,
      blocks: JSON.parse(row.blocks), baseline: JSON.parse(row.baseline), comments: [], recentOps: [],
      sourceManuscript: row.paper ? JSON.parse(row.paper) : undefined,
    };
    const paper = getSeed(state);
    recoverParagraphPartitions(paper, state);
    const block = findBlock(paper);
    const recorded = block ? state.blocks[blockId] || { ...empty, en: block.en, zh: block.zh || "" }
      : { ...empty, changeTracking: row.deletionTracking ? JSON.parse(row.deletionTracking) : undefined };
    const content = access.canViewAiContributions ? recorded : humanContent(recorded);
    const comparedBlock = block || previous.block;
    const number = versionNumber(workspaceId, id) ?? undefined;
    if (comparedBlock && isBlockHistoryChanged({ block: comparedBlock, content, baseline: previous.content })) {
      const { en, zh, changeTracking } = previous.content;
      const { type, number: blockNumber } = comparedBlock;
      history.push({
        version: { id, label, number, createdAt }, comparedTo: previous.label,
        block: { type, number: blockNumber },
        baseline: { en, zh, changeTracking },
        content: { en: content.en, zh: content.zh, changeTracking: content.changeTracking, updatedAt: content.updatedAt },
        context: {
          cites: currentCitations(paper, state), refs: currentReferences(paper, state),
          baselineCitations: { cites: currentCitations(previous.paper, previous.state) },
          humanAttributionOnly: access.canViewAiContributions ? undefined : true,
          ...(type === "figure" ? figureAssets(paper, id) : {}),
        },
        baselineAssets: type === "figure" ? figureAssets(previous.paper, previous.versionId) : undefined,
      });
    }
    // Even a skipped save is the baseline for the next manual version.
    previous = { versionId: id, paper, state: { blocks: state.blocks }, block, content, label: number || label };
  }
  return history.reverse();
}

const VERSION_SUMMARY_CACHE_VERSION = 1;

// Renaming a retained version only rewrites the checkpoints row's label; the
// immutable snapshot payload, document revision and summary cache stay intact.
export async function renameVersion(
  versionId: string,
  rawLabel: string,
  workspaceId = DEFAULT_WORKSPACE,
  userId?: string,
) {
  getWorkspace(workspaceId);
  const label = String(rawLabel || "").trim().slice(0, 160);
  if (!label) throw new AppError(400, "版本名称不能为空");
  if (versionId === "original") throw new AppError(400, "初始导入版本不能重命名");
  requireWorkspace(userId, workspaceId, "edit");
  const db = getDatabase();
  const current = db
    .prepare("SELECT label FROM checkpoints WHERE id=? AND workspace_id=?")
    .get(versionId, workspaceId) as { label?: string } | undefined;
  if (!current) throw new AppError(404, "版本不存在于此工作区");
  if (current.label === label) return { id: versionId, label, previousLabel: label };
  const stamp = now();
  db.exec("BEGIN IMMEDIATE");
  try {
    const result = db
      .prepare("UPDATE checkpoints SET label=? WHERE id=? AND workspace_id=?")
      .run(label, versionId, workspaceId);
    if (!result.changes) throw new AppError(404, "版本不存在于此工作区");
    db.prepare("INSERT INTO activity (id,kind,detail,created_at,actor,workspace_id) VALUES (?,?,?,?,?,?)").run(
      crypto.randomUUID(),
      "version_rename",
      JSON.stringify({ versionId, label, previousLabel: current.label }),
      stamp,
      String(userId ?? "1"),
      workspaceId,
    );
    db.exec("COMMIT");
  } catch (error) {
    db.exec("ROLLBACK");
    throw error;
  }
  return { id: versionId, label, previousLabel: current.label };
}

export async function listVersionSummaries(workspaceId = DEFAULT_WORKSPACE, access?: WorkspaceAccess) {
  const versions = await listVersions(workspaceId, access);
  // The shared cache contains complete attribution and is only safe for unrestricted readers.
  const fullVisibility = !access || (access.canViewEarlierAnnotations && access.canViewAiContributions);
  const db = getDatabase();
  const overrideStamp = (db.prepare("SELECT COALESCE(MAX(updated_at),'') AS stamp FROM annotation_model_overrides WHERE workspace_id=?").get(workspaceId) as { stamp?: string } | undefined)?.stamp || "";
  const cachedRows = (fullVisibility ? db.prepare("SELECT version_id,created_at,override_stamp,summary_version,payload FROM workspace_version_summaries WHERE workspace_id=?").all(workspaceId) : []) as {
    version_id: string; created_at: string; override_stamp: string; summary_version: number; payload: string;
  }[];
  const cachedById = new Map(cachedRows.map(row => [row.version_id, row]));
  const upsert = db.prepare(`INSERT INTO workspace_version_summaries(workspace_id,version_id,created_at,override_stamp,summary_version,payload)
    SELECT ?,?,?,?,?,? WHERE EXISTS(SELECT 1 FROM checkpoints WHERE workspace_id=? AND id=?) OR ?='original'
    ON CONFLICT(workspace_id,version_id) DO UPDATE SET
    created_at=excluded.created_at,override_stamp=excluded.override_stamp,summary_version=excluded.summary_version,payload=excluded.payload`);
  const results = [];
  for (const version of versions) {
    const hit = cachedById.get(version.id);
    if (hit && hit.created_at === version.createdAt && hit.override_stamp === overrideStamp && hit.summary_version === VERSION_SUMMARY_CACHE_VERSION) {
      results.push({ ...version, summary: JSON.parse(hit.payload) });
      continue;
    }
    let state: DocState;
    try {
      state = await readVersion(version.id, workspaceId, access);
    } catch (error) {
      // An automatic backup can expire after the version list was read.
      if (version.id !== "original" && error instanceof AppError && error.status === 404 &&
          !db.prepare("SELECT 1 FROM checkpoints WHERE workspace_id=? AND id=?").get(workspaceId, version.id)) continue;
      throw error;
    }
    const summary = computeVersionSummary(getSeed(state), state, version.actor);
    if (fullVisibility)
      upsert.run(workspaceId, version.id, version.createdAt, overrideStamp, VERSION_SUMMARY_CACHE_VERSION, JSON.stringify(summary), workspaceId, version.id, version.id);
    results.push({ ...version, summary });
  }
  return results;
}

export async function readVersion(id: string, workspaceId = DEFAULT_WORKSPACE, access?: WorkspaceAccess): Promise<DocState> {
  getWorkspace(workspaceId);
  if (id === "original") {
    const state = originalState(workspaceId);
    state.reviewBase = { mode: "original", manuscriptId: state.manuscriptId, checkpoint: structuredClone(state.checkpoint) };
    return access ? visibleState(state, workspaceId, access, state.checkpoint.createdAt) : state;
  }
  const row = await DB()
    .prepare("SELECT payload,created_at FROM checkpoints WHERE id=? AND workspace_id=?")
    .bind(id, workspaceId).first<any>();
  if (!row) throw new AppError(404, "版本不存在于此工作区");
  let state = normalizeState(JSON.parse(row.payload), workspaceId);
  if (!state.reviewBase) state = recoverLegacyReview(state, id, row.created_at, workspaceId);
  if (state.reviewBase) state.reviewBase.manuscriptId ||= state.manuscriptId;
  // This round's completed notes belong to the pre-archive review in history.
  for (const comment of state.comments) if (comment.archivedIn === id) delete comment.archivedIn;
  const corrections = getDatabase().prepare("SELECT comment_id,target,event_at,model_provider,updated_at FROM annotation_model_overrides WHERE workspace_id=?").all(workspaceId) as any[];
  const byId = new Map(corrections.map(item => [JSON.stringify([item.comment_id, item.target, item.event_at]), item]));
  for (const comment of state.comments) {
    for (const target of ["creator", "completion"] as const) {
      const correction = byId.get(JSON.stringify([comment.id, target, target === "completion" ? comment.resolvedAt : ""]));
      if (correction && annotationModelIdentity(comment, target)?.origin === "ai")
        Object.assign(comment, withAnnotationModel(comment, target, correction.model_provider, correction.updated_at));
    }
  }
  return access ? visibleState(state, workspaceId, access, row.created_at) : state;
}

// Correct the identity shown for an archived note without changing the saved snapshot.
export async function correctHistoricalAnnotationModel(workspaceId:string,versionId:string,commentId:string,modelProvider:string,userId:string,expectedRevision:number,modelTarget?:AnnotationModelTarget) {
  if (!isAiProvider(modelProvider)) throw new AppError(400,"AI 模型名称无效");
  const target = annotationModelTarget(modelTarget);
  const access=requireWorkspace(userId,workspaceId,"comment");
  if(!access.canViewAiContributions)throw new AppError(404,"未找到 AI 署名");
  const historical=await readVersion(versionId,workspaceId,access),comment=historical.comments.find(item=>item.id===commentId);
  const db=getDatabase();db.exec("BEGIN IMMEDIATE");
  try {
    const access=requireWorkspace(userId,workspaceId,"comment");
    if(!access.canViewAiContributions)throw new AppError(404,"未找到 AI 署名");
    const versionDate=db.prepare("SELECT created_at FROM checkpoints WHERE workspace_id=? AND id=?").get(workspaceId,versionId)?.created_at;
    if(!canViewVersionAnnotations(access,String(versionDate || "")))throw new AppError(404,"未找到批注");
    requireAnnotationModelAccess(comment, target, userId, Boolean(access?.owner));
    const current=db.prepare("SELECT revision,payload FROM documents WHERE id=?").get(workspaceId) as {revision:number;payload:string}|undefined;
    if (!current || current.revision!==expectedRevision) throw new AppError(409,"工作区已更新，请刷新后重试");
    const live = JSON.parse(current.payload).comments?.find((item:Comment)=>item.id===commentId);
    if (live && (target === "creator" || live.resolvedAt === comment!.resolvedAt)) throw new AppError(409,"此署名仍在当前稿中，请刷新后修改");
    const stamp=now();
    db.prepare(`INSERT INTO annotation_model_overrides(workspace_id,comment_id,target,event_at,model_provider,changed_by,updated_at) VALUES(?,?,?,?,?,?,?)
      ON CONFLICT(workspace_id,comment_id,target,event_at) DO UPDATE SET model_provider=excluded.model_provider,changed_by=excluded.changed_by,updated_at=excluded.updated_at`)
      .run(workspaceId,commentId,target,target === "completion" ? comment!.resolvedAt! : "",modelProvider,userId,stamp);
    db.exec("COMMIT");return {comment:withAnnotationModel(comment!,target,modelProvider,stamp),revision:current.revision};
  } catch(error){db.exec("ROLLBACK");throw error;}
}

function recoverLegacyReview(state: DocState, id: string, createdAt: string, workspaceId: string): DocState {
  const paper = getSeed(state);
  const alreadyRecorded = Object.entries(state.blocks).some(([key, block]) => block.en !== state.baseline[key]?.en || block.zh !== state.baseline[key]?.zh)
    || Object.values(state.removedBlocks || {}).some(item => item.baseline.en || item.baseline.zh)
    || !!state.sourceBaseline && (state.sourceBaseline.tex !== buildSource(state) || state.sourceBaseline.bib !== paper.bib);
  if (state.checkpoint.id !== id || alreadyRecorded) {
    state.reviewBase = { mode: "captured", manuscriptId: state.manuscriptId, ...(state.checkpoint.id !== id ? { checkpoint: structuredClone(state.checkpoint) } : {}) };
    return state;
  }
  const db = getDatabase();
  const manuscript = db.prepare("SELECT created_at FROM manuscripts WHERE id=? AND workspace_id=?").get(state.manuscriptId, workspaceId) as any;
  const since = manuscript?.created_at || getWorkspace(workspaceId).createdAt;
  const event = db.prepare("SELECT kind,created_at,detail FROM activity WHERE workspace_id=? AND kind IN ('checkpoint','restore') AND created_at>=? AND created_at<? ORDER BY created_at DESC LIMIT 1")
    .get(workspaceId, since, createdAt) as any;
  let previous: DocState | undefined;
  if (!event) {
    const older = db.prepare("SELECT payload FROM checkpoints WHERE workspace_id=? AND created_at>=? AND created_at<?").all(workspaceId, since, createdAt)
      .filter((item: any) => (JSON.parse(item.payload).manuscriptId || "initial") === state.manuscriptId);
    // Missing activity must not turn an uncertain predecessor into a fabricated
    // comparison with the original import.
    if (!older.length) {
      const imported = getSeed({ workspaceId, manuscriptId: state.manuscriptId } as DocState);
      previous = initialState(imported, state.manuscriptId, workspaceId);
      previous.checkpoint.createdAt = imported.importedAt || since;
    }
  } else {
    const detail = JSON.parse(event.detail);
    if (event.kind === "restore" && detail.versionId === "original") previous = originalState(workspaceId);
    else {
      const rows = event.kind === "restore" && detail.versionId
        ? db.prepare("SELECT payload FROM checkpoints WHERE workspace_id=? AND id=?").all(workspaceId, detail.versionId)
        : event.kind === "checkpoint" ? db.prepare("SELECT payload FROM checkpoints WHERE workspace_id=? AND created_at=?").all(workspaceId, event.created_at) : [];
      if (rows.length === 1) previous = normalizeState(JSON.parse((rows[0] as any).payload), workspaceId);
    }
  }
  if (!previous || previous.manuscriptId !== state.manuscriptId) {
    state.reviewBase = { mode: "unavailable", manuscriptId: state.manuscriptId };
    return state;
  }
  const empty = (): Content => ({ en: "", zh: "", sync: "en-updated" });
  state.baseline = Object.fromEntries(Object.keys(state.blocks).map(key => [key, structuredClone(previous!.blocks[key] || empty())]));
  for (const [key, item] of Object.entries(state.removedBlocks || {})) item.baseline = structuredClone(previous.blocks[key] || empty());
  state.sourceBaseline = { tex: buildSource(previous), bib: getSeed(previous).bib };
  state.reviewBase = { mode: "reconstructed", manuscriptId: state.manuscriptId, checkpoint: structuredClone(previous.checkpoint) };
  return normalizeState(state, workspaceId);
}

export async function listActivity(workspaceId = DEFAULT_WORKSPACE, access?: WorkspaceAccess) {
  getWorkspace(workspaceId);
  const rows = (await DB()
    .prepare("SELECT * FROM activity WHERE workspace_id=? ORDER BY created_at DESC LIMIT 100")
    .bind(workspaceId).all()).results as { kind: string; detail: string; actor: string; created_at: string }[];
  if (!access || (access.canViewEarlierAnnotations && access.canViewAiContributions)) return rows;
  const doc = await getDocument(workspaceId);
  const visibleIds = new Set(visibleAnnotations(doc.state.comments, workspaceId, access).map(comment => comment.id));
  return rows.flatMap(row => {
    const annotation = annotationActivityKinds.has(row.kind);
    if (annotation) {
      const { commentId } = JSON.parse(row.detail);
      if ((commentId && !visibleIds.has(commentId)) || !canViewVersionAnnotations(access, row.created_at) ||
          (!access.canViewAiContributions && (row.kind === "annotation_model" || isAiActor(row.actor)))) return [];
    }
    return [{ ...row, actor: access.canViewAiContributions ? row.actor : visibleActor(row.actor) ?? "" }];
  });
}

const annotationActivityKinds = new Set(["comment", "annotation", "annotation_reply", "resolve", "annotation_delete", "annotation_restore", "annotation_model"]);
