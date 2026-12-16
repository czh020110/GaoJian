import { currentChapters, isReadingBlock, type Manuscript } from "./manuscript";
import { plainText, revisionChangeCount, visibleSource, type RenderContext } from "./latex";
import type { Block, Content, DocState, VersionSummary } from "./types";

export type VersionChoice = { number?: string; id: string; label: string; createdAt: string; actor?: string; summary?: VersionSummary };
export const blockHistoryLabels = new Map<string, string>([["paragraph", "段落"], ["figure", "插图"], ["table", "表格"]]);

export type BlockRevision = {
  version: Pick<VersionChoice, "id" | "number" | "label" | "createdAt">;
  block: Pick<Block, "type" | "number">;
  comparedTo: string;
  baseline: Pick<Content, "en" | "zh" | "changeTracking">;
  content: Pick<Content, "en" | "zh" | "changeTracking" | "updatedAt">;
  context: RenderContext;
  baselineAssets?: Pick<RenderContext, "assetEndpoint" | "assetId">;
};
export type SavedComparison = {
  version: VersionChoice;
  manuscriptId?: string;
  paper: Manuscript;
  blocks: Record<string, Content>;
  assetFiles: string[];
};
export type ComparisonRow = {
  block: Block;
  sourceId: string;
  content: Content;
  baseline: Content;
  annotationBase: Content;
  removed: boolean;
  commentsId?: string;
};
const empty = (): Content => ({ en: "", zh: "", sync: "en-updated" });

export function isCurrentReadingRow(row: Pick<ComparisonRow, "block" | "content" | "removed">) {
  return !row.removed && isReadingBlock(row.block, row.content);
}

/**
 * A revision is determined by the rendered English/Chinese text pair.
 * Operation metadata (sync flags, tracking runs, timestamps and authors) can
 * remain after an edit is undone and must not keep a row in the change list.
 * Source-only constructs the renderer hides (labels, comments, spacing and
 * layout commands) are likewise invisible and must not count as revisions.
 * Math blocks keep their source-level comparison because equation source
 * changes are surfaced explicitly by the math renderer; table and figure
 * structural changes still differ once invisible source is removed.
 */
export function isComparisonChanged(row: Pick<ComparisonRow, "block" | "content" | "baseline">) {
  if (row.block.type === "math")
    return row.content.en !== row.baseline.en || row.content.zh !== row.baseline.zh;
  return visibleSource(row.content.en) !== visibleSource(row.baseline.en)
    || visibleSource(row.content.zh) !== visibleSource(row.baseline.zh);
}

export function isBlockHistoryChanged(row: Pick<ComparisonRow, "block" | "content" | "baseline">) {
  if (row.block.type === "paragraph") return isComparisonChanged(row);
  // Figure and table history includes layout commands shown in the LaTeX diff.
  const source = (value: string) => value.replace(/\s+/g, " ").trim();
  return source(row.content.en) !== source(row.baseline.en) || source(row.content.zh) !== source(row.baseline.zh);
}

export function changedComparisonRows(rows: readonly ComparisonRow[]) {
  return rows.filter(isComparisonChanged);
}

export function comparisonChangeCount(rows: readonly ComparisonRow[]) {
  return rows.reduce((total, row) => total
    + revisionChangeCount(row.baseline.en, row.content.en, row.block.type)
    + revisionChangeCount(row.baseline.zh, row.content.zh, row.block.type), 0);
}

// A comparison uses the retained text, never that version's earlier review
// baseline or its annotations. Keep this projection separate from readVersion.
export function savedComparison(version: VersionChoice, paper: Manuscript, state: DocState): SavedComparison {
  return {
    version: { ...version }, manuscriptId: state.manuscriptId, paper,
    blocks: Object.fromEntries(paper.blocks.map(block => {
      const content = state.blocks[block.id];
      return [block.id, { en: content?.en ?? block.en, zh: content?.zh ?? block.zh ?? "", sync: content?.sync || "en-updated", changeTracking: content?.changeTracking }];
    })),
    assetFiles: Object.keys(state.projectFiles || {}),
  };
}

export function comparisonRows(paper: Manuscript, state: DocState, selected: SavedComparison | null = null, editingBlockId?: string): ComparisonRow[] {
  const samePaper = !selected || (state.manuscriptId || "initial") === (selected.manuscriptId || "initial");
  const baseline = selected ? samePaper ? selected.blocks : {} : state.baseline;
  const current = new Map(paper.blocks.map(block => [block.id, block]));
  const rows: ComparisonRow[] = paper.blocks.map(block => ({
    block, sourceId: block.id, content: state.blocks[block.id] || { ...empty(), en: block.en, zh: block.zh || "" },
    baseline: baseline[block.id] || empty(),
    // Annotation anchors keep using the live draft's own source and baseline.
    annotationBase: state.baseline[block.id] || empty(), removed: false, commentsId: block.id,
  }));
  const previous = selected ? selected.paper.blocks : [
    ...paper.blocks, ...Object.values(state.removedBlocks || {}).map(item => item.block),
  ].sort((a, b) => a.start - b.start);
  const before = new Map<string, ComparisonRow[]>();
  let pending: ComparisonRow[] = [];
  for (const block of previous) {
    if (samePaper && current.has(block.id)) {
      if (pending.length) before.set(block.id, pending);
      pending = [];
      continue;
    }
    const saved = selected ? selected.blocks[block.id] : state.removedBlocks?.[block.id]?.baseline;
    if (!saved?.en && !saved?.zh) continue;
    const id = samePaper ? block.id : "comparison-removed-" + block.id;
    pending.push({
      block: { ...block, id }, sourceId: block.id,
      content: { ...empty(), changeTracking: samePaper ? state.removedBlocks?.[block.id]?.deletionTracking : undefined }, baseline: saved,
      annotationBase: samePaper ? state.removedBlocks?.[block.id]?.baseline || saved : empty(),
      removed: true, commentsId: samePaper ? block.id : undefined,
    });
  }
  return rows.flatMap(row => [...(before.get(row.block.id) || []), row]).concat(pending)
    .filter(row => (!row.removed && row.block.id === editingBlockId) || isReadingBlock(row.block, row.content, row.baseline));
}

export function comparisonChapters(paper: Manuscript, state: DocState, rows: readonly Pick<ComparisonRow, "block" | "content" | "baseline" | "removed">[], selected: SavedComparison | null = null) {
  const chapters = currentChapters(paper, state).map(item => [item.id, item.title]);
  const previous = selected ? currentChapters(selected.paper, { blocks: selected.blocks }) : [];
  for (const row of rows) {
    if (["title", "author"].includes(row.block.type) || chapters.some(item => item[0] === row.block.chapter)) continue;
    const title = previous.find(item => item.id === row.block.chapter)?.title
      || plainText(rows.find(item => item.block.chapter === row.block.chapter && item.block.type === "section")?.baseline.en || "")
      || row.block.chapter;
    chapters.push([row.block.chapter, title]);
  }
  return chapters;
}
