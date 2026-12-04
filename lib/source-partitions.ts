import { maskComments, type Manuscript } from "./manuscript";
import { contentSync } from "./content-state";
import { advanceTracking } from "./change-tracking";
import type { Block, Content, DocState } from "./types";

type SameSpan = { old: number; next: number; size: number };
type SourceEdit = { from: number; to: number; start: number; end: number };
const paragraphKey = (value: string) => value.replace(/\s*\n[\t \r]*\n\s*/g, "\n\n").trim();
const separator = (paper: Manuscript, left: Block, right: Block) =>
  left.chapter === right.chapter && left.end <= right.start && !maskComments(paper.original.slice(left.end, right.start)).trim();

function remapReferences(paper: Manuscript, aliases: Map<string, string>) {
  for (const ref of Object.values(paper.refs)) ref.block = aliases.get(ref.block) || ref.block;
  for (const block of paper.blocks)
    if (block.referenceOwner) block.referenceOwner = aliases.get(block.referenceOwner) || block.referenceOwner;
}

/** A parser boundary alone is not an insertion. Keep a retained editing unit
 * together when its projected source range now contains several paragraphs.
 * Boundaries inside a replacement spanning several old units are ambiguous:
 * leave those to the normal block matcher instead of guessing ownership. */
export function retainParagraphPartitions(paper: Manuscript, previous: Block[], same: SameSpan[], edits: SourceEdit[]) {
  const aliases = new Map<string, string>();
  const joined = new Set<string>();
  const merge = (pieces: Block[]) => {
    const first = pieces[0], last = pieces.at(-1)!;
    const merged = { ...first, end: last.end, en: paper.original.slice(first.start, last.end) };
    paper.blocks.splice(paper.blocks.indexOf(first), pieces.length, merged);
    for (const piece of pieces) aliases.set(piece.id, merged.id);
  };
  // An unchanged compound unit can move or have a genuine new paragraph
  // inserted immediately before it. Character diffs may align a shared prefix
  // with that insertion, so prefer the complete retained text first.
  for (const old of previous) {
    if (old.type !== "paragraph" || !/\n\s*\n/.test(old.en)) continue;
    const groups: Block[][] = [];
    for (let at = paper.original.indexOf(old.en); at >= 0; at = paper.original.indexOf(old.en, at + 1)) {
      const pieces = paper.blocks.filter(block => block.start >= at && block.end <= at + old.en.length);
      if (pieces.length < 2 || pieces[0].start !== at || pieces.at(-1)!.end !== at + old.en.length) continue;
      if (pieces.some((block, index) => block.type !== "paragraph" || index > 0 && !separator(paper, pieces[index - 1], block))) continue;
      groups.push(pieces);
    }
    if (groups.length === 1) { merge(groups[0]); joined.add(old.id); }
  }
  const boundary = (at: number, side: "start" | "end") => {
    const insertion = edits.find(edit => edit.from === at && edit.to === at);
    if (insertion) return side === "start" ? insertion.end : insertion.start;
    for (const span of same)
      if (at >= span.old && at <= span.old + span.size) return span.next + at - span.old;
    for (const edit of edits) {
      if (at === edit.from) return edit.start;
      if (at === edit.to) return edit.end;
    }
  };
  for (const old of previous) {
    if (old.type !== "paragraph" || joined.has(old.id)) continue;
    const start = boundary(old.start, "start"), end = boundary(old.end, "end");
    if (start === undefined || end === undefined) continue;
    let pieces = paper.blocks.filter(block => block.start >= start && block.end <= end);
    if (pieces.length < 2 || pieces.some(block => block.type !== "paragraph")) continue;
    if (pieces.some((block, index) => index > 0 && !separator(paper, pieces[index - 1], block))) continue;
    const first = pieces[0], last = pieces.at(-1)!;
    // Do not swallow content outside this old unit, including headings or
    // environments that the current parser represents separately.
    if (maskComments(paper.original.slice(start, first.start)).trim() || maskComments(paper.original.slice(last.end, end)).trim()) continue;
    const belongs = (next: Block) => {
      let overlap = 0;
      for (const span of same) {
        const from = Math.max(old.start, span.old, next.start - span.next + span.old);
        const to = Math.min(old.end, span.old + span.size, next.end - span.next + span.old);
        overlap += Math.max(0, to - from);
      }
      return overlap >= Math.min(8, old.en.length, next.en.length) && overlap / Math.max(1, Math.min(old.en.length, next.en.length)) >= .35
        || edits.some(edit => edit.from < edit.to && edit.from >= old.start && edit.to <= old.end && next.start >= edit.start && next.end <= edit.end);
    };
    // Shared prefixes can make a character diff attach a neighboring insertion
    // to the old range. Only keep edge paragraphs with evidence of ownership.
    while (pieces.length > 1 && !belongs(pieces[0])) pieces = pieces.slice(1);
    while (pieces.length > 1 && !belongs(pieces.at(-1)!)) pieces = pieces.slice(0, -1);
    if (pieces.length < 2) continue;
    merge(pieces);
  }
  remapReferences(paper, aliases);
}

/** Repair the earlier one-to-one matcher's proven partition errors. A retained
 * multi-paragraph baseline/alignment must exactly account for the complete
 * group; the other pieces must have neither a retained baseline nor a Chinese
 * translation. Genuine inserted paragraphs and independent units stay intact.
 * This projection is also used for saved versions; it never rewrites history. */
export function recoverParagraphPartitions(paper: Manuscript, state: DocState) {
  const recovered: string[] = [];
  for (const owner of [...paper.blocks]) {
    if (owner.type !== "paragraph" || !paper.blocks.includes(owner)) continue;
    const content = state.blocks[owner.id], baseline = state.baseline[owner.id];
    if (!content || !baseline) continue;
    const anchors = [baseline.en, content.alignment?.en].filter((value): value is string => !!value && /\n\s*\n/.test(value));
    if (!anchors.length) continue;
    const index = paper.blocks.indexOf(owner);
    const emptyPiece = (block: Block) => {
      const base = state.baseline[block.id], value = state.blocks[block.id];
      return block.type === "paragraph" && !!value?.en && !value.zh && !base?.en && !base?.zh;
    };
    let from = index, to = index;
    while (from > 0 && emptyPiece(paper.blocks[from - 1]) && separator(paper, paper.blocks[from - 1], paper.blocks[from])) from--;
    while (to + 1 < paper.blocks.length && emptyPiece(paper.blocks[to + 1]) && separator(paper, paper.blocks[to], paper.blocks[to + 1])) to++;
    const candidates: { pieces: Block[]; en: string }[] = [];
    for (let a = from; a <= index; a++) {
      let en = "";
      for (let b = a; b <= to; b++) {
        const block = paper.blocks[b];
        if (b > a) en += paper.original.slice(paper.blocks[b - 1].end, block.start);
        en += state.blocks[block.id].en;
        if (b >= index && b > a && anchors.some(anchor => paragraphKey(anchor) === paragraphKey(en)))
          candidates.push({ pieces: paper.blocks.slice(a, b + 1), en });
      }
    }
    if (candidates.length !== 1) continue;
    const { pieces, en } = candidates[0], first = pieces[0], last = pieces.at(-1)!;
    const merged: Content = { ...structuredClone(content), en };
    if (content.changeTracking?.en || baseline.changeTracking?.en) {
      const track = baseline.changeTracking?.en || { runs: baseline.en ? [{ id: "partition:" + owner.id, from: 0, length: baseline.en.length }] : [], deleted: [] };
      merged.changeTracking ||= {};
      merged.changeTracking.en = advanceTracking(baseline.en, en, track);
    }
    merged.sync = contentSync(merged, baseline);
    state.blocks[owner.id] = merged;
    const aliases = new Map(pieces.filter(piece => piece.id !== owner.id).map(piece => [piece.id, owner.id]));
    for (const comment of state.comments) {
      if (!aliases.has(comment.blockId)) continue;
      // Keep the original anchor text/offsets for accurate sentence locations.
      comment.anchorSource ??= state.blocks[comment.blockId]?.[comment.lang];
      comment.blockId = owner.id;
    }
    for (const id of aliases.keys()) { delete state.blocks[id]; delete state.baseline[id]; }
    paper.blocks.splice(paper.blocks.indexOf(first), pieces.length, {
      ...owner, start: first.start, end: last.end, en: paper.original.slice(first.start, last.end), zh: merged.zh,
    });
    remapReferences(paper, aliases);
    recovered.push(owner.id);
  }
  if (recovered.length) {
    state.sourceManuscript = paper;
    state.structureId = (state.structureId || "") + ":paragraph-partitions-v1";
  }
  return recovered;
}
