import { diffArrays, diffLines } from "diff";
import type { SourceConflict, SourceRange } from "./types";

type SourceEdit = SourceRange & { text: string };
type Change = { value: string; added?: boolean; removed?: boolean };
type Conflict = Omit<SourceConflict, "id">;
export type SourceMergePreview = {
  revision: number;
  manuscriptId?: string;
  baselineId: string;
  baselineLabel: string;
  changes: { line: number; before: string; after: string }[];
  conflictCount: number;
  canApply: boolean;
};

function editsFromDiff(parts: Change[], offset = 0): SourceEdit[] {
  const edits: SourceEdit[] = [];
  let pending: SourceEdit | undefined;
  for (const part of parts) {
    if (part.added || part.removed) {
      if (!pending) {
        pending = { start: offset, end: offset, text: "" };
        edits.push(pending);
      }
      if (part.added) pending.text += part.value;
      else pending.end = offset += part.value.length;
    } else {
      pending = undefined;
      offset += part.value.length;
    }
  }
  return edits;
}

const lines = (text: string) => text.match(/[^\n]*\n|[^\n]+$/g) || [];
const tokens = (text: string) =>
  text.match(/\\(?:[A-Za-z@]+\*?|[^\r\n])|[\p{L}\p{M}\p{N}_]+|[^\S\r\n]+|\r\n|[\s\S]/gu) || [];

function diffSourceTokens(before: string[], after: string[], maxEditLength: number): Change[] | undefined {
  return diffArrays(before, after, { maxEditLength })?.map(part => ({ ...part, value: part.value.join("") }));
}

export function diffSourcePreview(before: string, after: string): Change[] {
  const oldTokens = tokens(before), newTokens = tokens(after);
  const diff = diffSourceTokens(oldTokens, newTokens, 512);
  if (diff) return diff;

  // Preserve common context outside a replacement that exceeds the diff budget.
  let start = 0, oldEnd = oldTokens.length, newEnd = newTokens.length;
  while (start < oldEnd && start < newEnd && oldTokens[start] === newTokens[start]) start++;
  while (oldEnd > start && newEnd > start && oldTokens[oldEnd - 1] === newTokens[newEnd - 1]) {
    oldEnd--;
    newEnd--;
  }
  return [
    { value: oldTokens.slice(0, start).join("") },
    { value: oldTokens.slice(start, oldEnd).join(""), removed: true },
    { value: newTokens.slice(start, newEnd).join(""), added: true },
    { value: oldTokens.slice(oldEnd).join("") },
  ].filter(part => part.value);
}

function sourceChanges(before: string, after: string, refineLines = true) {
  if (before === after) return { edits: [], hunks: [] };
  const diff = diffLines(before, after, { maxEditLength: 1600 });
  const hunks = diff ? editsFromDiff(diff) : [{ start: 0, end: before.length, text: after }];
  if (!diff || !refineLines) return { edits: hunks, hunks };
  const edits = hunks.flatMap(hunk => {
    const oldLines = lines(before.slice(hunk.start, hunk.end));
    const newLines = lines(hunk.text);
    if (oldLines.length !== newLines.length) return [hunk];
    // Keep the line anchors but allow separate edits within a LaTeX prose line.
    let offset = hunk.start;
    return oldLines.flatMap((oldLine, index) => {
      const newLine = newLines[index], start = offset;
      offset += oldLine.length;
      if (oldLine === newLine) return [];
      const parts = diffSourceTokens(tokens(oldLine), tokens(newLine), 128);
      return parts ? editsFromDiff(parts, start) : [{ start, end: offset, text: newLine }];
    });
  });
  return { edits, hunks };
}

function overlaps(a: SourceEdit, b: SourceEdit) {
  if (a.start === b.start) return (a.start === a.end) === (b.start === b.end);
  return a.start < b.start ? b.start < a.end : a.start < b.end;
}

function changedSlice(base: string, start: number, end: number, edits: SourceEdit[]) {
  let cursor = start;
  const parts = edits.map(edit => {
    const part = base.slice(cursor, edit.start) + edit.text;
    cursor = edit.end;
    return part;
  });
  return parts.join("") + base.slice(cursor, end);
}

export function mergeSources(base: string, current: string, incoming: string, { refineLines = true } = {}) {
  // A paste through a textarea uses LF. Match the retained file's line endings.
  const normalized = base.includes("\r\n") && !/(?<!\r)\n/.test(base)
    ? incoming.replace(/\r?\n/g, "\r\n")
    : incoming.replace(/\r\n/g, "\n");
  const { edits: incomingEdits, hunks } = sourceChanges(base, normalized, refineLines);
  const { edits: currentEdits } = sourceChanges(base, current, refineLines);
  const parts: string[] = [], conflicts: Conflict[] = [];
  let i = 0, j = 0, cursor = 0, length = 0;
  const append = (text: string) => { parts.push(text); length += text.length; };
  while (i < currentEdits.length || j < incomingEdits.length) {
    const local = currentEdits[i], remote = incomingEdits[j];
    if (!local || !remote || !overlaps(local, remote)) {
      const firstIsLocal = local && (!remote || local.start < remote.start ||
        (local.start === remote.start && local.end < remote.end));
      const first = firstIsLocal ? currentEdits[i++] : incomingEdits[j++];
      append(base.slice(cursor, first.start));
      append(first.text);
      cursor = first.end;
      continue;
    }
    const start = Math.min(local.start, remote.start);
    let end = Math.max(local.end, remote.end);
    const localStart = i++, remoteStart = j++;
    // An edit on either side can join several overlapping edits on the other.
    while (currentEdits[i]?.start < end || incomingEdits[j]?.start < end) {
      while (currentEdits[i]?.start < end) end = Math.max(end, currentEdits[i++].end);
      while (incomingEdits[j]?.start < end) end = Math.max(end, incomingEdits[j++].end);
    }
    const ours = changedSlice(base, start, end, currentEdits.slice(localStart, i));
    const theirs = changedSlice(base, start, end, incomingEdits.slice(remoteStart, j));
    append(base.slice(cursor, start));
    if (ours !== theirs) conflicts.push({ start: length, end: length + ours.length, base: base.slice(start, end), incoming: theirs });
    append(ours);
    cursor = end;
  }
  append(base.slice(cursor));
  let line = 1, previous = 0;
  const changes = hunks.map(hunk => {
    for (let i = previous; i < hunk.start; i++) if (base[i] === "\n") line++;
    previous = hunk.start;
    return { line, before: base.slice(hunk.start, hunk.end), after: hunk.text };
  });
  return { text: parts.join(""), conflicts, changes };
}

export function moveSourceConflicts(conflicts: SourceConflict[], edits: SourceEdit[]) {
  let shift = 0;
  const ranges = edits.map(edit => {
    const start = edit.start + shift;
    const end = start + edit.text.length;
    shift = end - edit.end;
    return { ...edit, nextStart: start, nextEnd: end };
  });
  function map(offset: number, isEnd: boolean, includeInsertion: boolean) {
    let low = 0, high = ranges.length;
    while (low < high) {
      const mid = (low + high) >>> 1;
      if (ranges[mid].start <= offset) low = mid + 1;
      else high = mid;
    }
    const edit = ranges[low - 1];
    if (!edit) return { offset, widened: false };
    if (offset === edit.start)
      return { offset: edit.start === edit.end && includeInsertion ? edit.nextEnd : edit.nextStart, widened: false };
    if (offset < edit.end)
      return { offset: isEnd ? edit.nextEnd : edit.nextStart, widened: true };
    return { offset: offset + edit.nextEnd - edit.end, widened: false };
  }
  return conflicts.map(conflict => {
    const empty = conflict.start === conflict.end;
    const start = map(conflict.start, false, !empty);
    const end = map(conflict.end, true, empty);
    return { ...conflict, start: start.offset, end: end.offset,
      manual: conflict.manual || start.widened || end.widened || undefined };
  });
}

export function rebaseSourceConflicts(conflicts: SourceConflict[], before: string, after: string) {
  return before === after ? conflicts : moveSourceConflicts(conflicts, sourceChanges(before, after).edits);
}
