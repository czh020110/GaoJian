import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import ts from 'typescript';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { parseHTML } from 'linkedom';

const modules = new Map();
function moduleUrl(filename) {
  filename = path.resolve(filename);
  if (modules.has(filename)) return modules.get(filename);
  let source = ts.transpileModule(fs.readFileSync(filename, 'utf8'), {
    compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ESNext, jsx: ts.JsxEmit.ReactJSX },
    fileName: filename,
  }).outputText;
  source = source.replace(/(\bfrom\s*|\bimport\s*)(['"])([^'"\n]+)\2/g, (_, prefix, quote, specifier) => {
    let resolved;
    if (specifier.startsWith('.')) {
      const base = path.resolve(path.dirname(filename), specifier);
      const target = [base, base + '.ts', base + '.tsx'].find(name => fs.existsSync(name));
      assert(target, specifier);
      resolved = moduleUrl(target);
    } else resolved = import.meta.resolve(specifier);
    return prefix + JSON.stringify(resolved);
  });
  const url = 'data:text/javascript;base64,' + Buffer.from(source).toString('base64');
  modules.set(filename, url);
  return url;
}

const { parseManuscript } = await import(moduleUrl('lib/manuscript.ts'));
const { computeVersionSummary, reviewRows } = await import(moduleUrl('lib/review-state.ts'));
const { editContent } = await import(moduleUrl('lib/content-state.ts'));
const { trackChanges } = await import(moduleUrl('lib/change-tracking.ts'));
const { comparisonChapters, revisionChangeCount } = (() => ({}))();
const { manuscriptOutline, navigationStatuses } = await import(moduleUrl('lib/section-navigation.ts'));
const { comparisonChapters: getChapters } = await import(moduleUrl('lib/version-comparison.ts'));
const { revisionChangeCount: countChanges, revisionChangeBreakdown } = await import(moduleUrl('lib/latex.ts'));
const { VersionAuthorStack } = await import(moduleUrl('app/identity.tsx'));
const { default: VersionReview } = await import(moduleUrl('app/version-review.tsx'));

const source = String.raw`\documentclass{article}
\title{History UI Specimen}\begin{document}\maketitle
\begin{abstract}
An abstract paragraph.
\end{abstract}
\section{Methods}
First paragraph with \label{lab:keep} kept text.
\subsection{Pipeline}
Pipeline description sentence.
\section{Results}
Table and math comparison.
\begin{equation}a=1\end{equation}
\end{document}`;

const paper = parseManuscript(source, 'main.tex');
const baseBlocks = Object.fromEntries(paper.blocks.map(b => [b.id, { en: b.en, zh: '译文', sync: 'aligned' }]));
let state = {
  manuscriptId: 'spec',
  blocks: structuredClone(baseBlocks),
  baseline: structuredClone(baseBlocks),
  comments: [],
  checkpoint: { id: 'v2', label: 'V2 Review', createdAt: '2026-11-16T06:00:00Z' },
  recentOps: [],
  reviewBase: { mode: 'captured', checkpoint: { id: 'v1', label: 'V1', createdAt: '2026-11-15T00:00:00Z' } },
};

const abstractBlock = paper.blocks.find(b => b.chapter === 'abstract' && b.type === 'paragraph');
const methodPara = paper.blocks.find(b => b.en.includes('First paragraph'));
const pipePara = paper.blocks.find(b => b.en.includes('Pipeline description'));
const eqBlock = paper.blocks.find(b => b.type === 'math');

// Invisible label edit must count 0 and attribute 0 changes.
state.blocks[methodPara.id].en = '\\label{extra}\n' + state.blocks[methodPara.id].en;
assert.deepEqual(revisionChangeBreakdown(state.baseline[methodPara.id].en, state.blocks[methodPara.id].en, methodPara.type), { total: 0, human: 0, ai: 0, authors: [] });

// Apply a human edit and an AI edit in separate runs so both appear cleanly.
const nextHuman = structuredClone(state);
nextHuman.blocks[methodPara.id].en = '\\label{extra}\nSecond paragraph with \\label{lab:keep} kept text.';
trackChanges(state, nextHuman, { userId: '1', username: 'Alice', origin: 'human' }, '2026-11-16T01:00:00Z', 'op1');
state = nextHuman;

const nextAi = structuredClone(state);
nextAi.blocks[eqBlock.id].en = '\\begin{equation}a=2\\end{equation}';
nextAi.blocks[pipePara.id].zh = '流水线详细描述句子。';
trackChanges(state, nextAi, { userId: '1', username: 'Alice', origin: 'ai', provider: 'Gemini' }, '2026-11-16T02:00:00Z', 'op2');
state = nextAi;

state.comments = [
  { id: 'c-human-resolved', blockId: abstractBlock.id, lang: 'en', quote: 'abstract', body: 'Check', actor: '本人', origin: 'human', createdAt: 't1', resolvedAt: 't2', resolvedBy: 'AI · Bob', resolvedByIdentity: { userId: '2', username: 'Bob', origin: 'ai', provider: 'GLM' } },
  { id: 'c-ai-resolved', blockId: pipePara.id, lang: 'en', quote: 'Pipeline', body: 'Refine', actor: 'AI', origin: 'ai', authorUserId: '1', modelProvider: 'Gemini', createdAt: 't1', resolvedAt: 't2', resolvedBy: 'Bob', resolvedByIdentity: { userId: '2', username: 'Bob', origin: 'human' } },
  { id: 'c-legacy-ai', blockId: methodPara.id, lang: 'en', quote: 'kept', body: 'Legacy AI note', actor: 'AI · czh', createdAt: 't1', resolvedAt: 't2', resolvedBy: 'AI · czh' },
  { id: 'c-open-human', blockId: methodPara.id, lang: 'en', quote: 'paragraph', body: 'Open', actor: 'Alice', origin: 'human', authorUserId: '1', createdAt: 't3' },
  { id: 'c-archived-earlier', blockId: methodPara.id, lang: 'en', quote: 'kept', body: 'Old', actor: 'Alice', origin: 'human', createdAt: 't0', resolvedAt: 't0', archivedIn: 'v1' },
  { id: 'c-deleted', blockId: methodPara.id, lang: 'en', quote: 'kept', body: 'Deleted', actor: 'Alice', origin: 'human', createdAt: 't0', resolvedAt: 't0', deletedAt: 't1' },
];

const summary = computeVersionSummary(paper, state);
assert.equal(summary.resolvedHuman, 1, 'only active/round human-created resolved annotations count');
assert.equal(summary.resolvedAi, 2, 'AI-created resolved annotations include legacy AI · czh');
assert.equal(summary.openHuman, 1);
assert.equal(summary.openAi, 0);
assert.equal(summary.changesHuman, 1);
assert.equal(summary.changesAi, 2);
assert.equal(summary.changedBlocks, 3);
assert.equal(summary.changesAvailable, true);

// Contributor stack order: all humans strictly before all AI providers, legacy AI deduplicated.
const firstAiIndex = summary.contributors.findIndex(c => c.origin === 'ai');
assert(firstAiIndex > 0, 'human contributors must precede AI contributors');
assert(summary.contributors.slice(0, firstAiIndex).every(c => c.origin === 'human'));
assert(summary.contributors.slice(firstAiIndex).every(c => c.origin === 'ai'));
assert.deepEqual(
  summary.contributors.filter(c => c.origin === 'human').map(c => c.userId || c.username),
  ['1', '2'],
  'legacy 本人 (userId 1) and Bob (userId 2) deduplicate cleanly',
);
assert.deepEqual(
  summary.contributors.filter(c => c.origin === 'ai').map(c => c.provider || 'AI'),
  ['GLM', 'Gemini', 'AI'],
  'duplicate provider-less AI entries deduplicate into one generic AI avatar',
);

// Unavailable baseline never fabricates diff changes.
const unavailableSummary = computeVersionSummary(paper, { ...state, reviewBase: { mode: 'unavailable' } });
assert.equal(unavailableSummary.changesAvailable, false);
assert.equal(unavailableSummary.changesHuman, 0);
assert.equal(unavailableSummary.changesAi, 0);

// SSR check for VersionAuthorStack order: human avatars precede AI avatars.
const people = [
  { id: '1', username: 'Alice', avatarVersion: 'v1' },
  { id: '2', username: 'Bob', avatarVersion: null },
];
const stackMarkup = renderToStaticMarkup(createElement(VersionAuthorStack, { contributors: summary.contributors, participants: people, workspaceId: 'spec' }));
const stackDoc = parseHTML(stackMarkup).document;
const wrappers = [...stackDoc.querySelectorAll('.version-author-avatar')];
const avatars = wrappers.map(wrapper => wrapper.querySelector('span'));
assert.equal(avatars.length, 5);
assert(avatars[0].classList.contains('identity-avatar') && avatars[1].classList.contains('identity-avatar'));
assert(avatars[2].classList.contains('ai-avatar') && avatars[3].classList.contains('ai-avatar') && avatars[4].classList.contains('ai-avatar'));
assert.equal(wrappers[0].getAttribute('data-contributor-name'), 'Alice');
assert.equal(wrappers[1].getAttribute('data-contributor-name'), 'Bob');
assert.equal(wrappers[2].getAttribute('data-contributor-name'), 'GLM');
assert.equal(wrappers[3].getAttribute('data-contributor-name'), 'Gemini');
assert.equal(wrappers[4].getAttribute('data-contributor-name'), 'AI');

// Manuscript outline + VersionReview SSR check: left SectionNavigation ruler & status dots & lazy closed SourceComparison.
const rRows = reviewRows(paper, state);
const visIds = new Set(rRows.map(r => r.block.id));
const chaps = getChapters(paper, state, rRows);
const outline = manuscriptOutline(paper, rRows, chaps, visIds, undefined, 'history-row-');
assert(outline.some(e => e.id === 'ch-abstract' && e.kind === 'chapter' && e.blockId === undefined), 'synthetic abstract mark must not carry blockId');
assert(outline.some(e => e.id.startsWith('ch-sec') && e.kind === 'chapter' && e.blockId), 'real sections bind blockId for dots');
assert(outline.every(e => e.targetId.startsWith('history-row-')));

const reviewHtml = renderToStaticMarkup(createElement(VersionReview, {
  state,
  paper,
  ctx: { cites: {}, refs: {} },
  showComments: true,
  participants: people,
  workspaceId: 'spec',
}));
const reviewDoc = parseHTML(reviewHtml).document;
assert(reviewDoc.querySelector('.history-document-stage.has-section-navigation'), 'VersionReview renders left section ruler stage');
assert(reviewDoc.querySelectorAll('.history-document-stage .section-tick').length === outline.length);
assert(reviewDoc.querySelector(`#history-row-${pipePara.id}`), 'history rows carry unique history-row anchors');
assert(reviewDoc.querySelector(`[data-block-id="${methodPara.id}"] .status-human`), 'open human comment dot shows on history ruler');
assert(reviewDoc.querySelector(`[data-block-id="${methodPara.id}"] .status-modified`), 'modified dot shows on history ruler');
assert(!reviewDoc.querySelector('.history-source pre'), 'collapsed SourceComparison must not pre-render diff pre block');

console.log(JSON.stringify({
  passed: true,
  outlineTicks: outline.length,
  summary,
  avatarCount: avatars.length,
}));
