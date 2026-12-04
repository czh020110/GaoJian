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
const {comparisonRows,comparisonChapters,savedComparison,isComparisonChanged,changedComparisonRows,comparisonChangeCount} = await import(moduleUrl('lib/version-comparison.ts'));
const {revisionChangeCount,renderRevision} = await import(moduleUrl('lib/latex.ts'));
const {editContent} = await import(moduleUrl('lib/content-state.ts'));
const {applySource,liveSource} = await import(moduleUrl('lib/source-edit.ts'));
const {renderEditorBlock} = await import(moduleUrl('lib/editor-render.ts'));
const {serialize} = await import(moduleUrl('lib/latex.ts'));
const {annotationText} = await import(moduleUrl('lib/annotation-dom.ts'));
const original = String.raw`\documentclass{article}
\title{Comparison specimen}\begin{document}\maketitle
\section{Observations}
The first detector measures a bright signal.

A paragraph that will be removed.
\begin{equation}x=1\label{eq:sample}\end{equation}
\section{Extra findings}
A section that will be removed.
\end{document}`;
const paper = parseManuscript(original,'comparison.tex');
const paragraph = paper.blocks.find(block=>block.en.startsWith('The first detector'));
const equation = paper.blocks.find(block=>block.type==='math');
const removed = paper.blocks.find(block=>block.en.startsWith('A paragraph'));
const content = Object.fromEntries(paper.blocks.map(block=>[block.id,{en:block.en,zh:'',sync:'aligned'}]));
const retained = {manuscriptId:'paper-a',blocks:structuredClone(content),baseline:structuredClone(content),comments:[],checkpoint:{id:'v1',label:'Retained first',createdAt:'2026-01-01T00:00:00Z'},recentOps:[]};
retained.blocks[paragraph.id]={en:'The saved detector measures a bright signal.',zh:'保存的检测器测量明亮信号。',sync:'aligned'};
retained.blocks[equation.id].en=equation.en.replace('x=1','x=2');
retained.comments=[{id:'old-note',blockId:paragraph.id,lang:'en',quote:'saved detector',body:'A historical note.',actor:'AI',origin:'ai',createdAt:'earlier'}];
const selected=savedComparison({id:'v1',label:'Retained first',createdAt:'earlier'},paper,retained);
const live=structuredClone(retained);
live.checkpoint={id:'v2',label:'Most recent',createdAt:'later'};
live.baseline=structuredClone(live.blocks);
live.baseline[paragraph.id].en='The recent model measures a bright signal.';
live.blocks[paragraph.id]={en:'The current encoder measures a clear signal.',zh:'当前编码器测量清晰信号。',sync:'zh-pending'};
live.blocks[equation.id].en=equation.en.replace('x=1','x=3');
live.comments=[{id:'current-open',blockId:paragraph.id,lang:'en',quote:'current encoder',body:'Check the encoder.',actor:'本人',origin:'human',createdAt:'now',anchorSource:live.blocks[paragraph.id].en},
 {id:'current-done',blockId:paragraph.id,lang:'en',quote:'clear signal',body:'Check clarity.',actor:'AI',origin:'ai',createdAt:'now',resolvedAt:'now',resolution:'Checked.',anchorSource:live.blocks[paragraph.id].en}];
const before=JSON.stringify(live), retainedBefore=JSON.stringify(retained);
const {window,document}=parseHTML('<html><body></body></html>');
globalThis.Node=window.Node;
const ctx={cites:{},refs:{}};
let passed=0;
function render(row,lang='en',showComments=true,showDiff=true){
 const root=document.createElement('div');
 renderEditorBlock(root,{block:row.block,value:row.content[lang],base:row.baseline[lang],annotationBase:row.annotationBase[lang],ctx,showDiff,showComments,comments:live.comments.filter(note=>note.blockId===row.commentsId&&note.lang===lang),readOnly:row.removed});
 return root;
}
assert.equal(selected.blocks[paragraph.id].en,retained.blocks[paragraph.id].en);
assert.notEqual(selected.blocks[paragraph.id].en,retained.baseline[paragraph.id].en);
assert(!('comments' in selected));assert(!('baseline' in selected));assert(!('reviewBase' in selected));passed++;
let rows=comparisonRows(paper,live,selected),row=rows.find(row=>row.block.id===paragraph.id),root=render(row);
assert.equal(row.baseline.en,'The saved detector measures a bright signal.');
assert([...root.querySelectorAll('del')].some(node=>node.textContent.includes('saved')));
assert([...root.querySelectorAll('ins')].some(node=>node.textContent.includes('current')));
assert(!root.textContent.includes('first detector'));passed++;
const last=comparisonRows(paper,live).find(row=>row.block.id===paragraph.id);
assert.equal(last.baseline.en,'The recent model measures a bright signal.');
assert.notEqual(last.baseline.en,row.baseline.en);
assert.equal(row.annotationBase.en,last.annotationBase.en,'comparison never changes the current annotation baseline');passed++;
assert.equal(root.querySelectorAll('.annotation-pin').length,2);
assert.equal(root.querySelectorAll('.annotation-pin.completed').length,1);
assert(!root.querySelector('[data-comment="old-note"]'));
assert.equal([...root.querySelectorAll('.annotation-highlight[data-comment="current-open"]')].map(node=>node.textContent).join(''),'current encoder');passed++;
root=render(row,'en',false);
assert.equal(root.querySelectorAll('.annotation-pin,.annotation-highlight').length,0);
assert(root.querySelector('del')&&root.querySelector('ins'),'hiding annotations must preserve revisions');
assert.equal(annotationText(root),live.blocks[paragraph.id].en);passed++;

// An undone edit may leave sync/tracking metadata behind, but equal rendered
// text must never remain in the change list.
const undone=structuredClone(live);
undone.blocks[paragraph.id]={...undone.blocks[paragraph.id],en:undone.baseline[paragraph.id].en,zh:undone.baseline[paragraph.id].zh,sync:'en-updated',changeTracking:{en:{runs:[],deleted:[]}}};
const undoneRow=comparisonRows(paper,undone).find(item=>item.block.id===paragraph.id);
assert(undoneRow&&!isComparisonChanged(undoneRow));
assert(!changedComparisonRows(comparisonRows(paper,undone)).some(item=>item.block.id===paragraph.id));passed++;

// A source-only label or line-wrapping change leaves the rendered prose
// unchanged; it must not become a changed block or an empty revision.
const invisible=structuredClone(live);
invisible.blocks[paragraph.id]={...invisible.blocks[paragraph.id],en:'\\label{sec:demo}\n'+invisible.baseline[paragraph.id].en,zh:invisible.baseline[paragraph.id].zh,sync:'en-updated'};
const invisibleRow=comparisonRows(paper,invisible).find(item=>item.block.id===paragraph.id);
assert(invisibleRow&&!isComparisonChanged(invisibleRow));
assert(!changedComparisonRows(comparisonRows(paper,invisible)).some(item=>item.block.id===paragraph.id));
assert.equal(comparisonChangeCount([invisibleRow]),0);
const invisibleRoot=render(invisibleRow);
assert.equal(invisibleRoot.querySelectorAll('del,ins').length,0,'an invisible source edit renders no empty revision');
assert.equal(serialize(invisibleRoot),invisible.blocks[paragraph.id].en,'hidden source is preserved for editing');passed++;

// A selected historical version supplies the comparison baseline. The same
// row must be re-evaluated against that version rather than LAST.
const sameAsSelected=structuredClone(live);
sameAsSelected.blocks[paragraph.id]={...sameAsSelected.blocks[paragraph.id],en:selected.blocks[paragraph.id].en,zh:selected.blocks[paragraph.id].zh};
const selectedRow=comparisonRows(paper,sameAsSelected,selected).find(item=>item.block.id===paragraph.id);
assert(selectedRow&&!isComparisonChanged(selectedRow));
assert(!changedComparisonRows(comparisonRows(paper,sameAsSelected,selected)).some(item=>item.block.id===paragraph.id));passed++;

// More edits in one already changed paragraph increase actual diff groups,
// rather than being capped at one changed block or counting editing actions.
const counting=structuredClone(retained);
counting.baseline=structuredClone(counting.blocks);
const count=selected=>comparisonChangeCount(comparisonRows(paper,counting,selected));
assert.equal(count(),0);
const originalText=counting.blocks[paragraph.id].en;
editContent(counting.blocks[paragraph.id],counting.baseline[paragraph.id],'en',originalText.replace('saved','new'));
assert.equal(count(),1);
editContent(counting.blocks[paragraph.id],counting.baseline[paragraph.id],'en',originalText.replace('saved','new').replace('bright','clear'));
assert.equal(count(),2);
assert.equal(changedComparisonRows(comparisonRows(paper,counting)).length,1);
const countedVersion=savedComparison({id:'counted',label:'Counted',createdAt:'now'},paper,counting);
assert.equal(count(countedVersion),0);
assert.equal(count(selected),2,'switching to a different saved baseline recomputes the diff count');
editContent(counting.blocks[paragraph.id],counting.baseline[paragraph.id],'en',originalText);
assert.equal(count(),0,'undoing all edits clears the counter despite tracking metadata');
assert.equal(count(countedVersion),2,'undo relative to LAST can still differ from a selected older version');
const labelled=structuredClone(counting);
labelled.blocks[paragraph.id]={...labelled.blocks[paragraph.id],en:'\\label{sec:demo}\n'+labelled.baseline[paragraph.id].en.replace('saved','new')};
assert.equal(comparisonChangeCount(comparisonRows(paper,labelled)),1,'a label insertion does not add a phantom change');passed++;

const tableBefore=String.raw`\begin{table}\caption{Results}\begin{tabular}{cc}Name & Value \\ Alpha & 10 \\ Beta & 20\end{tabular}\end{table}`;
assert.equal(revisionChangeCount(tableBefore,tableBefore.replace('10','11'),'table'),1);
assert.equal(revisionChangeCount(tableBefore,tableBefore.replace('10','11').replace('20','22'),'table'),2);
assert.equal(revisionChangeCount(tableBefore,tableBefore.replace('Results','New results').replace('10','11').replace('20','22'),'table'),3);
const insertedRow=tableBefore.replace('Alpha & 10',String.raw`Gamma & 5 \\ Alpha & 10`);
assert.equal(revisionChangeCount(tableBefore,insertedRow,'table'),1,'an added row must not count unchanged cells shifted down');
assert.equal(revisionChangeCount(tableBefore,insertedRow.replace('20','22'),'table'),2,'an added row and one independent cell edit are separate changes');
assert.equal(revisionChangeCount(tableBefore,tableBefore.replace(String.raw`Alpha & 10 \\ `,''),'table'),1,'a deleted row must not count unchanged cells shifted up');
assert.equal(revisionChangeCount(tableBefore,tableBefore.replace('Alpha & 10','Alpha &  10 '),'table'),0,'table formatting whitespace is not a revision');
assert.equal(revisionChangeCount(tableBefore,tableBefore.replace('{cc}','{ccc}'),'table'),1,'table structure changes stay discoverable');
assert(!isComparisonChanged({block:{type:'table'},content:{en:tableBefore,zh:''},baseline:{en:tableBefore.replace('Alpha & 10','Alpha &  10 '),zh:''}}));
const figureBefore=String.raw`\begin{figure}\includegraphics{figures/a.pdf}\caption{A figure.}\end{figure}`;
assert.equal(revisionChangeCount(figureBefore,figureBefore.replace('A figure.','A  figure.'),'figure'),0,'figure caption whitespace is not a revision');
assert(!isComparisonChanged({block:{type:'figure'},content:{en:figureBefore,zh:''},baseline:{en:figureBefore.replace('A figure.','A  figure.'),zh:''}}));
const whitespaceTable=document.createElement('div');
whitespaceTable.innerHTML=renderRevision(tableBefore.replace('Alpha & 10','Alpha &  10 '),tableBefore,'table',ctx,1,true);
assert.equal(whitespaceTable.querySelectorAll('del,ins').length,0,'a whitespace-only table change renders no empty revision');passed++;
assert.equal(revisionChangeCount(equation.en,equation.en.replace('x=1','y=2'),'math'),1,'a rendered whole-formula replacement is one change');
assert.equal(revisionChangeCount('',paragraph.en,'paragraph'),1);
assert.equal(revisionChangeCount(paragraph.en,'','paragraph'),1);
assert.equal(revisionChangeCount('同一段落里的旧说明和旧结论。','同一段落里的新说明和新结论。','paragraph'),2);passed++;

root=render(row,'en',true,false);
assert.equal(root.querySelectorAll('del,ins').length,0);
assert.equal(root.querySelectorAll('.annotation-pin').length,2);
assert.equal(serialize(root),live.blocks[paragraph.id].en);passed++;
root=render(row,'zh');
assert(root.querySelector('del').textContent.includes('保存的'));
assert(root.querySelector('ins').textContent.includes('当前'));passed++;
root=render(rows.find(row=>row.block.id===equation.id));
assert.equal(root.querySelectorAll('del.math-revision .katex').length,1);
assert.equal(root.querySelectorAll('ins.math-revision .katex').length,1);
assert(root.querySelector('del.math-revision [data-raw]').dataset.raw.includes('x=2'));
assert(root.querySelector('ins.math-revision [data-raw]').dataset.raw.includes('x=3'));passed++;
const identical=savedComparison({id:'same',label:'Same text',createdAt:'now'},paper,live);
root=render(comparisonRows(paper,live,identical).find(row=>row.block.id===paragraph.id));
assert.equal(root.querySelectorAll('del,ins').length,0);passed++;
assert.equal(JSON.stringify(live),before);
assert.equal(JSON.stringify(retained),retainedBefore,'comparisons and annotation switches do not mutate documents or snapshots');passed++;

// Source edits remove an entire paragraph and chapter and introduce a new one.
const revised=structuredClone(live);
const section=paper.blocks.find(block=>block.type==='section'&&block.en==='Extra findings');
const sectionBody=paper.blocks.find(block=>block.en==='A section that will be removed.');
const nextSource=liveSource(paper,revised).text.replace(removed.en,'').replace('\\section{Extra findings}\n'+sectionBody.en,'')
 .replace('\\section{Observations}\n','\\section{Observations}\nNew evidence appears here.\n\n');
applySource(revised,paper,'full',nextSource,'Test');
const nextPaper=revised.sourceManuscript;
revised.baseline=structuredClone(revised.blocks);
for(const item of Object.values(revised.removedBlocks))item.baseline={en:'',zh:'',sync:'en-updated'};
const structuralBefore=JSON.stringify(revised);
rows=comparisonRows(nextPaper,revised,selected);
row=rows.find(row=>row.block.id===removed.id);
assert(row.removed);assert.equal(row.baseline.en,retained.blocks[removed.id].en);
root=render(row);
assert(root.querySelector('del').textContent.includes('will be removed'));
assert.equal(root.querySelectorAll('[contenteditable="true"]').length,0);passed++;
const added=rows.find(row=>row.content.en==='New evidence appears here.');
assert(added&&!added.baseline.en&&!added.removed);assert(render(added).querySelector('ins'));passed++;
assert(rows.find(row=>row.block.id===section.id).removed);
assert(comparisonChapters(nextPaper,revised,rows,selected).some(item=>item[0]===section.chapter&&item[1]==='Extra findings'));
assert(!comparisonRows(nextPaper,revised).some(row=>row.removed),'LAST after retention must not show older removed paragraphs');passed++;
const foreign={...selected,manuscriptId:'different-paper'};
rows=comparisonRows(paper,live,foreign);
assert.equal(new Set(rows.map(row=>row.block.id)).size,rows.length,'imports can reuse parser IDs without aliasing unrelated paragraphs');
assert(rows.filter(row=>!row.removed).every(row=>!row.baseline.en&&!row.baseline.zh));
assert(rows.filter(row=>row.removed).every(row=>row.commentsId===undefined));passed++;
assert.equal(JSON.stringify(revised),structuralBefore);
assert.equal(JSON.stringify(live),before);
console.log(JSON.stringify({passed,savedContentsBaseline:true,currentAnnotationsOnly:true,independentToggles:true,structuralDiff:true,sourceUnchanged:true}));
