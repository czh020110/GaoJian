import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import ts from 'typescript';

const modules = new Map();
function moduleUrl(filename) {
  filename = path.resolve(filename);
  if (modules.has(filename)) return modules.get(filename);
  let source = ts.transpileModule(fs.readFileSync(filename, 'utf8'), {
    compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ESNext },
  }).outputText;
  source = source.replace(/(\bfrom\s*|\bimport\s*)(['"])([^'"\n]+)\2/g, (_, prefix, quote, specifier) =>
    prefix + JSON.stringify(specifier.startsWith('.')
      ? moduleUrl(path.resolve(path.dirname(filename), specifier + (path.extname(specifier) ? '' : '.ts')))
      : import.meta.resolve(specifier)));
  const url = 'data:text/javascript;base64,' + Buffer.from(source).toString('base64');
  modules.set(filename, url);
  return url;
}
const { parseManuscript } = await import(moduleUrl('lib/manuscript.ts'));
const { blockDisplayNumbers, formatBlockNumber } = await import(moduleUrl('lib/block-numbering.ts'));
const { comparisonRows, isCurrentReadingRow, savedComparison } = await import(moduleUrl('lib/version-comparison.ts'));
const { reviewRows } = await import(moduleUrl('lib/review-state.ts'));
const source = String.raw`\documentclass{article}
\title{Numbering specimen}\author{A. Researcher}
\begin{document}\maketitle
\begin{abstract}The first visible block.\end{abstract}
\begin{keywords}Geometry, signals\end{keywords}
\section{Methods}\label{sec:methods}

First prose paragraph.
\begin{equation}x=1\end{equation}
\subsection{Measurements}
Second prose paragraph.
\section{Discussion}\label{sec:discussion}

Final prose paragraph.
\end{document}`;
const paper = parseManuscript(source, 'specimen.tex');
// Stable IDs can be legacy numbers, source offsets or UUIDs, in any order.
paper.blocks.forEach((block, index) => block.id = index % 2 ? 'src-opaque-' + index : 'b' + (900 - index));
const blocks = Object.fromEntries(paper.blocks.map(block => [block.id, { en: block.en, zh: '', sync: 'en-updated' }]));
const state = { manuscriptId:'specimen', blocks, baseline:structuredClone(blocks), comments:[], recentOps:[], checkpoint:{id:'v1',label:'Earlier',createdAt:'earlier'} };
const before = JSON.stringify({paper,state});
const numbers = blockDisplayNumbers(paper, state);
const body = paper.blocks.filter(block => numbers.has(block.id));
assert.equal(body[0].en, 'The first visible block.');
assert.equal(formatBlockNumber(numbers.get(body[0].id)), '01');
assert.deepEqual([...numbers.values()], body.map((_, index) => index + 1));
assert(paper.blocks.some(block => block.type === 'author'));
assert(paper.blocks.some(block => block.type === 'metadata'));
assert(paper.blocks.filter(block => ['title','author','metadata'].includes(block.type)).every(block => !numbers.has(block.id)));
assert(body.some(block => block.type === 'math'));
assert(body.some(block => block.type === 'keywords'));
assert(body.some(block => block.type === 'section'));
assert.equal(formatBlockNumber(100), '100');
assert.equal(formatBlockNumber(undefined), undefined);
assert.deepEqual([...blockDisplayNumbers(paper)], [...numbers]);

const final = body.at(-1);
const filtered = body.filter(block => block.chapter === final.chapter && block.en.includes('Final'));
assert.equal(filtered.length, 1);
assert.equal(numbers.get(filtered[0].id), body.length, 'a chapter or search must retain the full document number');

const next = structuredClone(paper), live = structuredClone(state);
const removed = body.find(block => block.en === 'First prose paragraph.');
next.blocks = next.blocks.filter(block => block.id !== removed.id);
live.removedBlocks = { [removed.id]:{block:removed,content:live.blocks[removed.id],baseline:live.baseline[removed.id]} };
const liveNumbers = blockDisplayNumbers(next, live);
assert(!liveNumbers.has(removed.id));
assert.equal(liveNumbers.get(final.id), numbers.get(final.id) - 1);
const selected = savedComparison({id:'v1',label:'Earlier',createdAt:'earlier'}, paper, state);
for (const baseline of [null, selected]) {
  const rows = comparisonRows(next, live, baseline);
  assert(rows.some(row => row.removed && row.block.id === removed.id));
  assert.equal(liveNumbers.get(rows.find(row => row.block.id === final.id).block.id), body.length - 1);
  assert.deepEqual([...blockDisplayNumbers(next, live)], [...liveNumbers]);
}
assert.equal(blockDisplayNumbers(paper, state).get(final.id), body.length, 'historical versions use their own source order');
const inserted = {...removed,id:'new-stable-id',en:'Inserted prose.'};
next.blocks.splice(next.blocks.findIndex(block => block.id === final.id), 0, inserted);
live.blocks[inserted.id] = {en:inserted.en,zh:'',sync:'en-updated'};
assert.equal(blockDisplayNumbers(next, live).get(final.id), body.length);
assert.equal(blockDisplayNumbers(next, live).get(inserted.id), body.length - 1);
const metadata = paper.blocks.find(block => block.type === 'metadata');
const translated = structuredClone(state);
translated.blocks[metadata.id].zh = 'Actual author-entered prose must remain visible.';
assert(blockDisplayNumbers(paper, translated).has(metadata.id));

// Clearing both languages leaves the original block IDs in the manuscript index.
const cleared = structuredClone(state);
const equation = body.find(block => block.type === 'math');
cleared.blocks[removed.id] = { en: '', zh: '', sync: 'en-updated' };
cleared.blocks[equation.id] = { en: '\n ', zh: '\u00a0', sync: 'en-updated' };
for (const rows of [comparisonRows(paper, cleared), reviewRows(paper, cleared)]) {
  for (const block of [removed, equation]) {
    const row = rows.find(row => row.block.id === block.id);
    assert.equal(row.baseline.en, block.en, 'keep the deletion in the version comparison');
    assert(!isCurrentReadingRow(row), 'hide a cleared block when the revisions are off');
    assert(!blockDisplayNumbers(paper, cleared).has(block.id));
  }
}
cleared.baseline = structuredClone(cleared.blocks);
const clearedNumbers = blockDisplayNumbers(paper, cleared);
for (const block of [removed, equation]) {
  assert(!clearedNumbers.has(block.id), 'an empty retained block must not occupy a reading number');
  assert(!comparisonRows(paper, cleared).some(row => row.block.id === block.id));
  assert(!reviewRows(paper, cleared).some(row => row.block.id === block.id));
  assert(comparisonRows(paper, cleared, selected).some(row => row.block.id === block.id && row.baseline.en));
}
assert.equal(clearedNumbers.get(final.id), body.length - 2);
assert(comparisonRows(paper, cleared, null, removed.id).some(row => row.block.id === removed.id), 'leave the active editor mounted while replacing its text');
cleared.blocks[removed.id].zh = '仅保留中文。';
assert(blockDisplayNumbers(paper, cleared).has(removed.id));
assert(isCurrentReadingRow(comparisonRows(paper, cleared).find(row => row.block.id === removed.id)));

assert.equal(JSON.stringify({paper,state}), before, 'numbering must not migrate IDs or modify manuscript state');
console.log(JSON.stringify({passed:7,continuousBodyNumbers:true,opaqueIdsPreserved:true,filterStable:true,comparisonStable:true,historicalNumbersIndependent:true,clearedBlocksHidden:true}));
