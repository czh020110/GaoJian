"use client";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { CheckCheck, Code2, GitCompareArrows, MessageSquare } from "lucide-react";
import { diffLines } from "diff";
import { plainText, type RenderContext } from "../lib/latex";
import { annotationTargets } from "../lib/annotation-dom";
import { annotationHandler } from "../lib/annotation-identity";
import { mountPaperFigures } from "../lib/paper-figures";
import { renderHistoricalBlock } from "../lib/review-render";
import { commentOrigin, commentSourceLabel } from "../lib/comments";
import { reviewComments, reviewRows, reviewSources, reviewSummary } from "../lib/review-state";
import { manuscriptOutline, navigationStatuses } from "../lib/section-navigation";
import { comparisonChapters, isCurrentReadingRow } from "../lib/version-comparison";
import { blockDisplayNumbers, formatBlockNumber } from "../lib/block-numbering";
import type { Manuscript } from "../lib/manuscript";
import type { AnnotationModelTarget, Comment, DocState, Lang } from "../lib/types";
import { ResolutionResult } from "./comment-resolution";
import { AnnotationReplies } from "./annotation-replies";
import CopyButton from "./copy-button";
import { CommentIdentity, type Participant } from "./identity";
import SectionNavigation from "./section-navigation";

type Row = ReturnType<typeof reviewRows>[number];
const INITIAL_RENDER_ROWS = 16;
const IDLE_HYDRATE_BATCH = 24;

function rowPlaceholder(row: Row, lang: Lang) {
  const source = row.removed ? row.baseline[lang] : row.content[lang] || row.baseline[lang];
  if (!source) return "";
  const text = plainText(source);
  if (text) return text;
  return { math: "公式", figure: "图示", table: "表格" }[row.block.type] || "";
}

function HistoryCell({ row, lang, ctx, comments, diff, active, onNote }: {
  row: Row; lang: Lang; ctx: RenderContext; comments: Comment[]; diff: boolean; active: boolean; onNote: (comment: Comment) => void;
}) {
  const element = useRef<HTMLDivElement>(null);
  const commentsKey = useMemo(() => JSON.stringify(comments), [comments]);
  useEffect(() => {
    const root = element.current;
    if (!active || !root) return;
    renderHistoricalBlock(root, row, lang, ctx, comments, diff);
    return mountPaperFigures(root);
  }, [active, row.content[lang], row.baseline[lang], row.content.updatedAt, JSON.stringify(row.content.changeTracking?.[lang]), JSON.stringify(row.baseline.changeTracking?.[lang]), row.block.type, row.block.number, ctx, diff, commentsKey]);
  return <div ref={element} className={"rich-content history-cell " + lang + " type-" + row.block.type + (active ? "" : " pending")}
    lang={lang === "en" ? "en" : "zh-CN"} contentEditable={false} suppressContentEditableWarning
    data-history-block={row.block.id} data-history-language={lang}
    onClick={event => {
      const pin = (event.target as HTMLElement).closest<HTMLElement>(".annotation-pin");
      const comment = pin && comments.find(item => item.id === pin.dataset.comment);
      if (comment) onNote(comment);
    }}>{active ? null : rowPlaceholder(row, lang)}</div>;
}
export function SourceComparison({ title, before, after, diff, initiallyOpen = false }: { title: string; before: string; after: string; diff: boolean; initiallyOpen?: boolean }) {
  const [open, setOpen] = useState(initiallyOpen);
  const parts = useMemo(() => open && diff ? diffLines(before, after) : null, [open, diff, before, after]);
  return <details className="history-source" open={open} onToggle={event => setOpen(event.currentTarget.open)}>
    <summary><Code2 size={13} strokeWidth={1.75}/>{title}{before !== after && <span>已修改</span>}</summary>
    <div className="history-source-heading"><strong>{title}</strong><CopyButton text={after}/></div>
    {open && <pre>{diff && parts ? parts.map((part, index) => part.added ? <ins key={index}>{part.value}</ins> : part.removed ? <del key={index}>{part.value}</del> : <span key={index}>{part.value}</span>) : after}</pre>}
  </details>;
}
export default function VersionReview({ state, paper, ctx, showComments = true, participants = [], workspaceId = "main", userId, owner, canComment = true, onModelChange }: { state: DocState; paper: Manuscript; ctx: RenderContext; showComments?: boolean; participants?: Participant[]; workspaceId?: string; userId?: string; owner?: boolean; canComment?: boolean; onModelChange?: (comment:Comment,provider:string,target?:AnnotationModelTarget)=>void }) {
  const available = state.reviewBase?.mode !== "unavailable";
  const [diff, setDiff] = useState(available), [notesOpen, setNotesOpen] = useState(true), [focused, setFocused] = useState<Comment | null>(null);
  const [expandedResolutions, setExpandedResolutions] = useState<Set<string>>(() => new Set());
  const root = useRef<HTMLDivElement>(null), text = useRef<HTMLDivElement>(null), noteList = useRef<HTMLElement>(null);
  const rows = useMemo(() => reviewRows(paper, state), [paper, state]);
  const visibleRows = useMemo(() => diff ? rows : rows.filter(isCurrentReadingRow), [rows, diff]);
  const visibleIds = useMemo(() => new Set(visibleRows.map(row => row.block.id)), [visibleRows]);
  const displayNumbers = useMemo(() => blockDisplayNumbers(paper, state), [paper, state]);
  const comments = useMemo(() => showComments ? reviewComments(state) : [], [state, showComments]);
  const commentsByCell = useMemo(() => {
    const grouped = new Map<string, Comment[]>();
    for (const comment of comments) {
      const key = comment.blockId + ":" + comment.lang;
      const list = grouped.get(key);
      if (list) list.push(comment); else grouped.set(key, [comment]);
    }
    return grouped;
  }, [comments]);
  const summary = useMemo(() => reviewSummary(paper, state), [paper, state]);
  const sources = useMemo(() => reviewSources(paper, state), [paper, state]);
  const chapters = useMemo(() => comparisonChapters(paper, state, visibleRows), [paper, state, visibleRows]);
  const blockStatuses = useMemo(
    () => navigationStatuses(paper, available ? state : { ...state, baseline: state.blocks }, available ? rows : []).blocks,
    [paper, state, rows, available],
  );
  const outline = useMemo(
    () => manuscriptOutline(paper, rows, chapters, visibleIds, undefined, "history-row-"),
    [paper, rows, chapters, visibleIds],
  );
  const [hydrated, setHydrated] = useState<Set<string>>(() => new Set(rows.slice(0, INITIAL_RENDER_ROWS).map(row => row.block.id)));
  const [pendingJump, setPendingJump] = useState<{ targetId: string; blockId: string } | null>(null);
  const prioritize = useCallback((blockId?: string, includePrefix = false) => {
    if (!blockId) return;
    const index = visibleRows.findIndex(row => row.block.id === blockId);
    const from = index < 0 || includePrefix ? 0 : Math.max(0, index - 6);
    const to = index < 0 ? Math.min(visibleRows.length, INITIAL_RENDER_ROWS) : Math.min(visibleRows.length, index + 10);
    setHydrated(previous => {
      let changed = !previous.has(blockId);
      const next = new Set(previous);
      next.add(blockId);
      for (let i = from; i < to; i++) {
        const id = visibleRows[i].block.id;
        if (!next.has(id)) { next.add(id); changed = true; }
      }
      return changed ? next : previous;
    });
  }, [visibleRows]);
  useEffect(() => {
    const container = text.current;
    if (!container || typeof IntersectionObserver === "undefined") {
      setHydrated(new Set(rows.map(row => row.block.id)));
      return;
    }
    const observer = new IntersectionObserver(entries => {
      const entering: string[] = [];
      for (const entry of entries) {
        if (entry.isIntersecting) {
          const id = (entry.target as HTMLElement).dataset.rowId;
          if (id) entering.push(id);
          observer.unobserve(entry.target);
        }
      }
      if (!entering.length) return;
      setHydrated(previous => {
        if (entering.every(id => previous.has(id))) return previous;
        const next = new Set(previous);
        for (const id of entering) next.add(id);
        return next;
      });
    }, { root: container, rootMargin: "900px 0px" });
    container.querySelectorAll<HTMLElement>("[data-row-id]").forEach(node => observer.observe(node));
    return () => observer.disconnect();
  }, [visibleRows, rows]);
  useEffect(() => {
    const pendingIds = visibleRows.map(row => row.block.id).filter(id => !hydrated.has(id));
    if (!pendingIds.length) return;
    const fill = () => {
      setHydrated(previous => {
        const next = new Set(previous);
        for (const id of pendingIds.slice(0, IDLE_HYDRATE_BATCH)) next.add(id);
        return next.size === previous.size ? previous : next;
      });
    };
    if (typeof window !== "undefined" && "requestIdleCallback" in window) {
      const handle = (window as unknown as { requestIdleCallback: (cb: () => void, opts?: { timeout: number }) => number; cancelIdleCallback: (id: number) => void }).requestIdleCallback(fill, { timeout: 120 });
      return () => (window as unknown as { cancelIdleCallback: (id: number) => void }).cancelIdleCallback(handle);
    }
    const timer = setTimeout(fill, 24);
    return () => clearTimeout(timer);
  }, [hydrated, visibleRows]);
  useEffect(() => {
    if (!pendingJump || !hydrated.has(pendingJump.blockId)) return;
    const container = text.current;
    if (!container) return;
    const frame = requestAnimationFrame(() => {
      const element = container.querySelector<HTMLElement>("#" + CSS.escape(pendingJump.targetId));
      if (element) {
        const sticky = container.querySelector(".history-column-headings")?.getBoundingClientRect().height || 0;
        const targetTop = element.getBoundingClientRect().top - container.getBoundingClientRect().top + container.scrollTop - sticky - 20;
        const reduced = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
        const far = Math.abs(targetTop - container.scrollTop) > 2500;
        container.scrollTo({ top: targetTop, behavior: reduced || far ? "instant" : "smooth" });
      }
      setPendingJump(null);
    });
    return () => cancelAnimationFrame(frame);
  }, [pendingJump, hydrated]);
  useEffect(() => {
    if (!focused || !root.current || !showComments || !hydrated.has(focused.blockId)) return;
    const block = Array.from(root.current.querySelectorAll<HTMLElement>("[data-history-block]"))
      .find(element => element.dataset.historyBlock === focused.blockId && element.dataset.historyLanguage === focused.lang);
    const marks = annotationTargets(block || null, focused);
    const card = Array.from(root.current.querySelectorAll<HTMLElement>("[data-history-note]"))
      .find(element => element.dataset.historyNote === focused.id);
    const target = marks[0];
    if (card) marks.push(card);
    const containers = [text.current, noteList.current].filter(Boolean) as HTMLElement[];
    let delay: ReturnType<typeof setTimeout>, end: ReturnType<typeof setTimeout>;
    const flash = () => {
      for (const container of containers) container.removeEventListener("scroll", schedule);
      for (const mark of marks) mark.classList.add("annotation-locate-flash");
      end = setTimeout(() => { for (const mark of marks) mark.classList.remove("annotation-locate-flash"); setFocused(null); }, 500);
    };
    const schedule = () => { clearTimeout(delay); delay = setTimeout(flash, 100); };
    for (const container of containers) container.addEventListener("scroll", schedule, { passive: true });
    target?.scrollIntoView({ behavior: "smooth", block: "center" });
    card?.scrollIntoView({ behavior: "smooth", block: "nearest" });
    schedule();
    return () => {
      clearTimeout(delay); clearTimeout(end);
      for (const container of containers) container.removeEventListener("scroll", schedule);
      for (const mark of marks) mark.classList.remove("annotation-locate-flash");
    };
  }, [focused, hydrated, diff, notesOpen, showComments]);
  function expandResolution(id: string, expanded: boolean) {
    setExpandedResolutions(previous => {
      const next = new Set(previous);
      if (expanded) next.add(id); else next.delete(id);
      return next;
    });
  }
  function locate(comment: Comment, fromDocument = false) {
    if (fromDocument) expandResolution(comment.id, true);
    if (available && !visibleIds.has(comment.blockId) && rows.some(row => row.block.id === comment.blockId)) setDiff(true);
    prioritize(comment.blockId, true);
    setNotesOpen(true); setFocused(comment);
  }
  return <div className="history-review" ref={root}>
    <div className="history-review-toolbar">
      <div className="history-review-base">
        <span>{state.reviewBase?.checkpoint?.label || "保存前的对比基准"}</span>
        <small>{summary.changed_blocks.length} 个区块有修改</small>
      </div>
      <button className={"btn quiet" + (diff ? " active" : "")} aria-pressed={diff} disabled={!available} onClick={() => setDiff(!diff)}><GitCompareArrows size={14} strokeWidth={1.75}/>Diff</button>
      {showComments && <button className={"btn quiet" + (notesOpen ? " active" : "")} aria-pressed={notesOpen} onClick={() => setNotesOpen(!notesOpen)}><MessageSquare size={14} strokeWidth={1.75}/>{comments.length}</button>}
    </div>
    {!available && <p className="history-base-unavailable">此旧版本缺少可确认的对比基准，正文与批注仍完整保留。</p>}
    <div className={"history-review-grid" + (showComments && notesOpen ? " with-notes" : "")}>
      <div className={"history-document-stage" + (outline.length > 1 ? " has-section-navigation" : "")}>
        <SectionNavigation entries={outline} scroller={text} blockStatuses={blockStatuses} showComments={showComments}
          onNavigate={entry => {
            const blockId = entry.blockId || entry.targetId.replace(/^history-row-/, "");
            prioritize(blockId, true);
            setPendingJump({ targetId: entry.targetId, blockId });
            return true;
          }}/>
        <div className="history-document" ref={text}>
          <div className="history-column-headings"><span>English</span><span>中文</span></div>
          {visibleRows.map(row => {
            const active = hydrated.has(row.block.id);
            return <section className={"history-row" + (row.removed ? " removed" : "")} id={"history-row-" + row.block.id} data-row-id={row.block.id} key={row.block.id}>
              <small className="history-row-id" title={row.block.id}>{isCurrentReadingRow(row) ? formatBlockNumber(displayNumbers.get(row.block.id)) || row.block.type : "−"}</small>
              {(["en", "zh"] as Lang[]).map(lang => <HistoryCell key={lang} row={row} lang={lang} ctx={ctx} diff={diff} active={active}
                comments={commentsByCell.get(row.block.id + ":" + lang) || []} onNote={comment => locate(comment, true)}/>)}
            </section>;
          })}
        </div>
      </div>
      {showComments && notesOpen && <aside className="history-notes" ref={noteList}>
        <header><span><MessageSquare size={13} strokeWidth={1.75}/>{summary.open_annotations} 待处理</span><span><CheckCheck size={13} strokeWidth={1.75}/>{summary.completed_annotations} 已处理</span></header>
        {comments.length ? comments.map(comment => <article key={comment.id} tabIndex={0} role="button" data-history-note={comment.id}
          className={"history-note origin-" + commentOrigin(comment) + (comment.resolvedAt ? " completed" : "")}
          onClick={event => { if (!(event.target as HTMLElement).closest("button,textarea,input,select,a,form,label")) locate(comment); }}
          onKeyDown={event => { if (event.target === event.currentTarget && (event.key === "Enter" || event.key === " ")) { event.preventDefault(); locate(comment); } }}>
          <div className="history-note-meta"><span className="history-note-identity"><CommentIdentity comment={comment} participants={participants} workspaceId={workspaceId} mayChange={commentOrigin(comment)==="ai" && canComment && Boolean(owner || (comment.authorUserId||"1")===userId)} onChange={provider=>onModelChange?.(comment,provider)}/></span><span>{comment.resolvedAt ? "已处理" : "待处理"}</span></div>
          {comment.quote && <blockquote>{comment.quote}</blockquote>}
          <p>{comment.body}</p>
          <AnnotationReplies replies={comment.replies} participants={participants} workspaceId={workspaceId} />
          <ResolutionResult comment={comment} resultExpanded={expandedResolutions.has(comment.id)} onResultExpandedChange={expanded => expandResolution(comment.id, expanded)} participants={participants} workspaceId={workspaceId}
            mayChangeHandlerModel={annotationHandler(comment)?.origin === "ai" && canComment && Boolean(owner || annotationHandler(comment)?.userId === userId)}
            onHandlerModelChange={provider => onModelChange?.(comment,provider,"completion")}/>
        </article>) : <p className="history-notes-empty">此版本没有本轮批注。</p>}
      </aside>}
    </div>
    <SourceComparison title={paper.filename || "English source"} before={sources.baseline} after={sources.current} diff={diff}/>
    {(sources.bib || sources.baselineBib) && <SourceComparison title="Bibliography" before={sources.baselineBib} after={sources.bib} diff={diff}/>}
    {Object.entries(state.sourceDrafts || {}).map(([key, draft]) => <SourceComparison key={key} title={"未应用草稿 · " + key} before={draft.base} after={draft.value} diff={diff}/>)}
  </div>;
}
