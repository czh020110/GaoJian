import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import ts from 'typescript';
import {parseHTML} from 'linkedom';

const modules = new Map();
function moduleUrl(filename) {
  filename = path.resolve(filename);
  if (modules.has(filename)) return modules.get(filename);
  let source = ts.transpileModule(fs.readFileSync(filename, 'utf8'), {
    compilerOptions: {target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ESNext},
  }).outputText;
  source = source.replace(/(\bfrom\s*|\bimport\s*)(['"])([^'"\n]+)\2/g, (_, prefix, quote, specifier) => {
    const resolved = specifier.startsWith('.') ? moduleUrl(path.resolve(path.dirname(filename), specifier + (path.extname(specifier) ? '' : '.ts'))) : import.meta.resolve(specifier);
    return prefix + JSON.stringify(resolved);
  });
  const url = 'data:text/javascript;base64,' + Buffer.from(source).toString('base64');
  modules.set(filename, url);
  return url;
}
const {parseManuscript} = await import(moduleUrl('lib/manuscript.ts'));
const {reviewRows, reviewComments, reviewSources, reviewSummary} = await import(moduleUrl('lib/review-state.ts'));
const {applySource,liveSource} = await import(moduleUrl('lib/source-edit.ts'));
const {renderHistoricalBlock} = await import(moduleUrl('lib/review-render.ts'));
const {annotationTargets} = await import(moduleUrl('lib/annotation-dom.ts'));
const original = String.raw`\documentclass{article}
\title{Version review}\begin{document}\maketitle
\section{Observations}
The old detector measures the signal.

This paragraph is retained as a deletion.
\begin{equation}x^2=1\end{equation}
\begin{table}\caption{Values}\begin{tabular}{cc}Item & Value \\ A & 1\end{tabular}\end{table}
\end{document}`;
let paper = parseManuscript(original, 'main.tex', '');
const blocks = Object.fromEntries(paper.blocks.map(block => [block.id, {en:block.en,zh:'',sync:'en-updated'}]));
const paragraph = paper.blocks.find(block => block.en.includes('The old detector'));
const removed = paper.blocks.find(block => block.en.includes('This paragraph'));
const equation = paper.blocks.find(block => block.type === 'math');
const table = paper.blocks.find(block => block.type === 'table');
const state = {blocks:structuredClone(blocks),baseline:structuredClone(blocks),comments:[],checkpoint:{id:'v2',label:'Review',createdAt:'2026-11-10T00:00:00Z'},recentOps:[],reviewBase:{mode:'captured',checkpoint:{id:'v1',label:'Earlier',createdAt:'2026-11-09T00:00:00Z'}}};
state.blocks[paragraph.id].en = paragraph.en.replace('old detector', 'new encoder');
state.blocks[paragraph.id].zh = '新的编码器测量信号。';
state.baseline[paragraph.id].zh = '旧检测器测量信号。';
state.blocks[equation.id].en = equation.en.replace('x^2', 'x^3');
state.blocks[table.id].en = table.en.replace('A & 1', 'A & 2');
const note = (id,quote,extra={}) => ({id,quote,blockId:paragraph.id,lang:'en',body:id,actor:'本人',createdAt:'2026-11-10T00:00:00Z',...extra});
state.comments = [note('open','old detector'),note('human-done','measures',{resolvedAt:'done',resolution:'Definition checked.'}),
  note('ai-done','signal',{origin:'ai',resolvedAt:'done'}),note('older-round','detector',{resolvedAt:'done',archivedIn:'v1'}),note('deleted','signal',{deletedAt:'deleted'})];
applySource(state,paper,'full',liveSource(paper,state).text.replace(removed.en,''),'Test');
paper=state.sourceManuscript;
const {window,document} = parseHTML('<html><body></body></html>');
globalThis.Node = window.Node;
const ctx = {cites:{},refs:{}};
const comments = reviewComments(state), rows = reviewRows(paper,state);
const before = JSON.stringify(state);
let passed = 0;
function render(id,lang='en',diff=true){
  const root = document.createElement('div');
  renderHistoricalBlock(root,rows.find(row=>row.block.id===id),lang,ctx,comments.filter(note=>note.blockId===id&&note.lang===lang),diff);
  return root;
}
let root=render(paragraph.id);
assert([...root.querySelectorAll('del')].map(node=>node.textContent).join(' ').includes('old detector'));
assert([...root.querySelectorAll('ins')].map(node=>node.textContent).join(' ').includes('new encoder'));
assert.equal(root.querySelectorAll('.annotation-pin').length,3);
assert.equal(root.querySelectorAll('.annotation-pin.completed').length,2);
assert(root.querySelector('del .annotation-highlight[data-comment="open"]'));
assert(annotationTargets(root,comments[0]).every(node=>node!==root));
assert.equal(root.querySelectorAll('[contenteditable="true"]').length,0);passed++;
root=render(paragraph.id,'zh');
assert(root.querySelector('del').textContent.includes('旧'));
assert(root.querySelector('ins').textContent.includes('新'));passed++;
root=render(equation.id);
assert.equal(root.querySelectorAll('del.math-revision .katex').length,1);
assert.equal(root.querySelectorAll('ins.math-revision .katex').length,1);
assert.equal(root.querySelectorAll('[contenteditable="true"]').length,0);passed++;
root=render(table.id);
assert(root.querySelector('td del')||root.querySelector('th del'));
assert.equal(root.querySelectorAll('[contenteditable="true"]').length,0);passed++;
root=render(removed.id);
assert(root.querySelector('del').textContent.includes('retained as a deletion'));
assert(rows.find(row=>row.block.id===removed.id).removed);passed++;
root=render(paragraph.id,'en',false);
assert.equal(root.querySelectorAll('del,ins').length,0);
assert(root.textContent.includes('new encoder'));
assert.equal(root.querySelectorAll('.annotation-pin').length,3);
const blank=render(paper.blocks.find(block=>block.type==='section').id,'zh');
assert.equal(blank.textContent,'','empty Chinese must not fall back to English');passed++;
const summary=reviewSummary(paper,state);
assert.equal(summary.open_annotations,1);assert.equal(summary.completed_annotations,2);
assert.equal(reviewComments({...state,checkpoint:{...state.checkpoint,id:'v1'}}).length,3,'an automatic backup must not revive notes already archived in its live checkpoint');
assert(summary.changed_blocks.includes(removed.id));
const sources=reviewSources(paper,state);
assert(sources.current.includes('new encoder'));
assert(sources.baseline.includes('old detector'));
assert.equal(JSON.stringify(state),before,'read-only review must not alter source, annotations or the saved baseline');passed++;
console.log(JSON.stringify({passed,preSaveDiff:true,completedAndOpenNotes:true,readonly:true,sourceUnchanged:true}));
