import { diffArrays } from "diff";
import { inline, renderBlock, type RenderContext } from "./latex";
import { annotationReplyIndicator, commentOrigin, commentSourceLabel } from "./comments";
import { annotationAttributions } from "./annotation-identity";
import type { Comment } from "./types";

type TextView = "current" | "original";
type TextStream = { nodes: Text[]; text: string };
type AnchorRange = { start: number; end: number };
type FormulaRange = AnchorRange & { element: HTMLElement };
type PositionedText = AnchorRange & { node: Text; formula?: FormulaRange };
type Match = AnchorRange & { score: number };
type ChangeSpan = { from: number; to: number; start: number; end: number; same: boolean };
type RenderOptions = { baseline?: string; type?: string; ctx?: RenderContext };
export type TextAnchor = Pick<Comment, "quote" | "prefix" | "suffix" | "start" | "end">;

function textNodes(root: Node, view: TextView = "current"): Text[] {
  const result: Text[] = [];
  const visit = (node: Node) => {
    if (node.nodeType === 1) {
      const element = node as Element;
      if (element.matches("[hidden],.katex-mathml,.annotation-pin,.math-revision-sign")) return;
      if (element.hasAttribute("data-ignore") && !(view === "original" && element.matches("del.math-revision"))) return;
      if (element.tagName === (view === "current" ? "DEL" : "INS")) return;
    }
    if (node.nodeType === 3) result.push(node as Text);
    else for (const child of Array.from(node.childNodes)) visit(child);
  };
  visit(root);
  return result;
}

function textStream(root: Node, view: TextView): TextStream {
  const nodes = textNodes(root, view);
  return { nodes, text: nodes.map(node => node.textContent || "").join("") };
}

function positionedText(stream: TextStream): PositionedText[] {
  const formulas = new Map<HTMLElement, FormulaRange>();
  let end = 0;
  return stream.nodes.map(node => {
    const start = end;
    end += node.length;
    const parent = node.parentElement;
    const element = parent?.closest<HTMLElement>(".katex-html");
    // KaTeX positions explicit equation tags separately from the formula.
    if (!element || parent?.closest(".tag")?.parentElement === element) return { node, start, end };
    let formula = formulas.get(element);
    if (!formula) {
      formula = { element, start, end };
      formulas.set(element, formula);
    }
    formula.end = end;
    return { node, start, end, formula };
  });
}

export function annotationText(root: Node) {
  return textStream(root, "current").text;
}

export function annotationTargets(root: HTMLElement | null, comment: Comment): HTMLElement[] {
  if (!root) return [];
  const marks = Array.from(root.querySelectorAll<HTMLElement>(".annotation-highlight"))
    .filter(element => element.dataset.comment === comment.id);
  if (marks.length) return marks;
  if (!comment.quote?.trim()) return [root];
  const pin = Array.from(root.querySelectorAll<HTMLElement>(".annotation-pin"))
    .find(element => element.dataset.comment === comment.id);
  return pin ? [pin] : [];
}

export function annotationSelection(root: HTMLElement, range: Range) {
  const selected = annotationText(range.cloneContents());
  const quote = selected.trim();
  const leading = selected.slice(0, selected.length - selected.trimStart().length);
  const trailing = selected.slice(selected.trimEnd().length);
  const before = range.cloneRange();
  before.selectNodeContents(root);
  before.setEnd(range.startContainer, range.startOffset);
  const after = range.cloneRange();
  after.selectNodeContents(root);
  after.setStart(range.endContainer, range.endOffset);
  const prefix = annotationText(before.cloneContents()) + leading;
  return {
    quote, prefix: prefix.slice(-40),
    suffix: (trailing + annotationText(after.cloneContents())).slice(0, 40),
    start: prefix.length, end: prefix.length + quote.length,
  };
}

// Rebuild the selected range after editor blur replaces the rendered DOM. The
// browser selection now belongs to the composer, so it cannot anchor the popup.
export function annotationRange(root: HTMLElement, anchor: TextAnchor): Range | null {
  const stream = textStream(root, "current");
  const match = locate(stream.text, anchor, [anchor.quote]);
  if (!match) return null;
  const range = root.ownerDocument.createRange();
  let offset = 0, started = false;
  for (const node of stream.nodes) {
    const end = offset + node.length;
    if (!started && match.start < end) {
      range.setStart(node, match.start - offset);
      started = true;
    }
    if (started && match.end <= end) {
      range.setEnd(node, match.end - offset);
      return range;
    }
    offset = end;
  }
  return null;
}

function normalize(text: string) {
  let value = "";
  const starts: number[] = [], ends: number[] = [];
  for (let offset = 0; offset < text.length; offset++) {
    const character = text[offset];
    if (/[\u200b\ufeff\u00ad]/.test(character)) continue;
    if (/\s/.test(character)) {
      if (value.endsWith(" ")) { ends[ends.length - 1] = offset + 1; continue; }
      value += " ";
    } else value += /[\u2010\u2011]/.test(character) ? "-" : character;
    starts.push(offset);
    ends.push(offset + 1);
  }
  return { value, starts, ends };
}

function locate(text: string, comment: TextAnchor, quotes: string[], expectedStart = comment.start): Match | undefined {
  const normalized = normalize(text);
  const prefix = normalize(comment.prefix || "").value;
  const suffix = normalize(comment.suffix || "").value;
  let best: Match | undefined;
  let distance = Infinity;
  for (const quote of quotes) {
    const normalizedQuote = normalize(quote);
    const needle = normalizedQuote.value.trim();
    if (!needle) continue;
    const leading = normalizedQuote.value.length - normalizedQuote.value.trimStart().length;
    for (let at = normalized.value.indexOf(needle); at >= 0; at = normalized.value.indexOf(needle, at + 1)) {
      let start = normalized.starts[at];
      let end = normalized.ends[at + needle.length - 1];
      const exactStart = start - normalizedQuote.starts[leading];
      if (exactStart >= 0 && text.startsWith(quote, exactStart)) {
        start = exactStart;
        end = exactStart + quote.length;
      }
      const score = (prefix && normalized.value.slice(0, at).endsWith(prefix) ? 4 : 0)
        + (suffix && normalized.value.slice(at + needle.length).startsWith(suffix) ? 4 : 0);
      const nextDistance = Number.isFinite(expectedStart) ? Math.abs(start - expectedStart!) : 0;
      if (!best || score > best.score || (score === best.score && nextDistance < distance)) {
        best = { start, end, score };
        distance = nextDistance;
      }
    }
  }
  return best;
}

function changeSpans(before: string, after: string) {
  // Keep English words intact and Chinese characters separate when tracking a
  // replacement. Group adjacent deletions/insertions as one source edit.
  const tokens = (text: string) => text.match(/[A-Za-z0-9_]+|\s+|[^\s]/gu) || [];
  const changes = diffArrays(tokens(before), tokens(after), { timeout: 100 });
  if (!changes) return undefined;
  const spans: ChangeSpan[] = [];
  let from = 0, start = 0;
  for (let index = 0; index < changes.length; index++) {
    const change = changes[index];
    if (!change.added && !change.removed) {
      const size = change.value.join("").length;
      spans.push({ from, to: from + size, start, end: start + size, same: true });
      from += size;
      start += size;
      continue;
    }
    const oldStart = from, newStart = start;
    while (index < changes.length && (changes[index].added || changes[index].removed)) {
      const part = changes[index];
      if (part.removed) from += part.value.join("").length;
      if (part.added) start += part.value.join("").length;
      index++;
    }
    index--;
    spans.push({ from: oldStart, to: from, start: newStart, end: start, same: false });
  }
  return spans;
}

function mapRange(range: AnchorRange, spans: ChangeSpan[]): AnchorRange | undefined {
  let start = Infinity, end = -Infinity;
  for (const span of spans) {
    const overlapStart = Math.max(range.start, span.from);
    const overlapEnd = Math.min(range.end, span.to);
    const insertionInside = span.from === span.to && range.start <= span.from && span.from < range.end;
    if (overlapStart >= overlapEnd && !insertionInside) continue;
    start = Math.min(start, span.same ? span.start + overlapStart - span.from : span.start);
    end = Math.max(end, span.same ? span.start + overlapEnd - span.from : span.end);
  }
  return Number.isFinite(start) ? { start, end } : undefined;
}

export function markComments(root: HTMLElement, comments: Comment[], options: RenderOptions = {}) {
  const activeComments = comments.filter(item => !item.deletedAt && !item.archivedIn);
  if (!activeComments.length && !root.querySelector(".annotation-highlight,.annotation-pin")) return;
  const document = root.ownerDocument;
  const ctx = options.ctx || { cites: {}, refs: {} };
  const current = textStream(root, "current");
  const original = textStream(root, "original");
  const sourceTexts = new Map<string, string>();
  const mappings = new Map<string, ChangeSpan[] | undefined>();
  const visibleSource = (source: string) => {
    if (!sourceTexts.has(source)) {
      const holder = document.createElement("div");
      holder.innerHTML = renderBlock(source, options.type || "paragraph", ctx);
      sourceTexts.set(source, annotationText(holder));
    }
    return sourceTexts.get(source)!;
  };
  const quoteForms = (quote: string) => {
    const holder = document.createElement("div");
    holder.innerHTML = inline(quote, ctx);
    return [...new Set([quote, annotationText(holder)])];
  };
  const resolve = (comment: Comment) => {
    const quotes = quoteForms(comment.quote);
    let reference: { text: string; match: Match } | undefined;
    for (const source of [comment.anchorSource, options.baseline]) {
      if (source === undefined) continue;
      const text = visibleSource(source);
      const match = locate(text, comment, quotes);
      if (match && (!reference || match.score > reference.match.score)) reference = { text, match };
    }
    let mapped: AnchorRange | undefined;
    if (reference) {
      if (!mappings.has(reference.text)) mappings.set(reference.text, changeSpans(reference.text, current.text));
      const spans = mappings.get(reference.text);
      if (spans) mapped = mapRange(reference.match, spans);
    }
    const now = locate(current.text, comment, quotes, mapped?.start ?? comment.start);
    const previous = original.text !== current.text ? locate(original.text, comment, quotes) : undefined;
    const currentInsideMapping = now && mapped && now.start >= mapped.start && now.end <= mapped.end;
    const preferReference = reference && mapped && (!now || now.score < reference.match.score || (now.score === 0 && !currentInsideMapping));
    if (previous && (!reference || previous.score >= reference.match.score) && (!now || previous.score > now.score || preferReference))
      return { stream: original, range: previous };
    if (now && !preferReference) return { stream: current, range: now };
    if (mapped) return { stream: current, range: mapped };
    if (previous) return { stream: original, range: previous };
    return undefined;
  };
  type Layer = { comment: Comment; start: number; end: number; length: number };
  type Pin = { comment: Comment; offset: number; missing: boolean };
  const plan = new Map<Text | HTMLElement, { layers: Layer[]; pins: Pin[] }>();
  const forNode = (node: Text | HTMLElement) => {
    if (!plan.has(node)) plan.set(node, { layers: [], pins: [] });
    return plan.get(node)!;
  };
  const classes = (comment: Comment) => " origin-" + commentOrigin(comment) + (comment.resolvedAt ? " completed" : "");
  const pin = (comment: Comment, missing: boolean) => {
    const button = document.createElement("button");
    const label = commentSourceLabel(comment);
    button.type = "button";
    button.className = "annotation-pin" + classes(comment);
    button.dataset.comment = comment.id;
    button.dataset.ignore = "true";
    const anchorStatus = !(comment.quote || "").trim() ? "block" : missing ? "missing" : "text";
    const detail = { block: "整段批注", missing: "原批注文字已修改", text: "" }[anchorStatus];
    button.dataset.anchorStatus = anchorStatus;
    button.contentEditable = "false";
    button.dataset.commentAttribution = JSON.stringify(annotationAttributions(comment));
    const replyIndicator = annotationReplyIndicator(comment);
    if (replyIndicator.origins) button.dataset.replyOrigins = replyIndicator.origins;
    button.setAttribute("aria-label", ["打开" + label, detail, comment.body, replyIndicator.label].filter(Boolean).join(" "));
    button.textContent = commentOrigin(comment) === "ai" ? "AI" : "人";
    return button;
  };
  const highlight = (part: Node, layers: Layer[], math = false) => {
    const stack = [...layers].sort((a, b) => a.length - b.length || b.comment.id.localeCompare(a.comment.id));
    for (const { comment } of stack) {
      const mark = document.createElement("mark");
      mark.className = "annotation-highlight" + (math ? " annotation-math" : "") + classes(comment);
      mark.dataset.comment = comment.id;
      mark.title = commentSourceLabel(comment) + " · " + comment.body;
      mark.appendChild(part);
      part = mark;
    }
    return part;
  };
  const positions = new Map<TextStream, PositionedText[]>();
  const unplaced: Comment[] = [];
  for (const comment of activeComments) {
    const anchor = (comment.quote || "").trim() ? resolve(comment) : undefined;
    if (!anchor) { unplaced.push(comment); continue; }
    const { stream, range } = anchor;
    let nodes = positions.get(stream);
    if (!nodes) {
      nodes = positionedText(stream);
      positions.set(stream, nodes);
    }
    let placed = false;
    const length = range.end - range.start;
    for (const { node, start: offset, end: nodeEnd, formula } of nodes) {
      const start = Math.max(offset, range.start), end = Math.min(nodeEnd, range.end);
      if (start < end) {
        if (formula && range.start <= formula.start && range.end >= formula.end) {
          if (offset === formula.start)
            forNode(formula.element).layers.push({ comment, start: 0, end: formula.end - formula.start, length });
        } else {
          forNode(node).layers.push({ comment, start: start - offset, end: end - offset, length });
        }
      }
      if (!placed && range.end >= offset && range.end <= nodeEnd) {
        forNode(formula?.element ?? node).pins.push({ comment, offset: range.end - offset, missing: length === 0 });
        placed = true;
      }
    }
    if (!placed) unplaced.push(comment);
  }
  for (const [node, { layers, pins }] of plan) {
    if (node.nodeType === 1) {
      const formula = node as HTMLElement;
      if (layers.length) {
        // Wrap the visual math in one box per line, keeping KaTeX's line breaks
        // and positioned tags as direct children of its visual container.
        const contents = document.createDocumentFragment();
        const flush = (before: Node | null) => {
          if (contents.firstChild) formula.insertBefore(highlight(contents, layers, true), before);
        };
        for (const child of Array.from(formula.childNodes)) {
          if (child.nodeType === 1 && (child as Element).matches(".newline,.tag")) flush(child);
          else contents.appendChild(child);
        }
        flush(null);
      }
      if (pins.length) {
        // MathML already supplies the accessible formula. Expose the added
        // buttons while keeping the duplicate visual math hidden from AT.
        for (const child of Array.from(formula.children)) child.setAttribute("aria-hidden", "true");
        formula.removeAttribute("aria-hidden");
        for (const item of pins) formula.appendChild(pin(item.comment, item.missing));
      }
      continue;
    }
    const value = node.textContent || "";
    const cuts = [...new Set([0, value.length, ...layers.flatMap(layer => [layer.start, layer.end]), ...pins.map(item => item.offset)])].sort((a, b) => a - b);
    const fragment = document.createDocumentFragment();
    const addPins = (offset: number) => {
      for (const item of pins.filter(item => item.offset === offset)) fragment.appendChild(pin(item.comment, item.missing));
    };
    addPins(0);
    for (let index = 0; index < cuts.length - 1; index++) {
      const from = cuts[index], to = cuts[index + 1];
      const active = layers.filter(layer => layer.start <= from && layer.end >= to);
      fragment.appendChild(highlight(document.createTextNode(value.slice(from, to)), active));
      addPins(to);
    }
    node.replaceWith(fragment);
  }
  for (const comment of unplaced) root.appendChild(pin(comment, true));
}
