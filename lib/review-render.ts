import { renderRevision, type RenderContext } from "./latex";
import { markComments } from "./annotation-dom";
import type { BlockRevision } from "./version-comparison";
import type { Comment, Lang } from "./types";

export function renderHistoricalBlock(root: HTMLElement, row: Pick<BlockRevision, "block" | "content" | "baseline">, lang: Lang, ctx: RenderContext, comments: Comment[], diff: boolean) {
  root.innerHTML = renderRevision(row.content[lang], row.baseline[lang], row.block.type, ctx, row.block.number, diff, {
    base: row.baseline.changeTracking?.[lang], current: row.content.changeTracking?.[lang],
    updatedAt: row.content.updatedAt, humanAttributionOnly: ctx.humanAttributionOnly,
  });
  markComments(root, comments, { baseline: row.baseline[lang], type: row.block.type, ctx });
  // Historical equations, table cells and captions remain selectable and their
  // annotation pins remain clickable, while every editing surface is read-only.
  root.contentEditable = "false";
  root.querySelectorAll("[contenteditable]").forEach(node => node.setAttribute("contenteditable", "false"));
}
