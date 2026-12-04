import { diffChars, diffLines } from "diff";
import { parseManuscript, maskComments, type Manuscript } from "./manuscript";
import { editContent } from "./content-state";
import { retainParagraphPartitions } from "./source-partitions";
import type { Block, Content, DocState, SourceScope } from "./types";

export class SourceError extends Error {
  constructor(public status: number, message: string) { super(message); }
}
export const maxSourceLength = 2000000;
export const sourceKey = (scope: SourceScope, chapter?: string) => scope === "chapter" ? "chapter:" + chapter : scope;

export function liveSource(paper: Manuscript, state: Pick<DocState, "blocks">) {
  let text = "", position = 0;
  const blocks: Block[] = [];
  for (const block of paper.blocks) {
    text += paper.original.slice(position, block.start);
    const start = text.length;
    const en = state.blocks[block.id]?.en ?? block.en;
    text += en;
    blocks.push({ ...block, start, end: text.length, en });
    position = block.end;
  }
  text += paper.original.slice(position);
  const offset = (at: number) => {
    let shift = 0;
    for (const block of paper.blocks) {
      if (block.end <= at) shift += (state.blocks[block.id]?.en ?? block.en).length - (block.end - block.start);
      else break;
    }
    return at + shift;
  };
  return { text, blocks, chapters: (paper.chapters || []).map(c => ({ ...c, start: offset(c.start), end: offset(c.end) })) };
}

export function sourceTarget(paper: Manuscript, state: DocState, scope: SourceScope, chapter?: string) {
  if (!["full", "chapter", "bib"].includes(scope)) throw new SourceError(400, "源码范围无效");
  const live = liveSource(paper, state);
  if (scope === "bib") return { ...live, value: paper.bib, start: 0, end: paper.bib.length };
  if (scope === "full") return { ...live, value: live.text, start: 0, end: live.text.length };
  const target = live.chapters.find(c => c.id === chapter);
  if (!target) throw new SourceError(409, "此章节已变更，请保留草稿后重新打开源码");
  return { ...live, value: live.text.slice(target.start, target.end), start: target.start, end: target.end };
}

export function validateSource(text: string) {
  const masked = maskComments(text);
  const opening = "\\begin{document}";
  const begin = masked.indexOf(opening);
  if (begin < 0 || masked.indexOf("\\end{document}", begin + opening.length) < 0)
    throw new SourceError(400, "源码须保留完整的 document 环境。草稿已保留，可继续编辑。");
  let depth = 0;
  // Ignore literal environments and escaped braces; this is structural validation, not TeX execution.
  const code = masked.replace(/\\begin\{(verbatim\*?|lstlisting|minted)\}[\s\S]*?\\end\{\1\}/g, "")
    .replace(/\\verb\*?([^\w\s])[^\n]*?\1/g, "");
  for (let i = 0; i < code.length; i++) {
    if (code[i] === "\\") { i++; continue; }
    if (code[i] === "{") depth++;
    if (code[i] === "}" && --depth < 0) break;
  }
  if (depth !== 0) throw new SourceError(400, "源码中的花括号尚未配对。草稿已保留，可继续编辑。");
}

/** Reparse structure, but keep stable identities, translations, annotations and the retained baseline. */
export function applySource(state: DocState, paper: Manuscript, scope: SourceScope, value: string, actor: string, chapter?: string) {
  if (typeof value !== "string" || value.length > maxSourceLength) throw new SourceError(400, "源码不能超过 200 万字符");
  const live = sourceTarget(paper, state, scope, chapter);
  const text = scope === "bib" ? live.text : live.text.slice(0, live.start) + value + live.text.slice(live.end);
  const bib = scope === "bib" ? value : paper.bib;
  validateSource(text);
  let parsed: Manuscript;
  try { parsed = parseManuscript(text, paper.filename, bib); }
  catch { throw new SourceError(400, "暂时无法解析这份源码。草稿已保留，请检查章节和环境是否完整。"); }
  state.sourceBaseline ||= { tex: liveSource(paper, { blocks: state.baseline }).text, bib: paper.bib };
  if (scope === "bib") {
    state.sourceManuscript = { ...paper, bib, bibEdited: true, bibliography: parsed.bibliography };
    state.structureId = crypto.randomUUID();
    return;
  }
  const removed = structuredClone(state.removedBlocks || {});
  const old = live.blocks;
  const changes = diffChars(live.text, text, { timeout: 250 }) || diffLines(live.text, text, { timeout: 250 });
  const same: { old: number; next: number; size: number }[] = [];
  const edits: { from: number; to: number; start: number; end: number }[] = [];
  let a = 0, b = 0;
  for (let i = 0; changes && i < changes.length; i++) {
    const part = changes[i];
    if (!part.added && !part.removed) { same.push({ old: a, next: b, size: part.value.length }); a += part.value.length; b += part.value.length; }
    else {
      const from = a, start = b;
      while (i < changes.length && (changes[i].added || changes[i].removed)) {
        if (changes[i].removed) a += changes[i].value.length;
        if (changes[i].added) b += changes[i].value.length;
        i++;
      }
      i--; edits.push({ from, to: a, start, end: b });
    }
  }
  retainParagraphPartitions(parsed, old, same, edits);
  const pool = [...old, ...Object.values(removed).map(item => ({ ...item.block, en: item.content.en }))];
  const assigned = new Map<Block, Block>(), used = new Set<string>();
  const assign = (next: Block, previous: Block) => { assigned.set(next, previous); used.add(previous.id); };
  // Exact matches preserve moved blocks and recover previously removed blocks.
  for (const next of parsed.blocks) {
    const candidates = pool.filter(previous => !used.has(previous.id) && previous.type === next.type && previous.en === next.en);
    if (candidates.length) assign(next, candidates.sort((a,b) => Math.abs(a.start-next.start)-Math.abs(b.start-next.start))[0]);
  }
  const scores: { previous: Block; next: Block; score: number }[] = [];
  for (const previous of old.filter(x => !used.has(x.id))) {
    for (const next of parsed.blocks.filter(x => !assigned.has(x) && x.type === previous.type)) {
      let overlap = 0;
      for (const span of same) {
        const start = Math.max(previous.start, span.old, next.start - span.next + span.old);
        const end = Math.min(previous.end, span.old + span.size, next.end - span.next + span.old);
        overlap += Math.max(0, end - start);
      }
      const ratio = overlap / Math.max(1, Math.min(previous.en.length, next.en.length));
      if (ratio >= .35 && overlap >= Math.min(8, previous.en.length, next.en.length))
        scores.push({ previous, next, score: overlap + ratio });
    }
  }
  for (const match of scores.sort((a,b) => b.score-a.score))
    if (!used.has(match.previous.id) && !assigned.has(match.next)) assign(match.next, match.previous);
  // An entirely replaced single block has no equal characters but still has an unambiguous location.
  for (const edit of edits) {
    const left = old.filter(x => !used.has(x.id) && x.start < edit.to && x.end > edit.from);
    const right = parsed.blocks.filter(x => !assigned.has(x) && x.start < edit.end && x.end > edit.start);
    if (left.length === 1 && right.length === 1 && left[0].type === right[0].type) assign(right[0], left[0]);
  }
  const blocks: Record<string, Content> = {}, baseline: Record<string, Content> = {};
  const ids = new Map<string, string>(), chapters = new Map<string, string>();
  const stamp = new Date().toISOString();
  for (const block of parsed.blocks) {
    const previous = assigned.get(block);
    const id = previous?.id || "src-" + crypto.randomUUID();
    ids.set(block.id, id);
    if (block.type === "section") chapters.set(block.chapter, previous?.chapter || "section-" + id);
    const saved = previous && removed[previous.id];
    const content = previous && (state.blocks[previous.id] || saved?.content);
    baseline[id] = structuredClone(previous && (state.baseline[previous.id] || saved?.baseline) || { en: "", zh: "", sync: "en-updated" });
    blocks[id] = content ? structuredClone(content) : { en: "", zh: "", sync: "en-updated" };
    if (editContent(blocks[id], baseline[id], "en", block.en)) Object.assign(blocks[id], { updatedAt: stamp, actor });
    block.id = id;
    block.zh = blocks[id].zh;
    delete removed[id];
  }
  for (const block of old) if (!used.has(block.id))
    removed[block.id] = { block, content: structuredClone(state.blocks[block.id]), baseline: structuredClone(state.baseline[block.id]) };
  for (const block of parsed.blocks) {
    block.chapter = chapters.get(block.chapter) || block.chapter;
    if (block.referenceOwner) block.referenceOwner = ids.get(block.referenceOwner) || block.referenceOwner;
  }
  for (const item of parsed.chapters || []) item.id = chapters.get(item.id) || item.id;
  for (const ref of Object.values(parsed.refs)) ref.block = ids.get(ref.block) || ref.block;
  for (const comment of state.comments) {
    if (comment.archivedIn || !comment.quote) continue;
    const current = blocks[comment.blockId];
    if (current?.[comment.lang].includes(comment.quote)) continue;
    const matches = Object.entries(blocks).filter(([,content]) => content[comment.lang].includes(comment.quote));
    if (matches.length === 1) comment.blockId = matches[0][0];
  }
  state.blocks = blocks;
  state.baseline = baseline;
  state.removedBlocks = removed;
  state.sourceManuscript = { ...parsed, assetId: paper.assetId, importedAt: paper.importedAt, bibEdited: paper.bibEdited };
  state.structureId = crypto.randomUUID();
}
