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
  source = source.replace(/(\bfrom\s*|\bimport\s*)(['"])([^'"\n]+)\2/g, (_, prefix, quote, specifier) => prefix + JSON.stringify(
    specifier.startsWith('.') ? moduleUrl(path.resolve(path.dirname(filename), specifier + (path.extname(specifier) ? '' : '.ts'))) : import.meta.resolve(specifier),
  ));
  const url = 'data:text/javascript;base64,' + Buffer.from(source).toString('base64');
  modules.set(filename, url);
  return url;
}
const { parseManuscript, enrichManuscript } = await import(moduleUrl('lib/manuscript.ts'));
const { applySource, liveSource } = await import(moduleUrl('lib/source-edit.ts'));
const { comparisonRows, savedComparison, isComparisonChanged } = await import(moduleUrl('lib/version-comparison.ts'));
const { navigationStatuses } = await import(moduleUrl('lib/section-navigation.ts'));
const { editContent } = await import(moduleUrl('lib/content-state.ts'));
const { recoverParagraphPartitions } = await import(moduleUrl('lib/source-partitions.ts'));

const first = 'The sensor samples twelve intervals. Each interval has a fixed width.';
const second = 'Independent measurements confirm the result. The reported values remain stable across all intervals.';
const translated = '传感器采样十二个区间，每个区间宽度固定。\n\n独立测量证实了结果，各区间的数值保持稳定。';
const source = String.raw`\documentclass{article}
\title{Partition specimen}\begin{document}\maketitle
\section{Measurements}
${first + ' '}

${second}

A separate paragraph is independently translated.
\begin{table}\caption{Values}\begin{tabular}{cc}Item & Value \\ A & 1\end{tabular}\end{table}
\end{document}`;

function fixture() {
  const paper = parseManuscript(source, 'measurements.tex');
  const a = paper.blocks.find(block => block.en === first), b = paper.blocks.find(block => block.en === second);
  // Existing imports and inline edits may retain several source paragraphs in
  // one editing unit, with one translation and one set of annotation anchors.
  const owner = { ...a, end: b.end, en: source.slice(a.start, b.end), zh: translated };
  paper.blocks.splice(paper.blocks.indexOf(a), 2, owner);
  const blocks = Object.fromEntries(paper.blocks.map(block => [block.id, { en: block.en, zh: block.zh || '独立译文。', sync: 'aligned' }]));
  const state = { manuscriptId: 'partition-specimen', sourceManuscript: paper, structureId: 'original', blocks, baseline: structuredClone(blocks), comments: [], checkpoint: { id: 'v1', label: 'Retained', createdAt: 'earlier' }, recentOps: [] };
  return { paper, state, owner };
}

let passed = 0;
{
  const { paper, state, owner } = fixture(), before = structuredClone(state);
  const updated = source.replace('A & 1', 'A & 2');
  applySource(state, paper, 'full', updated, 'Test');
  assert.equal(liveSource(state.sourceManuscript, state).text, updated);
  assert.equal(state.blocks[owner.id].en, before.blocks[owner.id].en, 'reparsing must retain every paragraph of the original editing unit');
  assert.equal(state.blocks[owner.id].zh, translated);
  assert.equal(state.blocks[owner.id].sync, 'aligned');
  assert.equal(state.sourceManuscript.blocks.length, paper.blocks.length);
  assert.deepEqual(comparisonRows(state.sourceManuscript, state).filter(isComparisonChanged).map(row => row.block.type), ['table']);
  passed++;
}

{
  const { paper, state, owner } = fixture();
  const selected = savedComparison({ id: 'v1', label: 'Retained', createdAt: 'earlier' }, paper, state);
  const updated = source.replace('twelve intervals', 'sixteen intervals').replace('A & 1', 'A & 3');
  applySource(state, paper, 'full', updated, 'Test');
  const row = comparisonRows(state.sourceManuscript, state, selected).find(row => row.block.id === owner.id);
  assert(row.content.en.startsWith('The sensor samples sixteen intervals.'));
  assert(row.content.en.endsWith(second));
  assert.equal(row.content.zh, translated);
  assert.equal(row.content.sync, 'en-updated', 'a true English change must still require translation review');
  assert.equal(row.baseline.en, source.slice(owner.start, owner.end));
  assert.equal(comparisonRows(state.sourceManuscript, state).filter(row => row.block.type === 'paragraph' && isComparisonChanged(row)).length, 1);
  applySource(state, state.sourceManuscript, 'full', source, 'Test');
  assert.equal(state.blocks[owner.id].sync, 'aligned', 'undo must restore alignment');
  assert.equal(comparisonRows(state.sourceManuscript, state).filter(isComparisonChanged).length, 0);
  passed++;
}

{
  const { paper, state, owner } = fixture();
  const replacement = 'Entirely replaced explanation with a different measurement protocol.';
  const updated = source.replace(first, replacement);
  applySource(state, paper, 'full', updated, 'Test');
  assert.equal(state.blocks[owner.id].en, source.slice(owner.start, owner.end).replace(first, replacement));
  assert.equal(state.blocks[owner.id].zh, translated);
  assert.equal(state.blocks[owner.id].sync, 'en-updated');
  passed++;
}

{
  const { paper, state, owner } = fixture();
  const unit = source.slice(owner.start, owner.end);
  const updated = source.replace(unit, '').replace('\\begin{table}', '\n' + unit + '\n\n\\begin{table}');
  applySource(state, paper, 'full', updated, 'Test');
  assert.equal(state.blocks[owner.id].en, unit, 'moved compound text keeps its stable identity');
  assert.equal(state.blocks[owner.id].zh, translated);
  assert.equal(liveSource(state.sourceManuscript, state).text, updated);
  passed++;
}

for (const insertion of ['before', 'after']) {
  const { paper, state, owner } = fixture();
  const extra = 'This genuinely new paragraph needs its own translation.';
  const originalUnit = source.slice(owner.start, owner.end);
  const updated = source.replace(originalUnit, insertion === 'before' ? extra + '\n\n' + originalUnit : originalUnit + '\n\n' + extra);
  applySource(state, paper, 'full', updated, 'Test');
  assert.equal(state.blocks[owner.id].en, originalUnit, insertion + ' boundary insertion must remain independent');
  const added = state.sourceManuscript.blocks.find(block => block.en === extra);
  assert(added && added.id !== owner.id);
  assert.equal(state.blocks[added.id].zh, '');
  assert.equal(liveSource(state.sourceManuscript, state).text, updated);
  passed++;
}

for (const insertion of ['before', 'after']) {
  const { paper, state, owner } = fixture();
  const originalUnit = source.slice(owner.start, owner.end), changedUnit = originalUnit.replace('twelve', 'sixteen');
  const extra = 'This genuinely new paragraph needs its own translation.';
  const updated = source.replace(originalUnit, insertion === 'before' ? extra + '\n\n' + changedUnit : changedUnit + '\n\n' + extra);
  applySource(state, paper, 'full', updated, 'Test');
  assert.equal(state.blocks[owner.id].en, changedUnit, insertion + ' insertion must not be absorbed into the edited unit');
  assert(state.sourceManuscript.blocks.some(block => block.en === extra && block.id !== owner.id));
  assert.equal(state.blocks[owner.id].zh, translated);
  passed++;
}

{
  const { paper, state, owner } = fixture();
  editContent(state.blocks[owner.id], state.baseline[owner.id], 'en', state.blocks[owner.id].en.replace('twelve', 'twenty'));
  const updated = liveSource(paper, state).text.replace('A & 1', 'A & 4');
  applySource(state, paper, 'full', updated, 'Test');
  assert(state.blocks[owner.id].en.includes('twenty'));
  assert(state.blocks[owner.id].en.includes(second));
  assert.equal(state.blocks[owner.id].zh, translated);
  assert.equal(liveSource(state.sourceManuscript, state).text, updated);
  passed++;
}

function brokenFixture() {
  const { state, owner } = fixture(), paper = parseManuscript(source, 'measurements.tex');
  const firstPart = paper.blocks.find(block => block.en === first), lastPart = paper.blocks.find(block => block.en === second);
  const oldId = owner.id;
  firstPart.id = 'extracted-new-id'; lastPart.id = oldId;
  state.blocks[firstPart.id] = { en: first, zh: '', sync: 'en-updated' };
  state.baseline[firstPart.id] = { en: '', zh: '', sync: 'en-updated' };
  state.blocks[oldId] = { ...state.blocks[oldId], en: second, sync: 'en-updated', alignment: { en: owner.en, zh: translated } };
  const author = { userId: 'owner', username: 'Researcher', provider: 'ChatGPT', at: '2026-11-01' };
  state.baseline[oldId].changeTracking = { en: { runs: [{ id: 'retained-run', from: 0, length: owner.en.length, by: author }], deleted: [] } };
  state.sourceManuscript = paper;
  state.comments = [
    { id: 'first-note', blockId: firstPart.id, lang: 'en', quote: 'twelve intervals', start: first.indexOf('twelve'), end: first.indexOf('twelve') + 16, actor: 'Researcher', body: 'Check intervals.', createdAt: 'earlier' },
    { id: 'second-note', blockId: oldId, lang: 'zh', quote: '独立测量', actor: 'Researcher', body: 'Checked.', createdAt: 'earlier', resolvedAt: 'later', resolution: 'Confirmed.' },
  ];
  return { paper, state, owner, firstPart, lastPart, author };
}

{
  const { paper, state, owner, firstPart, author } = brokenFixture();
  const rawSource = liveSource(paper, state).text, retained = structuredClone(state.baseline[owner.id]);
  const originalComments = structuredClone(state.comments);
  assert(comparisonRows(paper, state).filter(isComparisonChanged).length >= 2, 'fixture must reproduce the false insertion/deletion');
  assert.deepEqual(recoverParagraphPartitions(paper, state), [owner.id]);
  assert.equal(state.blocks[owner.id].en, retained.en);
  assert.equal(state.blocks[owner.id].zh, translated);
  assert.equal(state.blocks[owner.id].sync, 'aligned');
  assert.deepEqual(state.baseline[owner.id], retained);
  assert(!state.blocks[firstPart.id]);
  assert.equal(liveSource(paper, state).text, rawSource, 'recovery cannot rewrite the manuscript');
  assert.deepEqual(state.blocks[owner.id].changeTracking.en.runs[0].by, author, 'retained authorship must survive');
  assert.equal(state.comments[0].blockId, owner.id);
  assert.equal(state.comments[0].anchorSource, first);
  assert.equal(state.comments[0].start, originalComments[0].start);
  assert.deepEqual(state.comments[1], originalComments[1]);
  assert.equal(comparisonRows(paper, state).filter(isComparisonChanged).length, 0);
  assert.equal(navigationStatuses(paper, state, comparisonRows(paper, state)).blocks[owner.id]?.untranslated || 0, 0);
  const once = JSON.stringify(state);
  assert.deepEqual(recoverParagraphPartitions(paper, state), []);
  assert.equal(JSON.stringify(state), once, 'repeated reads are stable');
  applySource(state, paper, 'full', rawSource.replace('A & 1', 'A & 8'), 'Test');
  assert.equal(state.blocks[owner.id].en, retained.en, 'later source edits cannot recreate the false split');
  passed++;
}

for (const reason of ['different-text', 'independent-baseline', 'own-translation', 'different-chapter', 'environment']) {
  const { paper, state, firstPart, lastPart } = brokenFixture();
  if (reason === 'different-text') state.blocks[firstPart.id].en += ' Truly new content.';
  if (reason === 'independent-baseline') state.baseline[firstPart.id].en = first;
  if (reason === 'own-translation') state.blocks[firstPart.id].zh = '这段已有自己的译文。';
  if (reason === 'different-chapter') firstPart.chapter = 'another-section';
  if (reason === 'environment') {
    const at = paper.blocks.indexOf(lastPart);
    paper.blocks.splice(at, 0, { id: 'math', type: 'math', chapter: lastPart.chapter, en: 'x=1', zh: '', start: lastPart.start - 1, end: lastPart.start });
  }
  const before = JSON.stringify(state);
  assert.deepEqual(recoverParagraphPartitions(paper, state), [], reason + ' is insufficient evidence to regroup');
  assert.equal(JSON.stringify(state), before);
  passed++;
}

{
  const { paper, state, owner } = fixture();
  const updated = source.replace(second, '\\subsection{Independent heading}\n' + second);
  applySource(state, paper, 'full', updated, 'Test');
  assert(state.sourceManuscript.blocks.some(block => block.type === 'subsection' && block.en === 'Independent heading'));
  assert(state.sourceManuscript.blocks.filter(block => block.type === 'paragraph').every(block => !block.en.includes('\\subsection')));
  assert.equal(liveSource(state.sourceManuscript, state).text, updated);
  passed++;
}

// Optionally supply a snapshot and its initial manuscript as file arguments.
// Snapshots with self-contained versions only need the first argument.
if (process.argv[2]) {
  const snapshot = JSON.parse(fs.readFileSync(process.argv[2], 'utf8'));
  const state = structuredClone(snapshot.state), paper = enrichManuscript(state.sourceManuscript);
  state.sourceManuscript = paper;
  const sourceBefore = liveSource(paper, state).text, baselineBefore = state.sourceBaseline?.tex;
  const translationsBefore = Object.values(state.blocks).filter(value => value.zh).map(value => value.zh).sort();
  const changedBefore = comparisonRows(paper, state).filter(isComparisonChanged).length;
  const recovered = recoverParagraphPartitions(paper, state);
  assert(recovered.length > 0, 'snapshot must contain a recoverable partition error');
  assert.equal(liveSource(paper, state).text, sourceBefore);
  assert.equal(state.sourceBaseline?.tex, baselineBefore);
  assert.deepEqual(Object.values(state.blocks).filter(value => value.zh).map(value => value.zh).sort(), translationsBefore);
  for (const id of recovered) {
    assert(state.blocks[id].zh);
    assert.equal(state.blocks[id].en, state.baseline[id].en);
    assert.equal(state.blocks[id].sync, state.baseline[id].sync);
  }
  for (const version of snapshot.versions || []) {
    const previous = structuredClone(version.state);
    const initial = process.argv[3];
    assert(previous.sourceManuscript || initial, 'Supply the initial manuscript file for versions without embedded source');
    const previousPaper = enrichManuscript(previous.sourceManuscript || JSON.parse(fs.readFileSync(initial, 'utf8')));
    recoverParagraphPartitions(previousPaper, previous);
    const selected = savedComparison({ id: version.id, label: 'Earlier', createdAt: 'earlier' }, previousPaper, previous);
    const rows = comparisonRows(paper, state, selected);
    for (const id of recovered) {
      const row = rows.find(row => row.block.id === id);
      assert.equal(row.baseline.en, previous.blocks[id].en);
      assert.equal(row.content.en, state.blocks[id].en);
      assert(!row.removed);
    }
  }
  console.log(JSON.stringify({ snapshotRevision: snapshot.revision, recoveredBlocks: recovered, changedBefore, changedAfter: comparisonRows(paper, state).filter(isComparisonChanged).length, sourceIdentical: true, translationsIdentical: true, historicalComparison: true }));
}

console.log(JSON.stringify({ passed, stableParagraphPartitions: true, legacyRecovery: true, sourcePreserved: true, realInsertionsRetained: true, authorsAndAnnotationsPreserved: true }));

export { fixture as compoundFixture, brokenFixture as splitFixture };
