import test from 'node:test';
import assert from 'node:assert/strict';
import { parseHTML } from 'linkedom';
import { baselineCitations, currentCitations, currentReferences, parseManuscript } from '../lib/manuscript.ts';
import { inline, renderBlock, renderRevision, serialize } from '../lib/latex.ts';

const source = String.raw`\documentclass{article}
\begin{document}
\section{Model}
\begin{equation}u=a+jb\end{equation}
\begin{equation}v=|u|\label{eq:second}\end{equation}
See Eqs.~\eqref{eq:added} and~\eqref{eq:second}.
\end{document}`;
const { window, document } = parseHTML('<html><body></body></html>');
globalThis.Node = window.Node;

function fixture() {
  const paper = parseManuscript(source, 'references.tex');
  const equations = paper.blocks.filter(block => block.type === 'math');
  const state = { blocks: Object.fromEntries(paper.blocks.map(block => [block.id,
    { en: block.en, zh: '', sync: 'en-updated' }])) };
  return { paper, equations, state };
}

function referenceLinks(text, refs) {
  const root = document.createElement('div');
  root.innerHTML = inline(text, { cites: {}, refs });
  assert.equal(serialize(root), text);
  return [...root.querySelectorAll('.cross-ref')].map(link => ({
    text: link.textContent, target: link.dataset.target,
  }));
}

function citationFixture() {
  const paper = parseManuscript(String.raw`\documentclass{article}
\begin{document}
\section{Method}
Earlier work \cite{old}.

Later work \cite{tail}.
\end{document}`, 'citations.tex', String.raw`@article{old, title={Earlier work}, year={2020}}
@article{tail, title={Later work}, year={2021}}
@article{fresh, title={New work}, year={2022}}
@article{translation, title={Translation reference}, year={2023}}`);
  const first = paper.blocks.find(block => block.en.startsWith('Earlier'));
  const blocks = Object.fromEntries(paper.blocks.map(block => [block.id,
    { en: block.en, zh: block.zh, sync: 'aligned' }]));
  return { paper, first, blocks };
}

test('newly used bibliography keys are numbered in the live draft across both languages', () => {
  const { paper, first, blocks } = citationFixture();
  blocks[first.id].en = String.raw`New work \cite{fresh,typo}. ` + first.en;
  blocks[first.id].zh = String.raw`中文文献 \cite{translation,fresh}。`;
  const cites = currentCitations(paper, { blocks });
  assert.deepEqual(cites, { fresh: 1, old: 2, tail: 3, translation: 4 });
  assert.deepEqual(paper.cites, { old: 1, tail: 2 });
  const root = document.createElement('div');
  const context = { cites, refs: {}, bibliography: paper.bibliography };
  root.innerHTML = inline(blocks[first.id].en, context);
  assert.deepEqual([...root.querySelectorAll('.citation')].map(link => link.textContent), ['[1]', '[?]', '[2]']);
  assert.equal(root.querySelector('[data-cite="fresh"]').title, 'New work');
  assert.equal(serialize(root), blocks[first.id].en);
  root.innerHTML = inline(blocks[first.id].zh, context);
  assert.deepEqual([...root.querySelectorAll('.citation')].map(link => link.textContent), ['[4]', '[1]']);
});

test('a retained draft has its own citation numbering and deleted text uses its comparison bibliography', () => {
  const { paper, first, blocks } = citationFixture();
  const before = {
    baseline: structuredClone(blocks),
    sourceBaseline: { tex: paper.original, bib: paper.bib.replace('Earlier work', 'Archived title') },
  };
  const saved = { blocks: structuredClone(blocks) };
  saved.blocks[first.id].en = String.raw`New work \cite{fresh}.`;
  const root = document.createElement('div');
  root.innerHTML = renderRevision(saved.blocks[first.id].en, before.baseline[first.id].en, 'paragraph', {
    cites: currentCitations(paper, saved), refs: {}, bibliography: paper.bibliography,
    baselineCitations: baselineCitations(paper, before),
  });
  assert.equal(root.querySelector('del [data-cite="old"]').textContent, '[1]');
  assert.equal(root.querySelector('del [data-cite="old"]').title, 'Archived title');
  assert.equal(root.querySelector('ins [data-cite="fresh"]').textContent, '[1]');
  assert.deepEqual(currentCitations(paper, { blocks }), { old: 1, tail: 2 });
  assert.deepEqual(currentCitations(paper, saved), { fresh: 1, tail: 2 });
});

test('adding a bibliography entry resolves an existing draft citation and keeps comments out of the index', () => {
  const { paper, first, blocks } = citationFixture();
  blocks[first.id].en += String.raw`
% \cite{translation}
Escaped \\cite{translation}. With a reference \cite{missing}.`;
  assert.deepEqual(currentCitations(paper, { blocks }), { old: 1, tail: 2 });
  const updated = { ...paper, bibliography: { ...paper.bibliography, missing: { title: 'Available now' } } };
  assert.deepEqual(currentCitations(updated, { blocks }), { old: 1, missing: 2, tail: 3 });
});

test('a label added by a block edit resolves without reimporting or editing the referring paragraph', () => {
  const { paper, equations, state } = fixture();
  const paragraph = paper.blocks.find(block => block.en.startsWith('See Eqs.'));
  assert.equal(paper.refs['eq:added'], undefined);
  state.blocks[equations[0].id].en = equations[0].en.replace(
    '\\end{equation}', '\\label{eq:added}\\end{equation}');
  const refs = currentReferences(paper, state);
  assert.deepEqual(referenceLinks(paragraph.en, refs), [
    { text: '(1)', target: equations[0].id },
    { text: '(2)', target: equations[1].id },
  ]);
  assert.equal(paper.refs['eq:added'], undefined, 'The import index remains immutable');
  assert.equal(state.blocks[paragraph.id].en, paragraph.en);
});

test('renaming, removing and reverting labels use the current English source', () => {
  const { paper, equations, state } = fixture();
  const equation = equations[1];
  state.blocks[equation.id].en = equation.en.replace('eq:second', 'eq:renamed');
  state.blocks[equation.id].zh = equation.en + '\\label{eq:translation-only}';
  const renamed = currentReferences(paper, state);
  assert.equal(renamed['eq:second'], undefined);
  assert.equal(renamed['eq:translation-only'], undefined);
  assert.equal(renamed['eq:renamed'].number, 2);
  state.blocks[equation.id].en = '';
  assert.equal(Object.keys(currentReferences(paper, state)).length, 0);
  state.blocks[equation.id].en = equation.en;
  assert.deepEqual(currentReferences(paper, state), currentReferences(paper));
});

test('imports and live edits accept spaced labels while ignoring comments and escaped text', () => {
  const { paper, equations, state } = fixture();
  state.blocks[equations[0].id].en = String.raw`\begin{equation}
u=a+jb
% \label{eq:comment}
\label {eq:spaced}
\end{equation}`;
  const paragraph = paper.blocks.find(block => block.en.startsWith('See Eqs.'));
  state.blocks[paragraph.id].en = String.raw`Escaped text \\label{eq:literal}.`;
  const refs = currentReferences(paper, state);
  assert.equal(refs['eq:spaced'].number, 1);
  assert.equal(refs['eq:comment'], undefined);
  assert.equal(refs['eq:literal'], undefined);
  const imported = parseManuscript(source.replace(
    equations[0].en, state.blocks[equations[0].id].en), 'spaced.tex');
  assert.equal(imported.refs['eq:spaced'].number, 1);
  assert.equal(imported.refs['eq:comment'], undefined);
});

test('retained versions resolve their own edited labels independently of the live draft', () => {
  const { paper, equations, state } = fixture();
  state.blocks[equations[0].id].en = equations[0].en.replace(
    '\\end{equation}', '\\label{eq:retained}\\end{equation}');
  const retained = structuredClone(state);
  state.blocks[equations[0].id].en = state.blocks[equations[0].id].en.replace(
    'eq:retained', 'eq:current');
  assert.equal(currentReferences(paper, state)['eq:retained'], undefined);
  assert.equal(currentReferences(paper, retained)['eq:current'], undefined);
  assert.deepEqual(referenceLinks(String.raw`\eqref{eq:retained}`, currentReferences(paper, retained)), [
    { text: '(1)', target: equations[0].id },
  ]);
});

test('figure and table labels keep their object numbers and navigation targets after edits', () => {
  const paper = parseManuscript(String.raw`\documentclass{article}
\begin{document}\section{Results}
\begin{figure}\caption{First figure}\label{fig:old}\end{figure}
\begin{table}\caption{First table}\label{tab:old}\end{table}
\end{document}`, 'objects.tex');
  const state = { blocks: Object.fromEntries(paper.blocks.map(block => [block.id,
    { en: block.en.replace(/:old/g, ':new'), zh: '', sync: 'en-updated' }])) };
  const refs = currentReferences(paper, state);
  for (const [key, type] of [['fig:new', 'figure'], ['tab:new', 'table']]) {
    assert.equal(refs[key].type, type);
    assert.equal(refs[key].number, 1);
    assert.equal(refs[key].block, paper.blocks.find(block => block.type === type).id);
  }
  assert.equal(refs['fig:old'], undefined);
  assert.equal(refs['tab:old'], undefined);
});

test('two aligned definitions share one display number and preserve editable LaTeX', () => {
  const value = String.raw`\begin{equation}
\begin{aligned}
A(x,y) &= |S(x,y)|, \\
\phi(x,y) &= \angle S(x,y) = \mathrm{arctan2}(Q(x,y), I(x,y)).
\end{aligned}
\label{eq:phase_angle}
\end{equation}`;
  const root = document.createElement('div');
  root.innerHTML = renderBlock(value, 'math', { cites: {}, refs: {} }, 2);
  assert.equal(root.querySelectorAll('.katex-error,.math-error').length, 0);
  assert.equal(root.querySelectorAll('.equation-number').length, 1);
  assert.equal(root.querySelector('.equation-number').textContent, '(2)');
  assert.equal(serialize(root), value);
});
