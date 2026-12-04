import { renderRevision, type RenderContext, type DiffTracking } from "./latex";
import { markComments } from "./annotation-dom";
import type { Block, Comment, SourceRange } from "./types";

export function renderEditorBlock(root: HTMLElement, options: {
  block: Block; value: string; base: string; annotationBase: string;
  ctx: RenderContext; showDiff: boolean; showComments: boolean;
  comments: Comment[]; readOnly?: boolean;
  tracking?: DiffTracking;
  conflicts?: readonly SourceRange[];
}) {
  const { block, value, base, annotationBase, ctx, showDiff, showComments, comments, readOnly, tracking, conflicts } = options;
  root.innerHTML = renderRevision(value, base, block.type, ctx, block.number, showDiff, tracking, conflicts);
  if (showComments) markComments(root, comments, { baseline: annotationBase, type: block.type, ctx });
  if (readOnly) {
    root.contentEditable = "false";
    root.querySelectorAll("[contenteditable]").forEach(node => node.setAttribute("contenteditable", "false"));
  }
}
