import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import ts from 'typescript';

const modules=new Map();
function moduleUrl(filename){
 filename=path.resolve(filename);if(modules.has(filename))return modules.get(filename);
 let source=ts.transpileModule(fs.readFileSync(filename,'utf8'),{compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.ESNext}}).outputText;
 source=source.replace(/(\bfrom\s*|\bimport\s*)(['"])([^'"\n]+)\2/g,(_,prefix,quote,specifier)=>prefix+JSON.stringify(specifier.startsWith('.')?moduleUrl(path.resolve(path.dirname(filename),specifier+(path.extname(specifier)?'':'.ts'))):import.meta.resolve(specifier)));
 const url='data:text/javascript;base64,'+Buffer.from(source).toString('base64');modules.set(filename,url);return url;
}
const {parseManuscript,enrichManuscript,isSourceMetadata,isReadingBlock,currentReferences,chapterSource,SOURCE_INDEX_VERSION}=await import(moduleUrl('lib/manuscript.ts'));
const {applySource,liveSource}=await import(moduleUrl('lib/source-edit.ts'));
const {comparisonRows,savedComparison}=await import(moduleUrl('lib/version-comparison.ts'));
const {reviewRows,reviewSummary}=await import(moduleUrl('lib/review-state.ts'));
const source=String.raw`\documentclass{article}
\title{Independent measurements}\author{A. Researcher}
\begin{document}\maketitle
\section{Evidence}\label{sec:measurements}

% A label is a source anchor, not a paragraph.
\begin{table}\caption{Observed values}\begin{tabular}{cc}Signal & Value \\ A & 1\end{tabular}\end{table}
\label {tab:values}

Visible text after the table refers to \ref{sec:measurements}.
\section{Limitations}
\label{sec:limitations}

Text around the signal $z$ is retained. Its representation is
\begin{equation}z=a+jb\label{eq:signal}\end{equation}
where $a$ and $b$ are real-valued components.
\end{document}`;
const makeState=paper=>{
 const blocks=Object.fromEntries(paper.blocks.map(block=>[block.id,{en:block.en,zh:'',sync:'en-updated'}]));
 return {manuscriptId:'specimen',blocks,baseline:structuredClone(blocks),comments:[],checkpoint:{id:'v1',label:'Before table edit',createdAt:'earlier'},recentOps:[]};
};
let passed=0;
for(const value of [String.raw`\label{arbitrary:key}`,String.raw`\label {key with spaces} % comment`,'\\label{one}\n\\label{two}',String.raw`{\label{scoped}}`,String.raw`\noindent\label{heading}\vspace*{1em}`,String.raw`\setlength{\parskip}{1em}`])assert(isSourceMetadata(value),value);
for(const value of ['',String.raw`\label{key} Visible text`,String.raw`\unknown{Visible text}`,String.raw`\toString`,String.raw`\constructor`,String.raw`\\label{literal text}`,String.raw`$x=1$`,String.raw`\hypertarget{key}{Visible text}`,String.raw`{\label{key}Body}`])assert(!isSourceMetadata(value),value);passed++;
let paper=parseManuscript(source,'measurements.tex');
const metas=paper.blocks.filter(block=>block.type==='metadata');
assert.equal(metas.length,3);
const heading=paper.blocks.find(block=>block.type==='section'&&block.en==='Evidence');
const limits=paper.blocks.find(block=>block.type==='section'&&block.en==='Limitations');
const table=paper.blocks.find(block=>block.type==='table');
assert.equal(metas[0].referenceOwner,heading.id);assert.equal(metas[1].referenceOwner,table.id);assert.equal(metas[2].referenceOwner,limits.id);
assert(metas.every(block=>!isReadingBlock(block)));
assert(paper.blocks.some(block=>block.en.startsWith('Visible text after')));passed++;
let state=makeState(paper);
assert.equal(liveSource(paper,state).text,source);
assert(chapterSource(paper,state,heading.chapter).includes('\\label{sec:measurements}'));
let refs=currentReferences(paper,state);
assert.equal(refs['sec:measurements'].block,heading.id);
assert.equal(refs['tab:values'].block,table.id);assert.equal(refs['tab:values'].number,1);
assert.equal(refs['sec:limitations'].block,limits.id);passed++;
const renamed=structuredClone(state);renamed.blocks[metas[0].id].en='\\label{sec:renamed}';
refs=currentReferences(paper,renamed);
assert(!refs['sec:measurements']);assert.equal(refs['sec:renamed'].block,heading.id);
assert.equal(paper.original,source);passed++;

const paragraph=paper.blocks.find(block=>block.en.startsWith('Visible text after'));
state.blocks[paragraph.id].zh='表格后的说明保留。';state.blocks[paragraph.id].sync='aligned';
state.baseline=structuredClone(state.blocks);
state.comments=[{id:'note',blockId:paragraph.id,lang:'en',quote:'Visible text',body:'Check the measurements.',actor:'本人',createdAt:'now',resolvedAt:'now',resolution:'Verified.'}];
const oldPaper=paper,before=structuredClone(state);
const replacement=source.replace('A & 1','A & 2');
applySource(state,paper,'full',replacement,'Test');paper=state.sourceManuscript;
assert.equal(liveSource(paper,state).text,replacement);
assert.deepEqual(state.comments,before.comments);
for(const block of oldPaper.blocks.filter(block=>block.type!=='table')){
 assert(paper.blocks.some(next=>next.id===block.id),block.id);
 assert.deepEqual(state.blocks[block.id],before.blocks[block.id],block.id);
 assert.deepEqual(state.baseline[block.id],before.baseline[block.id],block.id);
}
assert.deepEqual(comparisonRows(paper,state).filter(row=>row.content.en!==row.baseline.en||row.content.zh!==row.baseline.zh).map(row=>row.block.id),[table.id]);
assert.equal(currentReferences(paper,state)['sec:measurements'].block,heading.id);
assert.equal(currentReferences(paper,state)['tab:values'].block,table.id);passed++;
const once=JSON.stringify(state.blocks);
applySource(state,paper,'full',replacement,'Test');paper=state.sourceManuscript;
assert.equal(JSON.stringify(state.blocks),once,'repeated replacement must retain identities, translations and sync states');
assert.deepEqual(state.comments,before.comments);passed++;

const legacy=structuredClone(paper);delete legacy.sourceIndexVersion;
for(const block of legacy.blocks.filter(block=>block.type==='metadata')){block.type='paragraph';delete block.referenceOwner;}
const legacyBytes=JSON.stringify(legacy),repaired=enrichManuscript(legacy);
assert.equal(repaired.sourceIndexVersion,SOURCE_INDEX_VERSION);
assert.equal(JSON.stringify(legacy),legacyBytes,'legacy enrichment must be read-only');
assert.deepEqual(repaired.blocks.map(block=>block.id),legacy.blocks.map(block=>block.id));
assert.equal(repaired.original,legacy.original);
assert.equal(liveSource(repaired,state).text,replacement);
assert(repaired.blocks.filter(block=>block.type==='metadata').every(block=>block.referenceOwner));
assert.deepEqual(enrichManuscript(repaired),repaired);passed++;
const legacyState=structuredClone(state);
for(const block of metas)legacyState.baseline[block.id]={en:'',zh:'',sync:'en-updated'};
assert(comparisonRows(repaired,legacyState).every(row=>row.block.type!=='metadata'));
assert(reviewRows(repaired,legacyState).every(row=>row.block.type!=='metadata'));
assert.deepEqual(reviewSummary(repaired,legacyState).changed_blocks,[table.id]);passed++;

const missing=structuredClone(legacy);
missing.blocks=missing.blocks.filter(block=>!isSourceMetadata(block.en));
missing.textCoverageVersion=1;
const recovered=enrichManuscript(missing);
assert.equal(recovered.blocks.filter(block=>block.type==='metadata').length,3);
assert.equal(liveSource(recovered,state).text,replacement);
assert.equal(currentReferences(recovered,state)['sec:measurements'].block,heading.id);passed++;
const historical=savedComparison({id:'old',label:'Earlier',createdAt:'earlier'},legacy,legacyState);
assert(comparisonRows(repaired,state,historical).every(row=>row.block.type!=='metadata'&&!isSourceMetadata(row.block.en)));
legacyState.removedBlocks={orphan:{block:{...metas[0],type:'paragraph'},content:before.blocks[metas[0].id],baseline:before.blocks[metas[0].id]}};
assert(reviewRows(repaired,legacyState).every(row=>row.block.type!=='metadata'&&!isSourceMetadata(row.block.en)));passed++;
assert(isReadingBlock(metas[0],{en:metas[0].en,zh:'Previously entered author text'}));
assert(isReadingBlock(metas[0],{en:'Visible text entered later',zh:''}));
assert(isReadingBlock(metas[0],{en:'',zh:''},{en:'',zh:'Deleted author text'}));passed++;
const prose=paper.blocks.filter(block=>block.type==='paragraph').map(block=>block.en).join('\n');
assert(prose.includes('Its representation is'));assert(prose.includes('where $a$ and $b$'));
assert(isReadingBlock({id:'unknown',type:'paragraph',en:'\\custom{Visible}',zh:'',start:0,end:16,chapter:'x'}));passed++;
console.log(JSON.stringify({passed,sourceOnlyMetadata:true,tableOnlyReplacement:true,legacyReadOnly:true,sourcePreserved:true,referencesPreserved:true}));
