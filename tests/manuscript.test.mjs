import test from 'node:test';
import assert from 'node:assert/strict';
import { parseManuscript, enrichManuscript, currentChapters, documentLabels } from '../lib/manuscript.ts';
import { renderBlock } from '../lib/latex.ts';
import { manuscriptFixture } from './manuscript-fixture.mjs';

const source = String.raw`\documentclass{article}
\title{A source-driven study}\author{Jane Doe}
\renewcommand{\abstractname}{Overview}
\renewcommand{\refname}{Works cited}
\begin{document}\maketitle
\begin{abstract}An abstract with $x=1$.\end{abstract}
% \section{Ignored heading}
\section{Signal \textit{geometry}}
First paragraph.
\subsection{Nested heading}
Second paragraph.
\section*{Limitations and scope}
Third paragraph.
\bibliography{references}
\end{document}`;

test('imports derive source headings and leave every translation empty', () => {
  const paper = parseManuscript(source, 'study.tex');
  assert.deepEqual(paper.chapters.map(c => c.title), ['Overview', 'Signal geometry', 'Limitations and scope']);
  assert(paper.blocks.every(b => b.zh === ''));
  assert(paper.chapters.every(c => !Object.hasOwn(c, 'translation')));
  assert.deepEqual(documentLabels(source), { abstract: 'Overview', references: 'Works cited' });
  let position = 0, rebuilt = '';
  for (const block of paper.blocks) {
    assert(block.start >= position);
    rebuilt += source.slice(position, block.start) + block.en;
    position = block.end;
  }
  assert.equal(rebuilt + source.slice(position), source);
});

test('current outline follows English edits independently of translated headings', () => {
  const paper = parseManuscript(source, 'study.tex');
  const blocks = Object.fromEntries(paper.blocks.map(b => [b.id, { en: b.en, zh: '', sync: 'en-updated' }]));
  const heading = paper.blocks.find(b => b.type === 'section');
  blocks[heading.id] = { en: 'Updated source heading', zh: '这个译名不能用作目录', sync: 'aligned' };
  assert.equal(currentChapters(paper, { blocks })[1].title, 'Updated source heading');
  assert.equal(currentChapters(paper)[1].title, 'Signal geometry');
});

test('papers without abstracts use only their actual section structure', () => {
  const paper = parseManuscript(String.raw`\documentclass{article}
\title{No abstract}\author{Jane Doe}
\begin{document}\maketitle
\section{Evidence and uncertainty}
Body.
\end{document}`, 'different.tex');
  assert.deepEqual(paper.chapters.map(c => c.title), ['Evidence and uncertainty']);
  assert.equal(paper.chapters[0].id, 'sec1');
});

test('enrichment preserves existing translations, identities and source', () => {
  const seed = manuscriptFixture();
  const paper = enrichManuscript(seed);
  assert.equal(paper.original, seed.original);
  for (const old of seed.blocks) assert.deepEqual(paper.blocks.find(b => b.id === old.id), old);
});

test('empty translated objects render no phantom labels or formulas', () => {
  for (const type of ['paragraph', 'section', 'math', 'figure', 'table'])
    assert.equal(renderBlock('', type, { cites: {}, refs: {}, bibliography: {} }, 3), '');
});

test('legacy block indexes recover prose on both sides of display equations', () => {
  const source = String.raw`\documentclass{article}
\title{Signal study}
\begin{document}\maketitle
\section{Signal model}\label{sec:signal}
The signal at pixel $x$ has real and imaginary components. Its polar form is
\begin{equation}S(x)=A(x)e^{j\phi(x)}\label{eq:signal}\end{equation}
where $A(x)=|S(x)|$ denotes amplitude. The wrapped phase is
\begin{equation}\phi(x)=\arg S(x)\end{equation}
with principal values in $(-\pi,\pi]$.
\end{document}`;
  const complete = parseManuscript(source, 'signal.tex');
  const legacy = structuredClone(complete);
  delete legacy.textCoverageVersion;
  legacy.blocks = legacy.blocks.filter(block => block.type !== 'paragraph');
  for (const block of legacy.blocks) {
    block.chapter = 'legacy-method';
    block.zh = block.type === 'math' ? block.en : '保留译文';
  }
  const repaired = enrichManuscript(legacy);
  for (const old of legacy.blocks) assert.deepEqual(repaired.blocks.find(block => block.id === old.id), old);
  const prose = repaired.blocks.filter(block => block.type === 'paragraph');
  assert.equal(prose.length, 3);
  assert(prose[0].en.includes('Its polar form is'));
  assert(prose[1].en.startsWith('where'));
  assert(prose[2].en.startsWith('with principal values'));
  assert(prose.every(block => block.chapter === 'legacy-method' && block.zh === ''));
  assert.equal(repaired.blocks.length, new Set(repaired.blocks.map(block => block.id)).size);
  assert.deepEqual(enrichManuscript(repaired), repaired);
  let cursor=0, rebuilt='';
  for (const block of repaired.blocks) {
    assert(block.start >= cursor);
    rebuilt += source.slice(cursor,block.start) + block.en;
    cursor = block.end;
  }
  assert.equal(rebuilt + source.slice(cursor), source);
  assert.deepEqual(repaired.refs, legacy.refs);
});

test('legacy manuscript recovers every uncovered prose range without changing existing blocks', () => {
  const seed = manuscriptFixture();
  delete seed.textCoverageVersion;
  seed.blocks = seed.blocks.filter(block => !block.en.startsWith('where $x_i$'));
  const repaired = enrichManuscript(seed);
  const parsed = parseManuscript(seed.original, seed.filename, seed.bib);
  const prose = parsed.blocks.filter(block => block.type === 'paragraph' && block.en.replace(/\\label\s*\{[^}]*\}/g,'').trim());
  for (const block of prose) assert(repaired.blocks.some(existing => existing.start<=block.start && existing.end>=block.end),block.en.slice(0,100));
  for (const block of seed.blocks) assert.deepEqual(repaired.blocks.find(existing => existing.id===block.id),block);
  const added = repaired.blocks.filter(block => !seed.blocks.some(existing=>existing.id===block.id) && block.type==='paragraph');
  assert(added.length > 0);
  assert(added.every(block => block.zh === '' && block.en === seed.original.slice(block.start,block.end)));
});
