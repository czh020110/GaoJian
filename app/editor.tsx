"use client";
import { useEffect, useRef, useState } from "react";
import { MessageSquare, Code2, History } from "lucide-react";
import {
  renderBlock,
  renderDiff,
  serialize,
  inline,
  type RenderContext,
  type DiffTracking,
} from "../lib/latex";
import { annotationText } from "../lib/annotation-dom";
import { commentOrigin } from "../lib/comments";
import { renderEditorBlock } from "../lib/editor-render";
import { mountPaperFigures } from "../lib/paper-figures";
import { blockHistoryLabels } from "../lib/version-comparison";
import type { Block, Comment, Lang, SourceRange } from "../lib/types";
type Props = {
  block: Block;
  lang: Lang;
  value: string;
  base: string;
  annotationBase: string;
  tracking?: DiffTracking;
  showDiff: boolean;
  showComments: boolean;
  readOnly?: boolean;
  annotationSelectable?: boolean;
  ctx: RenderContext;
  comments: Comment[];
  conflicts?: readonly SourceRange[];
  onChange: (value: string) => void;
  onSource: () => void;
  onHistory?: () => void;
  onComment: (c: Comment) => void;
  onAtom: (raw: string) => void;
  onSelect: () => void;
  onImage: (src: string) => void;
  onReference: (key: string, deleted: boolean) => void;
};
export default function Editor(p: Props) {
  const ref = useRef<HTMLDivElement>(null),
    focused = useRef(false),
    session = useRef<{
      source: string;
      start?: number;
      end?: number;
      el: HTMLElement;
    } | null>(null),
    [editing, setEditing] = useState(false),
    [tick, setTick] = useState(0);
  const isSpecial = ["table", "figure", "math"].includes(p.block.type),
    changed = p.value !== p.base;
  const openComments = p.showComments ? p.comments.filter(comment => !comment.resolvedAt) : [];
  const completedComments = p.showComments ? p.comments.filter(comment => comment.resolvedAt) : [];
  const commentGroups = [
    { className: "origin-human", label: "待处理人工批注", comments: openComments.filter(comment => commentOrigin(comment) === "human") },
    { className: "origin-ai", label: "待处理 AI 批注", comments: openComments.filter(comment => commentOrigin(comment) === "ai") },
    { className: "completed", label: "已处理批注", comments: completedComments },
  ];
  useEffect(() => {
    if (focused.current || !ref.current) return;
    renderEditorBlock(ref.current, p);
    return mountPaperFigures(ref.current);
  }, [p.value, p.base, p.annotationBase, p.showDiff, p.showComments, p.readOnly, p.ctx, p.block.type, p.block.number, JSON.stringify(p.comments), JSON.stringify(p.tracking), JSON.stringify(p.conflicts), tick]);
  function focus(e: React.FocusEvent) {
    if (p.readOnly) return;
    const target = e.target as HTMLElement;
    if (target.closest("[data-ignore],.annotation-pin")) return;
    if (
      isSpecial &&
      session.current?.el !== target.closest("[data-edit-start]")
    )
      focused.current = false;
    if (!focused.current) {
      focused.current = true;
      setEditing(true);
      const root = ref.current!;
      if (!isSpecial) {
        const selection = window.getSelection();
        let offset = 0;
        try {
          if (selection?.rangeCount) {
            const r = selection.getRangeAt(0).cloneRange();
            r.selectNodeContents(root);
            r.setEnd(selection.anchorNode!, selection.anchorOffset);
            offset = annotationText(r.cloneContents()).length;
          }
        } catch {}
        root.innerHTML = renderBlock(
          p.value,
          p.block.type,
          p.ctx,
          p.block.number,
        );
        const walk = document.createTreeWalker(root, NodeFilter.SHOW_TEXT, {
          acceptNode(n) {
            return n.parentElement?.closest("[hidden],.katex-mathml")
              ? NodeFilter.FILTER_REJECT
              : NodeFilter.FILTER_ACCEPT;
          },
        });
        let n;
        while ((n = walk.nextNode())) {
          if (offset <= (n.textContent || "").length) {
            try {
              const r = document.createRange();
              r.setStart(n, offset);
              r.collapse(true);
              selection?.removeAllRanges();
              selection?.addRange(r);
            } catch {}
            break;
          }
          offset -= (n.textContent || "").length;
        }
      }
      const el = isSpecial
        ? (target.closest("[data-edit-start]") as HTMLElement)
        : root;
      if (el) {
        if (isSpecial)
          el.innerHTML = inline(
            p.value.slice(
              Number(el.dataset.editStart),
              Number(el.dataset.editEnd),
            ),
            p.ctx,
          );
        session.current = {
          source: p.value,
          el,
          start: isSpecial ? Number(el.dataset.editStart) : undefined,
          end: isSpecial ? Number(el.dataset.editEnd) : undefined,
        };
      }
    }
  }
  function input() {
    const s = session.current;
    if (!s) return;
    const content = serialize(s.el),
      value =
        s.start === undefined
          ? content
          : s.source.slice(0, s.start) + content + s.source.slice(s.end);
    if (s.start !== undefined) {
      const oldEnd = s.end!,
        delta = content.length - (oldEnd - s.start);
      ref.current
        ?.querySelectorAll<HTMLElement>("[data-edit-start]")
        .forEach((el) => {
          if (el === s.el) {
            el.dataset.editEnd = String(s.start! + content.length);
          } else if (Number(el.dataset.editStart) >= oldEnd) {
            el.dataset.editStart = String(Number(el.dataset.editStart) + delta);
            el.dataset.editEnd = String(Number(el.dataset.editEnd) + delta);
          }
        });
      s.end = s.start + content.length;
      s.source = value;
    }
    p.onChange(value);
  }
  function blur(e: React.FocusEvent) {
    if (ref.current?.contains(e.relatedTarget as Node)) return;
    focused.current = false;
    session.current = null;
    setEditing(false);
    setTick((t) => t + 1);
  }
  function click(e: React.MouseEvent) {
    const el = e.target as HTMLElement,
      ann = el.closest("[data-comment]") as HTMLElement;
    if (ann) {
      e.preventDefault();
      const c = p.comments.find((c) => c.id === ann.dataset.comment);
      if (c) p.onComment(c);
      return;
    }
    const cross = el.closest("[data-target]") as HTMLElement;
    if (cross) {
      e.preventDefault();
      window.dispatchEvent(
        new CustomEvent("goto-block", { detail: cross.dataset.target }),
      );
    }
    const cite = el.closest("[data-cite]") as HTMLElement;
    if (cite) {
      e.preventDefault();
      p.onReference(cite.dataset.cite!, Boolean(cite.closest("del")));
    }
    const img = el.closest("[data-image]") as HTMLElement;
    if (img) p.onImage(img.dataset.image!);
  }
  return (
    <div
      className={
        "language-cell " +
        p.lang +
        (changed ? " cell-changed" : "") +
        (editing ? " cell-editing" : "")
      }
      data-block={p.block.id}
      data-lang={p.lang}
    >
      <span className="mobile-language">{p.lang === "en" ? "英文原文" : "中文对照"}</span>
      <div className="cell-tools">
        {p.annotationSelectable !== false && <button title="查看此处 LaTeX" onClick={p.onSource}>
          <Code2 size={13} strokeWidth={1.75} />
        </button>}
        {commentGroups.filter(group => group.comments.length > 0).map(group => (
          <button
            key={group.className}
            className={"comment-count " + group.className}
            title={group.label + " " + group.comments.length + " 条"}
            aria-label={"查看此段" + group.label + "，共 " + group.comments.length + " 条"}
            onClick={() => p.onComment(group.comments[0])}
          >
            <MessageSquare size={12} strokeWidth={1.8} />
            {group.comments.length}
          </button>
        ))}
        {p.onHistory && <button type="button" title={`查看${blockHistoryLabels.get(p.block.type) || "区块"}历史`} aria-haspopup="dialog" onClick={p.onHistory}>
          <History size={13} strokeWidth={1.75} aria-hidden="true" />历史
        </button>}
      </div>
      <div
        ref={ref}
        className={"rich-content type-" + p.block.type}
        lang={p.lang === "en" ? "en" : "zh-CN"}
        contentEditable={!isSpecial && !p.readOnly}
        suppressContentEditableWarning
        spellCheck={false}
        role={!isSpecial && !p.readOnly ? "textbox" : undefined}
        aria-label={(p.lang === "en" ? "英文" : "中文") + " " + p.block.id}
        data-editor-root={p.annotationSelectable !== false || undefined}
        data-comparison-root={p.annotationSelectable === false || undefined}
        data-block={p.block.id}
        data-lang={p.lang}
        onFocus={focus}
        onInput={input}
        onBlur={blur}
        onMouseUp={p.onSelect}
        onKeyUp={(e) => {
          if (e.key === "Shift") p.onSelect();
        }}
        onMouseDown={(e) => {
          // Keep editor focus from replacing these controls before their click fires.
          if ((e.target as HTMLElement).closest(".annotation-pin,.citation")) e.preventDefault();
        }}
        onClick={click}
        onDoubleClick={(e) => {
          if (p.readOnly) return;
          const atom = (e.target as HTMLElement).closest(
            "[data-atom]",
          ) as HTMLElement;
          if (atom) {
            e.preventDefault();
            p.onAtom(atom.dataset.raw!);
          }
        }}
        onBeforeInput={(e) => {
          if ((e.nativeEvent as InputEvent).inputType === "insertParagraph") {
            e.preventDefault();
            document.execCommand("insertText", false, "\n\n");
          }
        }}
        onPaste={(e) => {
          e.preventDefault();
          document.execCommand(
            "insertText",
            false,
            e.clipboardData.getData("text/plain"),
          );
        }}
      />
      {isSpecial && p.block.type !== "math" && changed && p.showDiff && (
        <details className="special-diff">
          <summary>查看此区块的增删</summary>
          <div
            dangerouslySetInnerHTML={{
              __html: renderDiff(p.base, p.value, p.ctx, p.tracking),
            }}
          />
        </details>
      )}
    </div>
  );
}
