import assert from "node:assert/strict";
import test from "node:test";
import { parseHTML } from "linkedom";
import { renderRevision, serialize } from "../lib/latex.ts";
import { diffSourcePreview, mergeSources, moveSourceConflicts, rebaseSourceConflicts } from "../lib/source-merge.ts";

test("previews changed words inside a LaTeX caption with its shared source once", () => {
  const before = "\\caption{Ablations on SL. Panels (a)--(c) report \\% and $\\mathrm{AP}_{50}$.}\n";
  const after = before.replace("SL. Panels", "the SL test set");
  const parts = diffSourcePreview(before, after);
  assert.deepEqual(parts.filter(part => part.removed).map(part => part.value), [".", "Panels"]);
  assert.deepEqual(parts.filter(part => part.added).map(part => part.value), ["the ", "test", "set "]);
  assert.equal(parts.at(-1).value, "(a)--(c) report \\% and $\\mathrm{AP}_{50}$.}\n");
  assert.equal(parts.filter(part => !part.added).map(part => part.value).join(""), before);
  assert.equal(parts.filter(part => !part.removed).map(part => part.value).join(""), after);
});

test("keeps shared context when a replacement exceeds the preview diff budget", () => {
  const lead = "\\caption{A common introduction. ";
  const tail = " The same conclusion remains.}\n";
  const before = lead + "previous ".repeat(299) + "previous" + tail;
  const after = lead + "updated ".repeat(299) + "updated" + tail;
  const parts = diffSourcePreview(before, after);
  assert.equal(parts[0].value, lead);
  assert.equal(parts.at(-1).value, tail);
  assert(parts.slice(1, -1).every(part => part.added || part.removed));
  assert.equal(parts.filter(part => !part.added).map(part => part.value).join(""), before);
  assert.equal(parts.filter(part => !part.removed).map(part => part.value).join(""), after);
});

test("merges independent changes within a single LaTeX line and includes source-only edits", () => {
  const base = "% old note\nThe blue model uses ten samples.\n";
  const ours = base.replace("blue", "green");
  const theirs = base.replace("old note", "new note").replace("ten", "twelve");
  const merged = mergeSources(base, ours, theirs);
  assert.equal(merged.text, "% new note\nThe green model uses twelve samples.\n");
  assert.deepEqual(merged.conflicts, []);
  assert.deepEqual(merged.changes, [{ line: 1, before: base, after: theirs }]);
});

test("a contiguous replacement can contain neighboring changes and a conflict", () => {
  const base = "Title old\nFirst common line\nSecond common line\nLast common line\n";
  const ours = base.replace("old", "local").replace("First common", "First local").replace("Second common", "Second local");
  const theirs = base.replace("Second common", "Second incoming").replace("Last common", "Last incoming");
  const merged = mergeSources(base, ours, theirs);
  assert.equal(merged.text, ours.replace("Last common", "Last incoming"));
  assert.equal(merged.conflicts.length, 1);
  const { start, end, base: original, incoming } = merged.conflicts[0];
  assert.equal(merged.text.slice(start, end), "local");
  assert.equal(original, "common");
  assert.equal(incoming, "incoming");
});

test("coalesces identical replacements and handles incompatible insertions and deletions", () => {
  const base = "begin\nretain old content\nend\n";
  const edit = base.replace("old", "new");
  assert.deepEqual(mergeSources(base, edit, edit).conflicts, []);
  assert.equal(mergeSources(base, edit, edit).text, edit);
  const ours = "begin\nend\n";
  const deletion = mergeSources(base, ours, edit);
  assert.equal(deletion.text, ours);
  assert.deepEqual(deletion.conflicts, [{
    start: 6, end: 6, base: "retain old content\n", incoming: "retain new content\n",
  }]);

  const insertion = mergeSources(base, "local\n" + base, "remote\n" + base);
  assert.equal(insertion.text, "local\n" + base);
  assert.deepEqual(insertion.conflicts, [{ start: 0, end: 6, base: "", incoming: "remote\n" }]);
  assert.deepEqual(mergeSources(base, "same\n" + base, "same\n" + base).conflicts, []);
});

test("a pasted LF copy preserves a CRLF base, including the missing final newline", () => {
  const base = "begin\r\nred & blue\r\nend";
  assert.deepEqual(mergeSources(base, base, base.replaceAll("\r\n", "\n")).changes, []);
  const result = mergeSources(base, base.replace("red", "green"), "begin\nred & orange\nend");
  assert.equal(result.text, "begin\r\ngreen & orange\r\nend");
  assert.deepEqual(result.conflicts, []);
});

test("conflict positions follow later editing and widen safely when an edit spans a boundary", () => {
  const before = "a green model with limits";
  const conflict = { id: "conflict", start: 2, end: 7, base: "blue", incoming: "amber" };
  const after = "A new green model with limits";
  const [shifted] = rebaseSourceConflicts([conflict], before, after);
  assert.equal(after.slice(shifted.start, shifted.end), "green");
  assert.ok(!shifted.manual);
  const [widened] = moveSourceConflicts([shifted], [{ start: 2, end: 11, text: "different" }]);
  assert.equal(widened.start, 2);
  assert.equal(widened.end, 11);
  assert.equal(widened.manual, true);
  const [deletion] = moveSourceConflicts([{ ...conflict, end: conflict.start }], [
    { start: 2, end: 2, text: "restored" },
  ]);
  assert.equal(deletion.end - deletion.start, "restored".length);
});

test("line merging keeps linked TeX delimiter edits together", () => {
  const base = "A B C\nAnother line\n";
  const ours = String.raw`\textbf{A} B C` + "\nAnother line\n";
  const theirs = String.raw`\textit{A B} C` + "\nAn independent line\n";
  const result = mergeSources(base, ours, theirs, { refineLines: false });
  assert.equal(result.text, ours, "An adjacent changed line remains in the conflict hunk");
  assert.equal(result.conflicts.length, 1);
  assert.equal(result.conflicts[0].incoming, theirs);
});

test("marks only the current conflicting text across LaTeX formatting and revision colors", () => {
  const { document, window } = parseHTML("<html><body></body></html>");
  globalThis.Node = window.Node;
  const root = document.createElement("div");
  const ctx = { cites: {}, refs: {} };
  const value = String.raw`green, then \textbf{green & blue}.`;
  const start = value.lastIndexOf("green");
  const conflicts = [{ start, end: start + "green".length }];
  root.innerHTML = renderRevision(value, value, "paragraph", ctx, undefined, false, undefined, conflicts);
  assert.deepEqual([...root.querySelectorAll("mark")].map(node => node.textContent), ["green"]);
  assert.equal(serialize(root), value.replace("&", String.raw`\&`));
  root.innerHTML = renderRevision(value, value.replace("{green", "{amber"), "paragraph", ctx, undefined, true, undefined, conflicts);
  assert.equal(root.querySelector("ins mark")?.textContent, "green");
  assert.equal(root.querySelector("del mark"), null);
});
