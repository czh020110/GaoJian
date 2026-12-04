"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { isReadingBlock, type Manuscript } from "../lib/manuscript";
import { liveSource } from "../lib/source-edit";
import { diffSourcePreview, type SourceMergePreview } from "../lib/source-merge";
import type { Action, DocState, Envelope, SourceConflict, SourceRange } from "../lib/types";
import { workspacePath } from "../lib/workspaces";
import Modal from "./modal";
import type { useDocument } from "./use-document";

type Document = ReturnType<typeof useDocument>;
type ConflictLocation = SourceConflict & { line: number; current: string; blockId?: string };
type ConflictRange = SourceRange & { id: string };

export function locateSourceConflicts(paper: Manuscript, state: DocState) {
  if (!state.sourceConflicts?.length) return null;
  const { text, blocks } = liveSource(paper, state);
  const reading = blocks.filter(block => !["title", "author"].includes(block.type) &&
    isReadingBlock(block, state.blocks[block.id], state.baseline[block.id]));
  const byBlock = new Map<string, ConflictRange[]>();
  let line = 1, position = 0, firstBlock = 0;
  const conflicts: ConflictLocation[] = state.sourceConflicts.map(conflict => {
    const empty = conflict.start === conflict.end;
    while (position < conflict.start) if (text[position++] === "\n") line++;
    while (reading[firstBlock]?.end < conflict.start) firstBlock++;
    let blockId: string | undefined;
    for (let index = firstBlock; index < reading.length; index++) {
      const block = reading[index];
      if (empty ? block.start > conflict.end : block.start >= conflict.end) break;
      const start = Math.max(block.start, conflict.start), end = Math.min(block.end, conflict.end);
      if (empty ? start !== end : start >= end) continue;
      blockId ||= block.id;
      const range = { id: conflict.id, start: start - block.start, end: end - block.start };
      const ranges = byBlock.get(block.id);
      if (ranges) ranges.push(range);
      else byBlock.set(block.id, [range]);
    }
    return { ...conflict, line, current: text.slice(conflict.start, conflict.end), blockId };
  });
  return { conflicts, byBlock };
}

const whitespaceMarks: Record<string, string> = {
  "\r\n": "↵\n", "\r": "↵\n", "\n": "↵\n", "\t": "⇥",
};

function SourceDiffPreview({ before, after }: { before: string; after: string }) {
  const parts = useMemo(() => diffSourcePreview(before, after), [before, after]);
  return <pre className="source-merge-diff">{parts.map((part, index) => {
    if (!part.added && !part.removed) return part.value;
    const Tag = part.added ? "ins" : "del";
    const text = part.value.trim() ? part.value : part.value.replace(/\r\n|\s/gu, char => whitespaceMarks[char] ?? "·");
    return <Tag key={index} aria-label={part.added ? "新增" : "移除"}>{text}</Tag>;
  })}</pre>;
}

export function SourceMergeDialog({ doc, workspaceId, baselineLabel, onClose, onApplied }: {
  doc: Document;
  workspaceId: string;
  baselineLabel: string;
  onClose: () => void;
  onApplied: (result: Envelope) => void;
}) {
  const [value, setValue] = useState("");
  const [preview, setPreview] = useState<SourceMergePreview | null>(null);
  const [visibleChanges, setVisibleChanges] = useState(12);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const actionId = useRef("");
  const input = useRef<HTMLTextAreaElement>(null);
  const summary = useRef<HTMLParagraphElement>(null);
  useEffect(() => {
    if (preview) summary.current?.focus();
    else input.current?.focus();
  }, [preview]);

  async function submit() {
    setBusy(true);
    setError("");
    try {
      if (preview) {
        const result = await doc.immediate({
          kind: "source_merge", value, manuscriptId: preview.manuscriptId,
          baselineId: preview.baselineId, expectedRevision: preview.revision,
        }, actionId.current);
        onApplied(result);
      } else {
        if (!(await doc.settle())) throw new Error("请先完成工作稿同步");
        const response = await fetch(workspacePath("/api/source", workspaceId), {
          method: "POST", headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ value }),
        });
        if (response.status === 401) { location.assign("/login"); return; }
        const result = await response.json();
        if (!response.ok) throw new Error(result.error || "合并预览失败");
        actionId.current = crypto.randomUUID();
        setPreview(result);
        setVisibleChanges(12);
      }
    } catch (cause) {
      const failure = cause as Error & { status?: number };
      if (preview && failure.status === 409) {
        setPreview(null);
        setError(failure.message.replace("请重新读取后操作", "请重新预览"));
      } else setError(failure instanceof TypeError ? "连接失败，请重试。" : failure.message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <Modal title="合并修改" wide className="source-merge-dialog" onClose={() => { if (!busy) onClose(); }}>
      <p>合并基准 <strong>{preview?.baselineLabel || baselineLabel}</strong></p>
      <form onSubmit={event => { event.preventDefault(); if (!busy && (preview ? preview.canApply : value.trim())) void submit(); }}>
        {preview ? <>
          <p ref={summary} tabIndex={-1} className="source-merge-summary">
            {preview.canApply
              ? <>{preview.changes.length} 处源码差异{preview.conflictCount > 0 && <> · <span className="merge-conflict-dot" aria-hidden="true" /> {preview.conflictCount} 处冲突</>}</>
              : preview.changes.length ? "这些改动已在当前工作稿中。" : "粘贴稿与合并基准一致。"}
          </p>
          {preview.conflictCount > 0 && <p>冲突处暂时保留当前内容，合并后可逐处处理。</p>}
          {preview.changes.length > 0 && <div className="source-merge-changes" aria-label="粘贴稿相对合并基准的差异">
            {preview.changes.slice(0, visibleChanges).map(change => <section key={change.line}>
              <h3>基准第 {change.line} 行</h3>
              <SourceDiffPreview before={change.before} after={change.after} />
            </section>)}
            {visibleChanges < preview.changes.length && <button type="button" className="btn quiet"
              onClick={() => setVisibleChanges(count => count + 12)}>查看更多差异</button>}
          </div>}
        </> : <label className="source-merge-field">
          <span>粘贴完整 LaTeX</span>
          <textarea ref={input} data-dialog-autofocus spellCheck={false} rows={12} readOnly={busy}
            value={value} onChange={event => { setValue(event.target.value); setError(""); }} />
        </label>}
        {error && <p role="alert" className="edit-error">{error}</p>}
        <div className="modal-actions">
          {preview && <button type="button" className="btn quiet" disabled={busy} onClick={() => { setPreview(null); setError(""); }}>返回编辑</button>}
          <button type="submit" className="btn primary" disabled={busy || (preview ? !preview.canApply : !value.trim())}>
            {preview ? busy ? "正在合并…" : "合并到工作稿" : busy ? "正在预览…" : "预览合并"}
          </button>
        </div>
      </form>
    </Modal>
  );
}

export function SourceConflictDialog({ conflict, index, count, doc, canEdit, onClose, onNavigate, onLocate, onResolved }: {
  conflict: ConflictLocation;
  index: number;
  count: number;
  doc: Document;
  canEdit: boolean;
  onClose: () => void;
  onNavigate: (index: number) => void;
  onLocate: (blockId: string) => void;
  onResolved: (result: Envelope) => void;
}) {
  const [busy, setBusy] = useState(false);
  const [manual, setManual] = useState<{ base: string; value: string } | null>(null);
  const [error, setError] = useState("");
  const input = useRef<HTMLTextAreaElement>(null);
  const currentChanged = manual !== null && manual.base !== conflict.current;
  useEffect(() => { setManual(null); setError(""); }, [conflict.id]);
  useEffect(() => { if (manual) input.current?.focus(); }, [Boolean(manual)]);

  async function resolve(sourceResolution: NonNullable<Action["sourceResolution"]>) {
    if (!canEdit || busy || (sourceResolution === "manual" && (!manual || currentChanged))) return;
    setBusy(true);
    setError("");
    try {
      const result = await doc.immediate({
        kind: "source_merge_resolve", sourceConflictId: conflict.id, sourceResolution,
        manuscriptId: doc.data!.state.manuscriptId, expectedRevision: doc.data!.revision,
        base: conflict.current, value: sourceResolution === "manual" ? manual?.value : undefined,
      });
      onResolved(result);
    } catch (cause) {
      setError((cause as Error).message.replace("请重新读取后操作", "请重新核对这处冲突"));
      await doc.refresh().catch(() => {});
    } finally {
      setBusy(false);
    }
  }

  return (
    <Modal title="合并冲突" wide className="source-merge-dialog" onClose={() => { if (!busy) onClose(); }}>
      <div className="source-conflict-location">
        <p><span className="merge-conflict-dot" aria-hidden="true" /> 第 {index + 1} / {count} 处 · 工作稿第 {conflict.line} 行</p>
        <div>
          {conflict.blockId && <button type="button" className="btn quiet" disabled={busy}
            onClick={() => onLocate(conflict.blockId!)}>定位正文</button>}
          {count > 1 && <>
            <button type="button" className="btn quiet" disabled={busy || index === 0} onClick={() => onNavigate(index - 1)}>上一处</button>
            <button type="button" className="btn quiet" disabled={busy || index === count - 1} onClick={() => onNavigate(index + 1)}>下一处</button>
          </>}
        </div>
      </div>
      <div className="source-conflict-versions">
        <section>
          <h3>当前工作稿</h3>
          <pre>{conflict.current ? <mark className="merge-conflict-text">{conflict.current}</mark> : <span>此处已删除</span>}</pre>
        </section>
        <section>
          <h3>粘贴稿</h3>
          <pre>{conflict.incoming ? <mark className="merge-conflict-text">{conflict.incoming}</mark> : <span>删除此处</span>}</pre>
        </section>
      </div>
      <details className="source-conflict-base">
        <summary>合并基准原文</summary>
        <pre>{conflict.base || "此处原为空"}</pre>
      </details>
      {conflict.manual && <p>此处与后续编辑交叠。可以保留当前内容，或手动合并这段 LaTeX。</p>}
      {manual && <label className="source-merge-field">
        <span>合并后的 LaTeX 片段</span>
        <textarea ref={input} value={manual.value} rows={5} spellCheck={false} readOnly={busy}
          onChange={event => setManual({ ...manual, value: event.target.value })} />
      </label>}
      {currentChanged && <p role="alert" className="edit-error">当前片段已更新，请核对后重新开始手动合并。</p>}
      {error && <p role="alert" className="edit-error">{error}</p>}
      {canEdit && <div className="modal-actions">
        {manual ? <>
          <button type="button" className="btn quiet" disabled={busy} onClick={() => setManual(null)}>取消手动合并</button>
          <button type="button" className="btn primary" disabled={busy || currentChanged} onClick={() => void resolve("manual")}>应用此片段</button>
        </> : <>
          <button type="button" className="btn quiet" disabled={busy}
            onClick={() => setManual({ base: conflict.current, value: conflict.current })}>手动合并</button>
          <button type="button" className="btn" disabled={busy} onClick={() => void resolve("current")}>保留当前</button>
          {!conflict.manual && <button type="button" className="btn primary" disabled={busy}
            onClick={() => void resolve("incoming")}>采用粘贴稿</button>}
        </>}
      </div>}
    </Modal>
  );
}
