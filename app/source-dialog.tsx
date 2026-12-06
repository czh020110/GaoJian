"use client";
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { ArrowRight, Check, CloudCheck, Code2, Download, Eye, FilePenLine, LoaderCircle, TextWrap } from "lucide-react";
import CopyButton from "./copy-button";
import Modal from "./modal";
import type { useDocument } from "./use-document";
import { liveSource, sourceKey } from "../lib/source-edit";
import type { Lang, SourceScope } from "../lib/types";

function countSourceLines(text: string) {
  const lineBreak = /\r\n?|\n/g;
  let count = 1;
  while (lineBreak.test(text)) count++;
  return count;
}

export default function SourceDialog({ doc, source, mode, scope, caption, value, wrapLines, onWrapLinesChange, onMode, onClose, onBlockChange, onDownload, readOnly = false }: {
  doc: ReturnType<typeof useDocument>;
  source: { id: string; lang: Lang; chapter?: string };
  mode: "full" | "chapter" | "block";
  scope: SourceScope;
  caption: string;
  value: string;
  wrapLines: boolean;
  onWrapLinesChange: (enabled: boolean) => void;
  onMode: (mode: "full" | "chapter" | "block") => void;
  onClose: () => void;
  onBlockChange: (value: string) => void;
  onDownload: (name: string, value: string) => void;
  readOnly?: boolean;
}) {
  const [editing,setEditing] = useState(false), [busy,setBusy] = useState(false), [error,setError] = useState("");
  const input = useRef<HTMLTextAreaElement>(null);
  const gutter = useRef<HTMLDivElement>(null);
  const gutterLines = useRef<HTMLPreElement>(null);
  const lineToRestore = useRef<number | null>(null);
  const key = sourceKey(scope,source.chapter);
  const state = doc.data!.state;
  const draft = mode === "block" ? undefined : state.sourceDrafts?.[key];
  const shown = editing && draft ? draft.value : value;
  const dirty = !!draft && draft.value !== draft.base;
  const removed = Object.values(state.removedBlocks || {});
  const firstLine = useMemo(() => {
    if (mode === "full" || scope === "bib" || (mode === "block" && source.lang === "zh")) return 1;
    const live = liveSource(doc.seed, { blocks: state.blocks });
    const range = mode === "chapter"
      ? live.chapters.find(chapter => chapter.id === source.chapter)
      : live.blocks.find(block => block.id === source.id);
    return range ? countSourceLines(live.text.slice(0, range.start)) : 1;
  }, [doc.seed, mode, scope, source.chapter, source.id, source.lang, state.blocks]);
  const wrappedLines = useMemo(() => wrapLines ? shown.split(/\r\n?|\n/) : null, [shown, wrapLines]);
  const lineCount = useMemo(() => wrappedLines?.length ?? countSourceLines(shown), [shown, wrappedLines]);
  const lineNumbers = useMemo(() => Array.from({ length: lineCount }, (_, index) => firstLine + index).join("\n"), [firstLine, lineCount]);
  const gutterDigits = Math.max(3, String(firstLine + lineCount - 1).length);
  useEffect(() => { setEditing(false); setError(""); }, [key,mode,source.id,source.lang]);
  useEffect(() => { if (editing) input.current?.focus(); }, [editing]);
  useLayoutEffect(() => {
    const editor = input.current;
    const viewport = gutter.current;
    const numbers = gutterLines.current;
    if (!editor || !viewport || !numbers) return;
    const observer = new ResizeObserver(([entry]) => {
      viewport.style.height = `${editor.clientHeight}px`;
      // Match the textarea's exact text width, including changes from scrollbars.
      viewport.style.setProperty("--source-wrap-width", `${entry.contentRect.width}px`);
      const index = lineToRestore.current;
      if (index !== null) {
        const { lineHeight, paddingTop } = getComputedStyle(numbers);
        const row = numbers.children[index] as HTMLElement | undefined;
        editor.scrollTop = index === 0 ? 0 : row?.offsetTop ?? parseFloat(paddingTop) + index * parseFloat(lineHeight);
        lineToRestore.current = null;
      }
      viewport.style.setProperty("--source-scroll-top", `${-editor.scrollTop}px`);
    });
    observer.observe(editor);
    return () => observer.disconnect();
  }, [wrapLines]);
  function toggleWrapping() {
    const editor = input.current;
    const numbers = gutterLines.current;
    if (editor && numbers) {
      const top = editor.scrollTop;
      const { lineHeight, paddingTop } = getComputedStyle(numbers);
      const index = wrapLines
        ? Array.from(numbers.children).findLastIndex(row => (row as HTMLElement).offsetTop <= top)
        : Math.floor((top - parseFloat(paddingTop)) / parseFloat(lineHeight));
      lineToRestore.current = Math.max(0, index);
    }
    onWrapLinesChange(!wrapLines);
  }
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
  const title = scope === "bib" ? "BibTeX 源码" : "LaTeX 源码";
  return (
    <Modal className="source-dialog" title={<>
      <Code2 size={16} strokeWidth={1.75} aria-hidden="true"/>
      <span>{title}</span>
      <span className="source-dialog-caption">{caption}</span>
    </>} onClose={() => onClose()} closeDisabled={busy} headerActions={<>
      {!readOnly && <button className="btn source-edit-toggle" aria-pressed={editing} disabled={busy || !!doc.conflict} onClick={() => setEditing(x => !x)}>
        {editing ? <Eye size={14} strokeWidth={1.75}/> : <FilePenLine size={14} strokeWidth={1.75}/>}{editing ? "预览" : "编辑"}
      </button>}
      <button type="button" className="btn source-wrap-toggle" aria-label="自动换行" aria-pressed={wrapLines} title="自动换行"
        onMouseDown={event => { if (document.activeElement === input.current) event.preventDefault(); }} onClick={toggleWrapping}>
        <TextWrap size={14} strokeWidth={1.75}/><span>自动换行</span>
      </button>
      <CopyButton text={shown}/>
    </>}>
      <nav aria-label="源码范围">
        <button className={mode === "full" ? "active" : ""} disabled={busy} onClick={() => onMode("full")}>完整主稿</button>
        {state.blocks[source.id] && <button className={mode === "block" ? "active" : ""} disabled={busy} onClick={() => onMode("block")}>当前区块 · {source.id} / {source.lang.toUpperCase()}</button>}
        <button onClick={() => onDownload(scope === "bib" ? "references.bib" : mode === "chapter" ? (source.chapter || "chapter")+".tex" : doc.seed.filename,shown)}><Download size={14} strokeWidth={1.75}/>下载源码</button>
      </nav>
      <p>{mode === "block" ? source.lang === "en" ? "修改直接同步到英文主稿。" : "中文对照独立保存。" : editing ? "编辑草稿自动保存，应用修改后更新正文。" : dirty ? "有未应用的草稿，点击编辑继续。" : "当前工作稿源码，点击编辑修改。"}</p>
      {error && <div className="source-edit-error" role="alert">{error}</div>}
      <div className="source-editor">
        <div ref={gutter} className="source-line-gutter" aria-hidden="true" style={{ width: `calc(${gutterDigits}ch + 18px)` }}>
          <pre ref={gutterLines}>{wrappedLines ? wrappedLines.map((line, index) => (
            <span className="source-line-row" key={index}><span>{firstLine + index}</span><span className="source-line-text">{line}</span></span>
          )) : lineNumbers}</pre>
        </div>
        <textarea ref={input} aria-label={title} wrap={wrapLines ? "soft" : "off"} spellCheck={false} readOnly={!editing || busy || !!doc.conflict} value={shown} onChange={e => update(e.target.value)}
          onScroll={e => gutter.current?.style.setProperty("--source-scroll-top", `${-e.currentTarget.scrollTop}px`)}
          onKeyDown={e => { if (editing && mode !== "block" && (e.metaKey || e.ctrlKey) && e.key === "Enter" && !e.nativeEvent.isComposing) { e.preventDefault(); void finish(); } }}/>
      </div>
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
            : <button className="btn" disabled={busy} onClick={() => onClose()}>返回正文 <ArrowRight size={13} strokeWidth={1.75}/></button>}
        </div>
      </footer>
    </Modal>
  );
}
