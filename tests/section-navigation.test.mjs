import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import ts from 'typescript';
import {renderToStaticMarkup} from 'react-dom/server';
import {createElement} from 'react';
import {parseHTML} from 'linkedom';

const modules = new Map();
function moduleUrl(filename) {
  filename = path.resolve(filename);
  if (modules.has(filename)) return modules.get(filename);
  let source = ts.transpileModule(fs.readFileSync(filename, 'utf8'), {
    compilerOptions: {target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ESNext, jsx: ts.JsxEmit.ReactJSX},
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
const {comparisonRows,savedComparison} = await import(moduleUrl('lib/version-comparison.ts'));
const {sectionOutline,sectionStatuses,navigationStatuses} = await import(moduleUrl('lib/section-navigation.ts'));
const {SectionStatusDots,default:SectionNavigation} = await import(moduleUrl('app/section-navigation.tsx'));

const source = String.raw`\documentclass{article}
\title{Navigation specimen}\begin{document}\maketitle
\section{Methods}\label{sec:method}
Introductory prose.
\subsection{Shared \textit{heading}}
A translated paragraph.

\subsubsection*[Short heading]{Nested heading}
A nested paragraph.
\subsection{Shared heading}
An untranslated paragraph.
\begin{equation}x=1\end{equation}
\section{Evidence}
Another paragraph.
\end{document}`;
const paper=parseManuscript(source,'navigation.tex');
const blocks=Object.fromEntries(paper.blocks.map(block=>[block.id,{en:block.en,zh:'对应译文',sync:'aligned'}]));
const state={manuscriptId:'qa',blocks,baseline:structuredClone(blocks),comments:[],checkpoint:{id:'LAST',label:'latest',createdAt:'now'},recentOps:[]};
const method=paper.chapters[0].id,evidence=paper.chapters[1].id;
const prose=paper.blocks.find(b=>b.en==='A translated paragraph.');
const untranslated=paper.blocks.find(b=>b.en==='An untranslated paragraph.');
const nested=paper.blocks.find(b=>b.en==='Nested heading');
const firstSub=paper.blocks.find(b=>b.en==='Shared \\textit{heading}');
const secondSub=paper.blocks.find(b=>b.en==='Shared heading');
const equation=paper.blocks.find(b=>b.type==='math');
let passed=0;
const note=(id,origin,extras={})=>({id,blockId:prose.id,lang:'en',body:'Check',quote:'paragraph',createdAt:'now',actor:origin==='ai'?'AI':'Alice',origin,...extras});
const get=()=>sectionStatuses(paper,state,comparisonRows(paper,state));

assert.equal(get()[method],undefined);passed++;
state.comments=[note('human','human'),note('ai','ai'),note('done','human',{resolvedAt:'now'})];
assert.deepEqual(get()[method],{human:1,ai:1,resolved:0,modified:0,untranslated:0,misaligned:0});passed++;
state.comments.forEach(c=>c.resolvedAt='now');
assert.equal(get()[method].resolved,3);assert.equal(get()[method].human+get()[method].ai,0);passed++;
state.comments[0].resolvedAt=undefined;
assert.equal(get()[method].resolved,0);assert.equal(get()[method].human,1);passed++;
state.comments=[note('deleted','human',{deletedAt:'now'}),note('archived','ai',{archivedIn:'old'}),note('orphan','ai',{blockId:'missing'})];
assert.equal(get()[method],undefined);passed++;
state.comments=[note('legacy-ai','ai',{origin:undefined,actor:'AI协作者'})];
assert.equal(get()[method].ai,1);passed++;
state.comments=[note('other','human',{blockId:paper.blocks.find(b=>b.chapter===evidence&&b.type==='paragraph').id})];
assert.equal(get()[method],undefined);assert.equal(get()[evidence].human,1);passed++;

state.comments=[note('human','human'),note('ai','ai')];
state.blocks[prose.id].en+=' Edited.';
state.blocks[prose.id].sync='en-updated';
state.blocks[untranslated.id].zh='';
state.blocks[untranslated.id].sync='en-updated';
assert.deepEqual(get()[method],{human:1,ai:1,resolved:0,modified:2,untranslated:1,misaligned:1});passed++;
const dots=renderToStaticMarkup(SectionStatusDots({status:get()[method],showComments:true}));
assert.equal((dots.match(/data-status=/g)||[]).length,5);
assert(!dots.includes('status-resolved'));assert(dots.includes('未处理的人工批注'));passed++;
const hidden=renderToStaticMarkup(SectionStatusDots({status:get()[method],showComments:false}));
assert(!hidden.includes('status-human'));assert(!hidden.includes('status-ai'));assert(hidden.includes('status-modified'));passed++;

// An edit/undo with stale metadata is neither modified nor misaligned.
state.blocks[prose.id].en=state.baseline[prose.id].en;
state.blocks[prose.id].changeTracking={en:{runs:[],deleted:[]}};
assert.equal(get()[method].modified,1);assert.equal(get()[method].misaligned,0);passed++;
// Changing comparison affects revisions only, never current annotations/translation.
const historical=structuredClone(state);
historical.blocks[equation.id].en='x=2';
const selected=savedComparison({id:'old',label:'Old',createdAt:'past'},paper,historical);
const compared=sectionStatuses(paper,state,comparisonRows(paper,state,selected));
assert.equal(compared[method].modified,1);assert.equal(compared[method].untranslated,1);
assert.equal(compared[method].human,1);assert.equal(compared[method].ai,1);passed++;
state.blocks[untranslated.id]=structuredClone(state.baseline[untranslated.id]);
state.blocks[untranslated.id].sync='zh-pending';
assert.equal(get()[method].untranslated,0);assert.equal(get()[method].misaligned,0);assert.equal(get()[method].modified,0);passed++;
state.blocks[untranslated.id].en+=' Changed source.';
assert.equal(get()[method].misaligned,1);passed++;
state.blocks[untranslated.id]=structuredClone(state.baseline[untranslated.id]);

const currentRows=comparisonRows(paper,state);
const allIds=new Set(currentRows.map(r=>r.block.id));
let outline=sectionOutline(paper,currentRows,method,'Methods',allIds);
assert.equal(outline[0].kind,'chapter');assert.equal(outline[0].title,'Methods');
assert.equal(outline.find(e=>e.id===nested.id).level,3);
assert.deepEqual(outline.find(e=>e.id===nested.id).parents,['Methods','Shared heading']);passed++;
const duplicates=outline.filter(e=>e.title==='Shared heading'&&e.kind==='heading');
assert.equal(duplicates.length,2);assert.notEqual(duplicates[0].id,duplicates[1].id);
assert.equal(duplicates[0].level,2);passed++;
assert(!outline.some(e=>e.preview.includes('Another paragraph')));
assert(outline.every(e=>e.id==='outline-root'||allIds.has(e.id)));
assert.equal(outline.find(e=>e.id===prose.id).title,'Shared heading');passed++;
const body=paper.blocks.find(b=>b.en==='A nested paragraph.');
assert.deepEqual(outline.find(e=>e.id===body.id).parents,['Methods','Shared heading']);
assert.equal(outline.find(e=>e.id===body.id).title,'Nested heading');passed++;

state.blocks[firstSub.id].en='Renamed heading';
outline=sectionOutline(paper,comparisonRows(paper,state),method,'Methods',allIds);
assert.equal(outline.find(e=>e.id===prose.id).title,'Renamed heading');passed++;
outline=sectionOutline(paper,comparisonRows(paper,state),method,'Methods',new Set([prose.id]));
assert.equal(outline.length,2);assert.equal(outline[1].title,'Renamed heading');
assert.equal(outline[0].targetId,'reading-heading','filtered-out section must never be a dead scroll target');passed++;
outline=sectionOutline(paper,currentRows,evidence,'Evidence',allIds);
assert.equal(outline.filter(e=>e.kind==='heading').length,0);assert.equal(outline[1].title,'Evidence');passed++;

// Structural deletion still contributes a purple dot, but cannot become untranslated.
const removedPaper=structuredClone(paper),removedState=structuredClone(state);
removedPaper.blocks=removedPaper.blocks.filter(b=>b.id!==prose.id);
delete removedState.blocks[prose.id];delete removedState.baseline[prose.id];
removedState.removedBlocks={[prose.id]:{block:prose,content:state.blocks[prose.id],baseline:state.baseline[prose.id]}};
const removedStatuses=sectionStatuses(removedPaper,removedState,comparisonRows(removedPaper,removedState));
assert(removedStatuses[method].modified>0);assert.equal(removedStatuses[method].untranslated,0);passed++;

// The directory summarizes a chapter, whereas each ruler mark describes only
// its own concrete block, including heading marks and deleted comparison rows.
const granular=structuredClone(state);
granular.blocks=Object.fromEntries(paper.blocks.map(block=>[block.id,{en:block.en,zh:'对应译文',sync:'aligned'}]));
granular.baseline=structuredClone(granular.blocks);
granular.comments=[note('open-human','human'),note('open-ai','ai'),note('other-resolved','ai',{blockId:untranslated.id,resolvedAt:'now'})];
let status=navigationStatuses(paper,granular,comparisonRows(paper,granular));
assert.equal(status.chapters[method].resolved,0);
assert.equal(status.blocks[prose.id].human,1);assert.equal(status.blocks[prose.id].ai,1);
assert.equal(status.blocks[prose.id].resolved,0);
assert.equal(status.blocks[untranslated.id].resolved,1);assert.equal(status.blocks[untranslated.id].human+status.blocks[untranslated.id].ai,0);
assert.equal(status.blocks[equation.id],undefined);passed++;
granular.comments[0].resolvedAt='now';granular.comments[1].resolvedAt='now';
status=navigationStatuses(paper,granular,comparisonRows(paper,granular));
assert.equal(status.chapters[method].resolved,3);assert.equal(status.blocks[prose.id].resolved,2);assert.equal(status.blocks[untranslated.id].resolved,1);passed++;
granular.comments[0].resolvedAt=undefined;
status=navigationStatuses(paper,granular,comparisonRows(paper,granular));
assert.equal(status.chapters[method].resolved,0);assert.equal(status.blocks[prose.id].resolved,0);assert.equal(status.blocks[untranslated.id].resolved,1);passed++;
granular.blocks[prose.id].en+=' A changed claim.';granular.blocks[prose.id].sync='en-updated';
granular.blocks[untranslated.id].zh='';
status=navigationStatuses(paper,granular,comparisonRows(paper,granular));
assert.equal(status.blocks[prose.id].modified,1);assert.equal(status.blocks[prose.id].misaligned,1);assert.equal(status.blocks[prose.id].untranslated,0);
assert.equal(status.blocks[untranslated.id].untranslated,1);assert.equal(status.blocks[untranslated.id].misaligned,0);
assert.equal(status.chapters[method].modified,2);passed++;
const granularOutline=sectionOutline(paper,comparisonRows(paper,granular),method,'Methods',allIds);
assert.equal(granularOutline[0].blockId,paper.blocks.find(b=>b.chapter===method&&b.type==='section').id);
assert.equal(granularOutline.find(e=>e.id===firstSub.id).blockId,firstSub.id);
assert.equal(granularOutline.find(e=>e.id===prose.id).blockId,prose.id);passed++;
assert.equal(sectionOutline(paper,currentRows,method,'Methods',new Set([prose.id]))[0].blockId,undefined,'a synthetic chapter mark must not display aggregated dots');passed++;

function renderRuler(showComments=true) {
 const html=renderToStaticMarkup(createElement(SectionNavigation,{entries:granularOutline,scroller:{current:null},blockStatuses:status.blocks,showComments}));
 return parseHTML(html).document;
}
let ruler=renderRuler();
const blockDotKeys=(id)=>[...ruler.querySelectorAll(`[data-block-id="${id}"] [data-status]`)].map(dot=>dot.dataset.status);
assert.deepEqual(blockDotKeys(prose.id),['human','modified','misaligned']);
assert.deepEqual(blockDotKeys(untranslated.id),['resolved','modified','untranslated']);
assert.deepEqual(blockDotKeys(firstSub.id),[],'subheading must not inherit its child paragraphs status');
assert(!ruler.querySelector('.chapter-status-dots[title]'),'ruler tooltip must not duplicate a native status tooltip');
assert(ruler.querySelector('.section-tick-bar .section-tick-line'));passed++;
ruler=renderRuler(false);
assert.deepEqual(blockDotKeys(prose.id),['modified','misaligned']);
assert.deepEqual(blockDotKeys(untranslated.id),['modified','untranslated']);passed++;
granular.blocks[prose.id].en=granular.baseline[prose.id].en;
status=navigationStatuses(paper,granular,comparisonRows(paper,granular));
assert.equal(status.blocks[prose.id].modified,0);assert.equal(status.blocks[prose.id].misaligned,0);passed++;
const granularSaved=savedComparison({id:'specific',label:'Specific base',createdAt:'now'},paper,granular);
const differentBase=structuredClone(granularSaved);differentBase.blocks[equation.id].en='x=3';
status=navigationStatuses(paper,granular,comparisonRows(paper,granular,differentBase));
assert.equal(status.blocks[equation.id].modified,1);assert.equal(status.blocks[prose.id].modified,0);
assert.equal(status.blocks[prose.id].human,1);assert.equal(status.blocks[untranslated.id].resolved,1);passed++;
const removedGranular=navigationStatuses(removedPaper,removedState,comparisonRows(removedPaper,removedState));
assert.equal(removedGranular.blocks[prose.id].modified,1);assert.equal(removedGranular.blocks[prose.id].untranslated,0);passed++;
console.log(`Section navigation: ${passed} behavior checks passed.`);
