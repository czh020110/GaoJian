"use client";
import { useEffect, useMemo, useState } from "react";
import { annotationReadKey, countsAsUnread, unreadAnnotations, type AnnotationReadSnapshot } from "../lib/annotation-reads";
import type { AnnotationReply, Comment } from "../lib/types";
import { workspacePath } from "../lib/workspaces";

type ReadState = { endpoint: string; since?: string; read: Set<string>; pending: Set<string> };
const fresh = (endpoint: string): ReadState => ({ endpoint, read: new Set(), pending: new Set() });
const emptyUnread = { count: 0, threads: new Map<string, { original: boolean; replies: Set<string> }>() };

export function useAnnotationReads(workspaceId: string, userId: string, manuscriptId: string | undefined, comments: Comment[] | undefined, onError: (message: string) => void) {
  const endpoint = manuscriptId === undefined ? "" : workspacePath("/api/annotation-reads?manuscript=" + encodeURIComponent(manuscriptId), workspaceId);
  const [state, setState] = useState<ReadState | null>(null);
  const current = state?.endpoint === endpoint ? state : null;

  useEffect(() => {
    if (!endpoint) return;
    let request: AbortController | undefined;
    async function refresh() {
      if (request) return;
      const controller = request = new AbortController();
      const timeout = setTimeout(() => controller.abort(), 15000);
      try {
        const response = await fetch(endpoint, { signal: controller.signal });
        if (!response.ok) return;
        const snapshot = await response.json() as AnnotationReadSnapshot;
        if (!controller.signal.aborted) setState(previous => {
          const next = previous?.endpoint === endpoint ? previous : fresh(endpoint);
          return { ...next, since: snapshot.since, read: new Set([...next.read, ...snapshot.read]) };
        });
      } catch {
        // Keep the current state on transient failures; retry on focus or reconnect.
      } finally {
        clearTimeout(timeout);
        request = undefined;
      }
    }
    void refresh();
    window.addEventListener("focus", refresh);
    window.addEventListener("online", refresh);
    return () => {
      request?.abort();
      window.removeEventListener("focus", refresh);
      window.removeEventListener("online", refresh);
    };
  }, [endpoint]);

  const unread = useMemo(() => current?.since && comments
    ? unreadAnnotations(comments, current.since, userId, new Set([...current.read, ...current.pending]))
    : emptyUnread, [comments, current, userId]);

  async function markRead(comment: Comment, reply?: AnnotationReply) {
    if (!endpoint || !countsAsUnread(comment, reply, current?.since ?? "", userId)) return;
    const key = annotationReadKey(comment.id, reply?.id);
    if (current?.read.has(key) || current?.pending.has(key)) return;
    setState(previous => {
      const next = previous?.endpoint === endpoint ? previous : fresh(endpoint);
      return { ...next, pending: new Set(next.pending).add(key) };
    });
    let saved = false;
    try {
      const response = await fetch(endpoint, {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ commentId: comment.id, replyId: reply?.id }),
        keepalive: true, signal: AbortSignal.timeout(15000),
      });
      saved = response.ok;
    } catch { /* Restore the unread marker if the write failed. */ }
    if (!saved) onError("未能保存已读状态，请重试。");
    setState(previous => {
      if (previous?.endpoint !== endpoint) return previous;
      const pending = new Set(previous.pending);
      pending.delete(key);
      return { ...previous, pending, read: saved ? new Set(previous.read).add(key) : previous.read };
    });
  }

  return { ...unread, markRead };
}
