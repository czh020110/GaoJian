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
const { annotationHandler, annotationAttributions, withAnnotationModel } = await import(moduleUrl('lib/annotation-identity.ts'));
const { markComments, annotationText } = await import(moduleUrl('lib/annotation-dom.ts'));
const { ResolutionResult } = await import(moduleUrl('app/comment-resolution.tsx'));
const { AnnotationReplies } = await import(moduleUrl('app/annotation-replies.tsx'));
const { annotationReadKey, unreadAnnotations } = await import(moduleUrl('lib/annotation-reads.ts'));
const { CommentIdentity } = await import(moduleUrl('app/identity.tsx'));
const { document, window } = parseHTML('<html><body></body></html>');
globalThis.Node = window.Node;
const people = [{ id: 'alice', username: 'Alice', avatarVersion: '1' }, { id: 'bob', username: 'Bob', avatarVersion: '2' }];
const creator = { id: 'note', blockId: 'block', lang: 'en', quote: 'chosen words', body: 'Explain the terminology.', actor: 'AI · Alice', origin: 'ai', authorUserId: 'alice', modelProvider: 'Hunyuan', createdAt: '2026-11-12T01:00:00Z' };
const completed = { ...creator, resolvedAt: '2026-11-13T02:00:00Z', resolvedBy: 'AI · Bob', resolution: 'The terminology is intentional.', resolvedByIdentity: { userId: 'bob', username: 'Bob', origin: 'ai', provider: 'Gemini' } };
let passed = 0;

assert.deepEqual(annotationAttributions(creator).map(row => row.action), ['Created']);
const rows = annotationAttributions(completed);
assert.deepEqual(rows.map(row => row.action), ['Created', 'Completed']);
assert.equal(rows[0].identity.provider, 'Hunyuan');
assert.equal(rows[1].identity.provider, 'Gemini');
assert.equal(rows[0].identity.userId, 'alice');assert.equal(rows[1].identity.userId, 'bob');
assert.equal(annotationHandler({ ...completed, resolvedAt: undefined }), undefined);
const legacy = { ...completed, resolvedByIdentity: undefined };
assert.deepEqual(annotationHandler(legacy), { origin: 'ai', username: 'Bob' });
assert.equal(annotationHandler({ ...completed, modelProvider: 'Claude' }).provider, 'Gemini');
const author = document.createElement('div');
author.innerHTML = renderToStaticMarkup(createElement(CommentIdentity, { comment: creator, participants: people, workspaceId: 'fixture' }));
assert.deepEqual(JSON.parse(author.querySelector('.annotation-attribution').dataset.commentAttribution), annotationAttributions(creator));
assert.equal(author.querySelector('.identity-avatar').hasAttribute('title'), false);
passed++;

const replies = [
  { id: 'human', body: 'Human follow-up.', createdAt: creator.createdAt, author: { userId: 'alice', username: 'Alice', origin: 'human' } },
  { id: 'ai', body: 'AI follow-up.', createdAt: completed.resolvedAt, author: completed.resolvedByIdentity },
  { id: 'another-ai', body: 'Another AI follow-up.', createdAt: completed.resolvedAt, author: completed.resolvedByIdentity },
];
const thread = document.createElement('div');
thread.innerHTML = renderToStaticMarkup(createElement(AnnotationReplies, { replies, participants: people, workspaceId: 'fixture' }));
assert.deepEqual([...thread.querySelectorAll('li p')].map(item => item.textContent), replies.map(reply => reply.body));
assert.equal(thread.querySelectorAll('.identity-avatar').length, 3);
assert.equal(thread.querySelectorAll('.identity-stack .ai-avatar').length, 2);
const aiReply = thread.querySelector('li:nth-child(2)');
assert.match(aiReply.textContent, /Gemini/);
assert.doesNotMatch(aiReply.textContent, /Bob/);
assert.doesNotMatch(thread.querySelector('li:first-child').textContent, /Alice/);
assert.deepEqual(JSON.parse(aiReply.querySelector('.annotation-attribution').dataset.commentAttribution), [
  { action: 'Replied', identity: replies[1].author, at: replies[1].createdAt },
]);
assert.equal(aiReply.querySelector('.identity-avatar').hasAttribute('title'), false);
const replyMarker = document.createElement('div');
replyMarker.textContent = 'Before chosen words after.';
markComments(replyMarker, [{ ...creator, replies }]);
const pin = replyMarker.querySelector('.annotation-pin');
assert.deepEqual(pin.dataset.replyOrigins.split(' ').sort(), ['ai', 'human']);
assert.match(pin.getAttribute('aria-label'), /人工追评.*AI 追评/);
assert.equal(annotationText(replyMarker), 'Before chosen words after.');
passed++;

const since = '2026-11-12T12:00:00.000Z';
const newNote = { ...creator, id: 'new', createdAt: '2026-11-13T02:00:00.000Z', replies };
const legacyNote = { ...newNote, id: 'legacy', createdAt: '2026-11-11T00:00:00.000Z', replies: [replies[0]] };
const notes = [newNote, legacyNote,
  { ...newNote, id: 'own', origin: 'human', authorUserId: 'bob', replies: [] },
  { ...newNote, id: 'deleted', deletedAt: newNote.createdAt },
  { ...newNote, id: 'archived', archivedIn: 'version' },
];
const initialUnread = unreadAnnotations(notes, since, 'bob', new Set());
assert.equal(initialUnread.count, 3);
assert.deepEqual([...initialUnread.threads.keys()], ['new']);
const twoRead = new Set([annotationReadKey('new'), annotationReadKey('new', 'ai')]);
const oneLeft = unreadAnnotations(notes, since, 'bob', twoRead);
assert.equal(oneLeft.count, 1);
assert.deepEqual(oneLeft.threads.get('new'), { original: false, replies: new Set(['another-ai']) });
thread.innerHTML = renderToStaticMarkup(createElement(AnnotationReplies, {
  replies, participants: people, workspaceId: 'fixture', unread: oneLeft.threads.get('new').replies, onRead() {},
}));
assert.deepEqual([...thread.querySelectorAll('li[data-unread]')].map(item => item.dataset.replyId), ['another-ai']);
assert.equal(thread.querySelector('[data-unread] button').getAttribute('aria-label'), '将此追评标为已读');
twoRead.add(annotationReadKey('new', 'another-ai'));
assert.equal(unreadAnnotations(notes, since, 'bob', twoRead).threads.size, 0);
passed++;

for (const comment of [creator, completed, legacy]) {
  const root = document.createElement('div');
  root.innerHTML = 'Before <ins data-edit-authors="[]">chosen words</ins> after.';
  markComments(root, [comment]);
  const pin = root.querySelector('.annotation-pin');
  assert(pin.closest('ins'));
  assert.equal(pin.getAttribute('title'), null, 'native title must not overlap the rich attribution tooltip');
  assert.equal(pin.hasAttribute('data-reply-origins'), false);
  assert.deepEqual(JSON.parse(pin.dataset.commentAttribution), annotationAttributions(comment));
  assert.equal(annotationText(root), 'Before chosen words after.');
}
passed++;

function result(comment, expanded = false, editable = false) {
  const root = document.createElement('div');
  root.innerHTML = renderToStaticMarkup(createElement(ResolutionResult, { comment, resultExpanded: expanded, onResultExpandedChange() {}, participants: people, workspaceId: 'fixture', mayChangeHandlerModel: editable, onHandlerModelChange() {} }));
  return root;
}
const aiResult = result(completed);
assert.equal(aiResult.querySelector('.comment-result-toggle strong').textContent, '已处理');
assert.equal(aiResult.querySelectorAll('.identity-stack').length, 1);
assert.equal(aiResult.querySelector('.ai-avatar').hasAttribute('title'), false);
assert.equal(aiResult.querySelector('.identity-avatar').hasAttribute('title'), false);
assert.deepEqual(JSON.parse(aiResult.querySelector('.annotation-attribution').dataset.commentAttribution), [rows[1]]);
assert(aiResult.querySelector('.comment-result-author').textContent.includes('Bob'));
assert.equal(aiResult.querySelector('time').getAttribute('dateTime'), completed.resolvedAt);
assert.equal(aiResult.querySelector('.comment-result-content').getAttribute('aria-hidden'), 'true');
assert.equal(result(completed, true).querySelector('.comment-result-content').getAttribute('aria-hidden'), 'false');
assert.equal(result(legacy).querySelector('.identity-avatar').getAttribute('aria-label'), 'Bob');
assert.equal(result(legacy).querySelector('.ai-avatar').getAttribute('aria-label'), 'AI');
const editable = result(completed, false, true), picker = editable.querySelector('select[aria-label="处理者 AI 供应商"]');
assert(picker);assert.equal(picker.closest('button'), null);
assert.equal(picker.querySelector('option[selected]').value, 'Gemini');
assert.equal(picker.querySelectorAll('option').length, 9);
assert.equal(result(completed).querySelector('select'), null);
const corrected = withAnnotationModel(completed, 'completion', 'Claude', '2026-11-13T03:00:00Z');
assert.equal(corrected.modelProvider, 'Hunyuan');assert.equal(corrected.resolvedByIdentity.provider, 'Claude');
assert.equal(corrected.resolvedByIdentity.userId, 'bob');assert.equal(corrected.resolvedAt, completed.resolvedAt);
assert.equal(annotationAttributions(corrected)[1].identity.provider, 'Claude');
assert.equal(result(corrected).querySelector('.ai-avatar').getAttribute('aria-label'), 'Claude');
passed++;

const humanResult = result({ ...completed, resolvedBy: 'Bob', resolvedByIdentity: { userId: 'bob', username: 'Bob', origin: 'human' } });
assert.equal(humanResult.querySelectorAll('.ai-avatar').length, 0);
assert.equal(humanResult.querySelectorAll('.identity-avatar').length, 1);
assert.equal(humanResult.querySelector('.identity-avatar').getAttribute('aria-label'), 'Bob');
assert.equal(result({ ...completed, resolvedByIdentity: { userId: 'bob', username: 'Bob', origin: 'human' } }, false, true).querySelector('select'), null);
const noResult = result({ ...completed, resolution: '' });
assert.equal(noResult.querySelector('.comment-result-toggle strong').textContent, '已处理');
assert.equal(noResult.querySelector('.comment-result-content'), null);
assert(noResult.querySelector('.comment-result-toggle').hasAttribute('disabled'));
assert.equal(noResult.querySelector('.annotation-attribution').getAttribute('tabindex'), '0');
const draft = result({ ...creator, resolution: 'A result draft.' });
assert.equal(draft.querySelector('.comment-result-toggle strong').textContent, '处理草稿');
assert.equal(draft.querySelectorAll('.identity-avatar,.ai-avatar').length, 0);
passed++;
console.log(JSON.stringify({ passed, separateCreatorAndHandler: true, legacyModelNotInvented: true, richPinMetadata: true, humanAndAiResultAvatars: true, defaultCollapsed: true }));
