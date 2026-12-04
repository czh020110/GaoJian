import test from "node:test";
import assert from "node:assert/strict";
import { applyTextPatches, PatchError } from "../lib/patch.ts";
import { commentOrigin } from "../lib/comments.ts";

const content = (en, zh = "中文段落") => ({ en, zh, sync: "aligned" });
const patch = (old_text, new_text, block_id = "a", language = "en") => ({ block_id, language, old_text, new_text });

test("partial patches preserve untouched LaTeX and apply original offsets", () => {
  const blocks = { a: content("Before $x^2$\nAlpha and Beta \\cite{ref} after.") };
  const original = structuredClone(blocks);
  const changed = applyTextPatches(blocks, [patch("Alpha", "Alpha plus"), patch("Beta", "")]);
  assert.equal(changed[0].value, "Before $x^2$\nAlpha plus and  \\cite{ref} after.");
  assert.deepEqual(blocks, original);
});

test("one operation supports different blocks, languages and Unicode", () => {
  const changes = applyTextPatches({ a: content("alpha"), b: content("beta", "中文公式 $x=1$。") }, [
    patch("alpha", "new alpha"), patch("中文公式", "更准确的公式", "b", "zh"),
  ]);
  assert.equal(changes[1].value, "更准确的公式 $x=1$。");
});

test("ambiguous and overlapping context is rejected", () => {
  for (const [source, edits] of [
    ["one one", [patch("one", "two")]],
    ["aaa", [patch("aa", "b")]],
    ["abcdef", [patch("abc", "x"), patch("cde", "y")]],
  ]) assert.throws(() => applyTextPatches({ a: content(source) }, edits), (error) => error instanceof PatchError && error.status === 409);
});

test("a failing range never mutates inputs or returns partial results", () => {
  const blocks = { a: content("first second"), b: content("untouched") };
  const original = structuredClone(blocks);
  assert.throws(() => applyTextPatches(blocks, [patch("first", "changed"), patch("missing", "x", "b")]));
  assert.deepEqual(blocks, original);
});

test("invalid input and output length limits are enforced", () => {
  const blocks = { a: content("x".repeat(159999) + "z") };
  for (const edits of [[], [patch("", "add")], [patch("z", "zz")], [patch("z", "a", "missing")]])
    assert.throws(() => applyTextPatches(blocks, edits), (error) => error instanceof PatchError && error.status === 400);
});

test("legacy annotation origins remain readable", () => {
  assert.equal(commentOrigin({ actor: "AI 协作者" }), "ai");
  assert.equal(commentOrigin({ actor: "本人" }), "human");
  assert.equal(commentOrigin({ actor: "AI 协作者", origin: "human" }), "human");
});


test("an empty block accepts one contextual insertion", () => {
  assert.equal(applyTextPatches({ a: content("") }, [patch("", "First line")])[0].value, "First line");
  assert.throws(() => applyTextPatches({ a: content("") }, [patch("", "A"), patch("", "B")]));
  assert.throws(() => applyTextPatches({}, [patch("x", "y", "toString")]));
});
