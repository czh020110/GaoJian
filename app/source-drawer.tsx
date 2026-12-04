"use client";
import { useEffect, useRef, useState } from "react";
import { ArrowRight, Check, CloudCheck, Code2, Download, Eye, FilePenLine, LoaderCircle, X } from "lucide-react";
import CopyButton from "./copy-button";
import type { useDocument } from "./use-document";
import { sourceKey } from "../lib/source-edit";
import type { Lang, SourceScope } from "../lib/types";

export default function SourceDrawer({ doc, source, mode, scope, caption, value, onMode, onClose, onBlockChange, onDownload, readOnly = false }: {
  doc: ReturnType<typeof useDocument>;
  source: { id: string; lang: Lang; chapter?: string };
  mode: "full" | "chapter" | "block";
  scope: SourceScope;
  caption: string;
  value: string;
  onMode: (mode: "full" | "chapter" | "block") => void;
  onClose: () => void;
  onBlockChange: (value: string) => void;
  onDownload: (name: string, value: string) => void;
  readOnly?: boolean;
}) {
  const [editing,setEditing] = useState(false), [busy,setBusy] = useState(false), [error,setError] = useState("");
  const input = useRef<HTMLTextAreaElement>(null);
  const key = sourceKey(scope,source.chapter);
  const state = doc.data!.state;
  const draft = mode === "block" ? undefined : state.sourceDrafts?.[key];
  const shown = editing && draft ? draft.value : value;
  const dirty = !!draft && draft.value !== draft.base;
  const removed = Object.values(state.removedBlocks || {});
  useEffect(() => { setEditing(false); setError(""); }, [key,mode,source.id,source.lang]);
  useEffect(() => { if (editing) input.current?.focus(); }, [editing]);
  async function finish(discard = false) {
    if (!draft) { setEditing(false); return; }
    setBusy(true); setError("");
    try {
      const result = await doc.immediate({ kind: discard ? "source_discard" : "source_apply", sourceScope: scope, chapter: source.chapter, value: draft.value });
      setEditing(false);
      if (scope === "chapter" && result.seed && !result.seed.chapters?.some((c: {id:string}) => c.id === source.chapter)) onMode("full");
    } catch (e) {
      setError((e as Error).message);
      await doc.refresh().catch(() => {});
    } finally { setBusy(false); }
  }
  function update(next: string) {
    setError("");
    if (mode === "block") onBlockChange(next);
    else doc.enqueue({ kind: "source_draft", sourceScope: scope, chapter: source.chapter, base: draft?.base ?? value, draftBase: draft?.value ?? value, value: next });
  }
  return (
    <div className="drawer-backdrop" onMouseDown={e => { if (e.target === e.currentTarget && !busy) onClose(); }}>
      <section className="source-drawer" role="dialog" aria-label="源码预览与编辑">
        <header>
          <div><Code2 size={16} strokeWidth={1.75}/><strong>{scope === "bib" ? "BibTeX 源码" : "LaTeX 源码"}</strong><span>{caption}</span></div>
          <div className="source-header-actions">
            {!readOnly && <button className="btn source-edit-toggle" aria-pressed={editing} disabled={busy || !!doc.conflict} onClick={() => setEditing(x => !x)}>
              {editing ? <Eye size={14} strokeWidth={1.75}/> : <FilePenLine size={14} strokeWidth={1.75}/>}{editing ? "预览" : "编辑"}
            </button>}
            <CopyButton text={shown}/>
            <button className="icon-btn" aria-label="关闭源码预览" disabled={busy} onClick={onClose}><X size={17} strokeWidth={1.75}/></button>
          </div>
        </header>
        <nav>
          <button className={mode === "full" ? "active" : ""} disabled={busy} onClick={() => onMode("full")}>完整主稿</button>
          {state.blocks[source.id] && <button className={mode === "block" ? "active" : ""} disabled={busy} onClick={() => onMode("block")}>当前区块 · {source.id} / {source.lang.toUpperCase()}</button>}
          <button onClick={() => onDownload(scope === "bib" ? "references.bib" : mode === "chapter" ? (source.chapter || "chapter")+".tex" : doc.seed.filename,shown)}><Download size={14} strokeWidth={1.75}/>下载源码</button>
        </nav>
        <p>{mode === "block" ? source.lang === "en" ? "修改直接同步到英文主稿。" : "中文对照独立保存。" : editing ? "编辑草稿自动保存，应用修改后更新正文。" : dirty ? "有未应用的草稿，点击编辑继续。" : "当前工作稿源码，点击编辑修改。"}</p>
        {error && <div className="source-edit-error" role="alert">{error}</div>}
        <textarea ref={input} aria-label="LaTeX 源码" spellCheck={false} readOnly={!editing || busy || !!doc.conflict} value={shown} onChange={e => update(e.target.value)}
          onKeyDown={e => { if (editing && mode !== "block" && (e.metaKey || e.ctrlKey) && e.key === "Enter" && !e.nativeEvent.isComposing) { e.preventDefault(); void finish(); } }}/>
        {removed.length > 0 && <details className="source-removed"><summary>已移除区块 · {removed.length}（译文与批注保留）</summary>
          <div>{removed.map(item => <article key={item.block.id}><header><span>{item.block.id}</span><CopyButton text={item.content.en}/></header><pre>{item.content.en}</pre>{item.content.zh && <pre>{item.content.zh}</pre>}</article>)}</div>
        </details>}
        <footer>
          <span>{doc.status === "saving" || busy ? <LoaderCircle size={13} strokeWidth={1.75} className="spin"/> : <CloudCheck size={13} strokeWidth={1.75}/>}
            {busy ? "正在应用…" : doc.status === "saved" ? dirty ? "草稿已自动保存" : "已同步" : doc.status === "offline" ? "本地已暂存，等待连接" : "正在同步…"}
          </span>
          <div className="source-footer-actions">
            {!readOnly && draft && <button className="btn quiet" disabled={busy || !!doc.conflict} onClick={() => void finish(true)}>放弃草稿</button>}
            {editing && mode !== "block" && dirty
              ? <button className="btn primary" disabled={busy || !!doc.conflict} onClick={() => void finish()}><Check size={13} strokeWidth={1.85}/>应用修改</button>
              : <button className="btn" disabled={busy} onClick={onClose}>返回正文 <ArrowRight size={13} strokeWidth={1.75}/></button>}
          </div>
        </footer>
      </section>
    </div>
  );
}
