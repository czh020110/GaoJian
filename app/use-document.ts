"use client";
import { useEffect, useRef, useState, useCallback } from "react";
import { DEFAULT_WORKSPACE, workspacePath } from "../lib/workspaces";
import { alignContent, contentSync, editContent } from "../lib/content-state";
import { sourceKey, sourceTarget } from "../lib/source-edit";
import { manuscriptSource, type Manuscript } from "../lib/manuscript";
import { rebaseSourceConflicts } from "../lib/source-merge";
import type { Action, AnnotationIdentity, AnnotationReplyReceipt, AnnotationVisibilityReceipt, Envelope, ParagraphRestoreReceipt } from "../lib/types";

function optimistic(env: Envelope, q: Action[], identity: AnnotationIdentity, paper?: Manuscript): Envelope {
  const d = structuredClone(env);
  for (const [id, content] of Object.entries(d.state.blocks))
    if (d.state.baseline[id]) content.sync = contentSync(content, d.state.baseline[id]);
  for (const a of q) {
    if (a.manuscriptId && a.manuscriptId !== d.state.manuscriptId) continue;
    const b = a.blockId ? d.state.blocks[a.blockId] : null;
    if (a.kind === "edit" && b && a.lang) {
      editContent(b, d.state.baseline[a.blockId!], a.lang, a.value!);
    }
    if (
      a.kind === "comment" &&
      a.comment &&
      !d.state.comments.some((c) => c.id === a.comment!.id)
    )
      d.state.comments.push(a.comment);
    if (a.kind === "annotation" || a.kind === "resolve") {
      const c = d.state.comments.find((c) => c.id === a.commentId);
      if (c) {
        if (a.body !== undefined) c.body = a.body;
        if (a.resolution !== undefined) c.resolution = a.resolution;
        if (a.annotationStatus === "open") {
          delete c.resolvedAt;
          delete c.resolvedBy;
          delete c.resolvedByIdentity;
        }
        if (a.kind === "resolve" || a.annotationStatus === "completed") {
          c.resolvedAt = new Date().toISOString();
          c.resolvedBy = identity.username;
          c.resolvedByIdentity = identity;
        }
      }
    }
    if (a.kind === "align" && b) alignContent(b);
    if (a.kind === "source_draft" && a.sourceScope) {
      const key = sourceKey(a.sourceScope, a.chapter);
      d.state.sourceDrafts ||= {};
      d.state.sourceDrafts[key] = { ...d.state.sourceDrafts[key], scope: a.sourceScope, chapter: a.chapter, base: d.state.sourceDrafts[key]?.base ?? a.base!, value: a.value!, updatedAt: new Date().toISOString() };
    }
  }
  if (paper && d.state.sourceConflicts?.length && q.some(action => action.kind === "edit" && action.lang === "en"))
    d.state.sourceConflicts = rebaseSourceConflicts(d.state.sourceConflicts, manuscriptSource(paper, env.state), manuscriptSource(paper, d.state));
  return d;
}

function applyCommentReceipt(value: Envelope, receipt: AnnotationReplyReceipt | AnnotationVisibilityReceipt, actionId: string): Envelope | null {
  const { revision, updatedAt } = receipt;
  const commentId = "reply" in receipt ? receipt.commentId : receipt.comment.id;
  const index = value.state.comments.findIndex(comment => comment.id === commentId);
  if (index < 0) return null;
  const comment = { ...value.state.comments[index] };
  if ("reply" in receipt) {
    comment.replies = [...(comment.replies ?? []), receipt.reply];
  } else {
    comment.updatedAt = receipt.comment.updatedAt;
    if (receipt.comment.deletedAt) {
      comment.deletedAt = receipt.comment.deletedAt;
      comment.deletedBy = receipt.comment.deletedBy;
    } else {
      delete comment.deletedAt;
      delete comment.deletedBy;
    }
  }
  return {
    ...value, revision, updatedAt,
    state: {
      ...value.state,
      comments: value.state.comments.with(index, comment),
      recentOps: [...value.state.recentOps.slice(-99), actionId],
    },
  };
}

function restoreParagraph(value: Envelope, receipt: ParagraphRestoreReceipt, actionId: string): Envelope | null {
  const { revision, updatedAt, blockId, content, baseline, structureId, sourceConflicts } = receipt;
  const { state } = value;
  if (state.structureId !== structureId || !state.blocks[blockId] || !state.baseline[blockId]) return null;
  return {
    ...value, revision, updatedAt,
    state: {
      ...state,
      blocks: { ...state.blocks, [blockId]: content },
      baseline: { ...state.baseline, [blockId]: baseline },
      sourceConflicts,
      recentOps: [...state.recentOps.slice(-99), actionId],
    },
  };
}

export function useDocument(workspaceId = DEFAULT_WORKSPACE, userId = "1", username = "本人", initialVisibilityKey?: string) {
  const KEY = userId === "1" ? (workspaceId === DEFAULT_WORKSPACE ? "pi-maf-workspace-v1" : "gaojian-workspace-" + workspaceId) : "gaojian-user-" + userId + "-workspace-" + workspaceId;
  const api = (path: string) => workspacePath(path, workspaceId);
  const [data, setData] = useState<Envelope | null>(null),
    [seed, setSeed] = useState<any>(null),
    [status, setStatus] = useState<"loading" | "saved" | "saving" | "conflict" | "offline">("loading"),
    [error, setError] = useState(""),
    [conflict, setConflict] = useState<any>(null);
  const server = useRef<Envelope | null>(null),
    queue = useRef<Action[]>([]),
    busy = useRef(false),
    blocked = useRef(false),
    timer = useRef<any>(null),
    seedRef = useRef<any>(null);
  const write = () => {
    try {
      localStorage.setItem(KEY + "-queue", JSON.stringify(queue.current));
    } catch {
      setError("浏览器暂存空间不足。请保持页面打开，等待服务器同步。");
    }
  };
  const publish = () => {
    if (server.current) setData(optimistic(server.current, queue.current, { userId, username, origin: "human" }, seedRef.current));
  };
  const cache = (value: Envelope) => {
    try {
      localStorage.setItem(
        KEY + "-cache",
        JSON.stringify({ data: value, seed: seedRef.current }),
      );
    } catch {}
  };
  const accept = (value: Envelope, reset = false) => {
    if ((value.state.workspaceId || DEFAULT_WORKSPACE) !== workspaceId)
      throw new Error("服务器返回了其他工作区的内容");
    const current = server.current;
    if (!reset && current && (current.state.workspaceId || DEFAULT_WORKSPACE) === workspaceId && value.revision < current.revision)
      return;
    if (value.seed) { seedRef.current = value.seed; setSeed(value.seed); }
    server.current = value;
    publish();
    cache(value);
  };
  const flush = useCallback(async () => {
    if (busy.current || blocked.current || !server.current) return false;
    busy.current = true;
    let success = true;
    try {
      while (queue.current.length) {
        setStatus("saving");
        const a = queue.current[0];
        const res = await fetch(api("/api/action"), {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(a),
          signal: AbortSignal.timeout(15000),
        });
        const body: any = await res.json();
        if (res.status === 401) {
          write();
          location.assign("/login");
          return false;
        }
        if (!res.ok) {
          if (res.status === 409) {
            blocked.current = true;
            const draft = a.kind === "source_draft"
              ? queue.current.filter(item => item.kind === "source_draft" && sourceKey(item.sourceScope!,item.chapter) === sourceKey(a.sourceScope!,a.chapter)).at(-1)?.value
              : a.kind === "annotation" && a.resolution !== undefined
              ? queue.current.filter((item) => item.kind === "annotation" && item.commentId === a.commentId && item.resolution !== undefined).at(-1)?.resolution
              : body.draft;
            setConflict({ ...body, draft, action: a });
            setStatus("conflict");
          } else {
            setError(body.error || "同步失败");
            setStatus("offline");
          }
          success = false;
          break;
        }
        queue.current.shift();
        write();
        accept(body);
      }
      if (!queue.current.length) {
        setStatus("saved");
        setError("");
      }
    } catch {
      setStatus("offline");
      success = false;
    } finally {
      busy.current = false;
    }
    return success;
  }, [workspaceId]);
  const enqueue = useCallback(
    (a: Omit<Action, "id">) => {
      const item = {
        ...a,
        workspaceId,
        manuscriptId: server.current?.state.manuscriptId,
        id: crypto.randomUUID(),
      } as Action;
      const last = queue.current.at(-1);
      if (
        item.kind === "edit" &&
        last?.kind === "edit" &&
        last.blockId === item.blockId &&
        last.lang === item.lang &&
        !(busy.current && queue.current.length === 1)
      ) {
        last.value = item.value;
      } else if (
        item.kind === "source_draft" && last?.kind === "source_draft" &&
        sourceKey(item.sourceScope!,item.chapter) === sourceKey(last.sourceScope!,last.chapter) &&
        !(busy.current && queue.current.length === 1)
      ) {
        last.value = item.value;
      } else if (
        item.kind === "annotation" && last?.kind === "annotation" &&
        item.commentId === last.commentId &&
        item.resolution !== undefined && last.resolution !== undefined &&
        item.body === undefined && last.body === undefined &&
        item.annotationStatus === undefined && last.annotationStatus === undefined &&
        item.baseResolvedAt === last.baseResolvedAt &&
        !(busy.current && queue.current.length === 1)
      ) {
        last.resolution = item.resolution;
      } else queue.current.push(item);
      write();
      publish();
      setStatus(blocked.current ? "conflict" : "saving");
      clearTimeout(timer.current);
      timer.current = setTimeout(flush, 500);
    },
    [flush],
  );
  useEffect(() => {
    try {
      queue.current = JSON.parse(localStorage.getItem(KEY + "-queue") || "[]")
        .filter((action: Action) => (action.workspaceId || DEFAULT_WORKSPACE) === workspaceId);
      const prefs = JSON.parse(localStorage.getItem(KEY + "-cache") || "null");
      if (initialVisibilityKey !== undefined && prefs?.data?.visibilityKey === initialVisibilityKey) {
        seedRef.current = prefs.seed;
        setSeed(prefs.seed);
        accept(prefs.data, true);
      }
    } catch {}
    let alive = true;
    let stateRequest: AbortController | null = null;
    const refresh = async (initial = false) => {
      if (!alive || stateRequest) return;
      if (!initial && (busy.current || queue.current.length)) {
        await flush();
        return;
      }
      const controller = new AbortController();
      stateRequest = controller;
      const timeout = setTimeout(() => controller.abort(), initial ? 45000 : 15000);
      const requestedFrom = server.current;
      try {
        const query = initial ? new URLSearchParams({ init: "1" }) : new URLSearchParams({
          since: String(requestedFrom?.revision),
          format: "3",
          structure: requestedFrom?.state.structureId || "",
          manuscript: requestedFrom?.state.manuscriptId || "initial",
          visibilityKey: requestedFrom?.visibilityKey || "",
        });
        const r = await fetch(api("/api/state?" + query), { signal: controller.signal });
        if (!alive) return;
        if (r.status === 401) {
          write();
          location.assign("/login");
          return;
        }
        if (r.status === 403) { location.assign("/"); return; }
        if (!r.ok) throw new Error("无法连接服务器");
        const d: any = await r.json();
        if (!alive) return;
        if (!d.unchanged) accept(d, initial && server.current === requestedFrom);
        setStatus(queue.current.length ? "saving" : "saved");
        if (queue.current.length) await flush();
      } catch {
        if (alive) setStatus("offline");
      } finally {
        clearTimeout(timeout);
        stateRequest = null;
      }
    };
    refresh(true);
    const interval = setInterval(
      () => refresh(seedRef.current?.formatVersion !== 3),
      4000,
    );
    const online = () => refresh(seedRef.current?.formatVersion !== 3);
    window.addEventListener("online", online);
    const leave = (e: BeforeUnloadEvent) => {
      if (queue.current.length) {
        write();
        e.preventDefault();
        e.returnValue = "";
      }
    };
    window.addEventListener("beforeunload", leave);
    const hide = () => {
      write();
      if (queue.current.length && !busy.current && !blocked.current) {
        const body = JSON.stringify(queue.current[0]);
        if (body.length < 50000)
          fetch(api("/api/action"), {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body,
            keepalive: true,
          }).catch(() => {});
      }
    };
    window.addEventListener("pagehide", hide);
    return () => {
      alive = false;
      stateRequest?.abort();
      clearInterval(interval);
      clearTimeout(timer.current);
      window.removeEventListener("online", online);
      window.removeEventListener("beforeunload", leave);
      window.removeEventListener("pagehide", hide);
    };
  }, [flush]);
  const settle = async () => {
    for (let i = 0; i < 160 && busy.current; i++)
      await new Promise((resolve) => setTimeout(resolve, 100));
    return !busy.current && await flush() && !queue.current.length && !blocked.current;
  };
  const immediate = async (a: Omit<Action, "id">, actionId = crypto.randomUUID()) => {
    if (!(await settle())) throw new Error("请先完成同步或处理冲突。");
    const base = server.current!;
    const changesVisibility = a.kind === "annotation_delete" || a.kind === "annotation_restore";
    const commentOnly = changesVisibility || a.kind === "annotation_reply";
    let path = "/api/action";
    if (changesVisibility) path += "?visibility=1";
    else if (a.kind === "annotation_reply") path += "?reply=1";
    else if (a.kind === "revert") path += "?revert=1";
    if (base.visibilityKey) path += (path.includes("?") ? "&" : "?") + "visibilityKey=" + encodeURIComponent(base.visibilityKey);
    const signal = a.kind === "revert" || changesVisibility ? AbortSignal.timeout(15000) : undefined;
    const r = await fetch(api(path), {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        ...a,
        workspaceId,
        manuscriptId: a.manuscriptId ?? base.state.manuscriptId,
        id: actionId,
        expectedRevision: a.expectedRevision ?? base.revision,
      }),
      signal,
    });
    const d: any = await r.json();
    if (!r.ok) throw Object.assign(new Error(d.error), { status: r.status });
    const applyReceipt = commentOnly && (d.reply || d.comment)
      ? (value: Envelope) => applyCommentReceipt(value, d, actionId)
      : a.kind === "revert" && d.content
        ? (value: Envelope) => restoreParagraph(value, d, actionId)
        : null;
    if (applyReceipt) {
      const current = server.current!;
      if (current.revision >= d.revision) return current;
      const next = current.revision === base.revision && d.revision === current.revision + 1 &&
        current.state.manuscriptId === base.state.manuscriptId && current.state.structureId === base.state.structureId
        ? applyReceipt(current)
        : null;
      if (!next) {
        await refresh(signal);
        return server.current!;
      }
      server.current = next;
      const pending = [...queue.current];
      // Replay drafts over the restored source so their content and conflict offsets stay current.
      setData(previous => {
        if (previous?.revision === current.revision && previous.state.manuscriptId === current.state.manuscriptId &&
          (commentOnly || !pending.length)) {
          const updated = applyReceipt(previous);
          if (updated) return updated;
        }
        return optimistic(next, pending, { userId, username, origin: "human" }, seedRef.current);
      });
      const cacheReceipt = () => { if (server.current === next) cache(next); };
      if (typeof requestIdleCallback === "function") requestIdleCallback(cacheReceipt, { timeout: 1000 });
      else setTimeout(cacheReceipt, 0);
      setStatus(pending.length ? "saving" : "saved");
      return next;
    }
    accept(d);
    setStatus("saved");
    return d;
  };
  const resolveConflict = async (keepDraft: boolean) => {
    const a = conflict.action;
    const fresh: any = await fetch(api("/api/state")).then((r) => r.json());
    if (a.kind === "source_draft") {
      const key = sourceKey(a.sourceScope,a.chapter);
      const draft = fresh.state.sourceDrafts?.[key];
      const pending = queue.current.filter(item => item.kind === "source_draft" && sourceKey(item.sourceScope!,item.chapter) === key);
      const remaining = queue.current.filter(item => !pending.includes(item));
      if (keepDraft) {
        let current;
        try { current = draft?.value ?? sourceTarget(fresh.seed,fresh.state,a.sourceScope,a.chapter).value; }
        catch { setConflict({ ...conflict, canOverwrite: false }); return; }
        queue.current = [{ ...a, id: crypto.randomUUID(), value: pending.at(-1)?.value ?? conflict.draft, base: draft?.base ?? current, draftBase: current }, ...remaining];
      } else queue.current = remaining;
    } else if (a.kind === "annotation" && a.resolution !== undefined) {
      const current = fresh.state.comments.find((comment: any) => comment.id === a.commentId);
      if (keepDraft && (!current || current.archivedIn || current.resolvedAt || current.deletedAt)) {
        setConflict({ ...conflict, current: current?.resolution || "", canOverwrite: false });
        setError("此批注已处理、归档或删除，请保留草稿并采用服务器状态后再核对。");
        return;
      }
      const drafts = queue.current.filter((item) => item.kind === "annotation" && item.commentId === a.commentId && item.resolution !== undefined);
      const remaining = queue.current.filter((item) => !drafts.includes(item));
      queue.current = keepDraft ? [{
        ...a, id: crypto.randomUUID(), resolution: drafts.at(-1)?.resolution ?? conflict.draft,
        baseResolution: current.resolution || "", baseResolvedAt: current.resolvedAt || "",
      }, ...remaining] : remaining;
    } else if (a.kind === "annotation") {
      // A queued body edit or reopen must not resurrect a deleted annotation.
      if (keepDraft) return;
      queue.current = queue.current.filter(item => item.kind !== "annotation" || item.commentId !== a.commentId);
    } else if (keepDraft) {
      queue.current[0].base = fresh.state.blocks[a.blockId][a.lang];
    } else
      queue.current = queue.current.filter(
        (x) =>
          !(x.kind === "edit" && x.blockId === a.blockId && x.lang === a.lang),
      );
    blocked.current = false;
    setConflict(null);
    setError("");
    write();
    accept(fresh);
    flush();
  };
  const refresh = async (signal?: AbortSignal) => {
    const requestedFrom = server.current;
    const r = await fetch(api("/api/state?init=1"), { signal });
    if (!r.ok) throw new Error("文稿刷新失败");
    const d = await r.json();
    accept(d, server.current === requestedFrom);
  };
  return {
    data,
    seed,
    status,
    error,
    conflict,
    enqueue,
    flush,
    immediate,
    settle,
    currentRevision: () => server.current?.revision,
    resolveConflict,
    refresh,
  };
}
