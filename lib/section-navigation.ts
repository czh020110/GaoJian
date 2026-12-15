import { commentOrigin } from "./comments";
import { contentSync } from "./content-state";
import { isReadingBlock, maskComments, type Manuscript } from "./manuscript";
import { plainText } from "./latex";
import { isComparisonChanged, type ComparisonRow } from "./version-comparison";
import type { Block, DocState } from "./types";

export const sectionStatusTypes = [
  { key: "human", label: "未处理的人工批注", legendLabel: "待处理人工批注" },
  { key: "ai", label: "未处理的 AI 批注", legendLabel: "待处理 AI 批注" },
  { key: "resolved", label: "批注全部已处理", legendLabel: "批注全部已处理" },
  { key: "modified", label: "有修改的区块", legendLabel: "有修改" },
  { key: "untranslated", label: "未翻译的区块", legendLabel: "未翻译" },
  { key: "misaligned", label: "中英文待对齐的区块", legendLabel: "中英待对齐" },
] as const;
export type SectionStatus = Record<typeof sectionStatusTypes[number]["key"], number>;
const nonCommentStatusTypes = sectionStatusTypes.filter(item => !["human", "ai", "resolved"].includes(item.key));
const emptyStatus = (): SectionStatus => ({ human: 0, ai: 0, resolved: 0, modified: 0, untranslated: 0, misaligned: 0 });

export function visibleSectionStatusTypes(showComments: boolean, showAi = true) {
  if (!showComments) return nonCommentStatusTypes;
  return showAi ? sectionStatusTypes : sectionStatusTypes.filter(item => item.key !== "ai");
}

export function visibleSectionStatuses(status: SectionStatus | undefined, showComments: boolean) {
  return status ? visibleSectionStatusTypes(showComments).filter(item => status[item.key] > 0) : [];
}

/** Current annotations/translation state; revisions alone use the selected comparison. */
export function navigationStatuses(paper: Manuscript, state: DocState, rows: readonly Pick<ComparisonRow, "block" | "content" | "baseline">[]) {
  const chapters: Record<string, SectionStatus> = Object.create(null);
  const blocks: Record<string, SectionStatus> = Object.create(null);
  const statuses = (block: Block) => [blocks[block.id] ||= emptyStatus(), chapters[block.chapter] ||= emptyStatus()];
  const byId = new Map(paper.blocks.map(block => [block.id, block]));
  for (const comment of state.comments) {
    if (comment.deletedAt || comment.archivedIn) continue;
    const block = byId.get(comment.blockId) || state.removedBlocks?.[comment.blockId]?.block;
    if (!block) continue;
    for (const current of statuses(block)) {
      if (comment.resolvedAt) current.resolved++;
      else current[commentOrigin(comment)]++;
    }
  }
  // Completion is evaluated independently per block and per chapter. A fully
  // resolved block stays green even if a different block still has open notes.
  for (const current of [...Object.values(chapters), ...Object.values(blocks)]) {
    if (current.human || current.ai) current.resolved = 0;
  }
  for (const row of rows) {
    if (isComparisonChanged(row)) for (const current of statuses(row.block)) current.modified++;
  }
  for (const block of paper.blocks) {
    const content = state.blocks[block.id];
    if (!content || ["title", "author"].includes(block.type) || !isReadingBlock(block, content)) continue;
    const en = Boolean(content.en.trim()), zh = Boolean(content.zh.trim());
    if (!en && !zh) continue;
    if (!en || !zh) for (const current of statuses(block)) current.untranslated++;
    else if (contentSync(content, state.baseline[block.id] || content) !== "aligned")
      for (const current of statuses(block)) current.misaligned++;
  }
  return { chapters, blocks };
}

export function sectionStatuses(paper: Manuscript, state: DocState, rows: readonly ComparisonRow[]) {
  return navigationStatuses(paper, state, rows).chapters;
}

export type OutlineEntry = {
  id: string;
  targetId: string;
  blockId?: string;
  title: string;
  parents: string[];
  preview: string;
  level: number;
  kind: "chapter" | "heading" | "block";
};

function headingLevel(block: Block, source: string) {
  if (block.type === "section") return 1;
  if (block.type === "subsubsection") return 3;
  // Older indexes call both levels 'subsection'. Recover their real hierarchy
  // from the heading command at this block's source offset, without reindexing.
  const prefix = source.slice(0, block.start);
  const command = /\\(section|subsection|subsubsection)\*?(?:\[[^\]]*\])?\s*\{\s*$/.exec(prefix);
  return command?.[1] === "subsubsection" ? 3 : 2;
}

function chapterOutlineEntries(
  section: readonly Pick<ComparisonRow, "block" | "content" | "baseline" | "removed">[],
  title: string,
  visibleIds: ReadonlySet<string>,
  currentSource: string,
  previousSource: string,
  options: { rootId: string; syntheticTargetId: string; targetPrefix: string },
) {
  const heading = section.find(row => row.block.type === "section" && visibleIds.has(row.block.id));
  const root: OutlineEntry = {
    id: options.rootId,
    targetId: heading ? options.targetPrefix + heading.block.id : options.syntheticTargetId,
    blockId: heading?.block.id,
    title, parents: [], preview: "", level: 1, kind: "chapter",
  };
  const entries: OutlineEntry[] = [root];
  const path = [title];
  for (const row of section) {
    const { block, content, baseline } = row;
    if (["title", "author", "section"].includes(block.type)) continue;
    const text = plainText(row.removed ? baseline.en || baseline.zh : content.en || content.zh).replace(/\s+/g, " ").trim();
    const isHeading = ["subsection", "subsubsection"].includes(block.type);
    if (isHeading) {
      const level = headingLevel(block, row.removed ? previousSource : currentSource);
      path.length = level - 1;
      const parents = path.filter(Boolean);
      path[level - 1] = text;
      if (visibleIds.has(block.id)) entries.push({ id: block.id, targetId: options.targetPrefix + block.id, blockId: block.id, title: text, parents, preview: "", level, kind: "heading" });
    } else if (visibleIds.has(block.id)) {
      const names = path.filter(Boolean);
      entries.push({ id: block.id, targetId: options.targetPrefix + block.id, blockId: block.id, title: names.at(-1) || title, parents: names.slice(0, -1), preview: text.slice(0, 140), level: names.length + 1, kind: "block" });
    }
  }
  return entries;
}

/** Short prose ticks sit between longer heading ticks, in manuscript order. */
export function sectionOutline(paper: Manuscript, rows: readonly ComparisonRow[], chapter: string, title: string, visibleIds: ReadonlySet<string>, previousPaper?: Manuscript) {
  const currentSource = maskComments(paper.original);
  const previousSource = previousPaper ? maskComments(previousPaper.original) : currentSource;
  return chapterOutlineEntries(
    rows.filter(row => row.block.chapter === chapter),
    title,
    visibleIds,
    currentSource,
    previousSource,
    { rootId: "outline-root", syntheticTargetId: "reading-heading", targetPrefix: "row-" },
  );
}

/** Full-manuscript navigation ruler reusing sectionOutline's per-chapter logic. */
export function manuscriptOutline(
  paper: Manuscript,
  rows: readonly Pick<ComparisonRow, "block" | "content" | "baseline" | "removed">[],
  chapters: readonly string[][],
  visibleIds: ReadonlySet<string>,
  previousPaper?: Manuscript,
  targetPrefix = "history-row-",
) {
  const currentSource = maskComments(paper.original);
  const previousSource = previousPaper ? maskComments(previousPaper.original) : currentSource;
  const entries: OutlineEntry[] = [];
  for (const [chapterId, title] of chapters) {
    if (chapterId === "references") continue;
    const section = rows.filter(row => row.block.chapter === chapterId);
    const firstVisible = section.find(row => !["title", "author"].includes(row.block.type) && visibleIds.has(row.block.id));
    if (!firstVisible) continue;
    entries.push(...chapterOutlineEntries(
      section,
      title,
      visibleIds,
      currentSource,
      previousSource,
      { rootId: "ch-" + chapterId, syntheticTargetId: targetPrefix + firstVisible.block.id, targetPrefix },
    ));
  }
  return entries;
}
