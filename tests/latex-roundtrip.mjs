import assert from 'node:assert/strict';
import {parseHTML} from 'linkedom';
import {renderBlock,serialize,tables} from '../lib/latex.ts';
import {manuscriptFixture} from './manuscript-fixture.mjs';
const seed=manuscriptFixture();
const {window,document}=parseHTML('<html><body></body></html>');globalThis.Node=window.Node;
let total=0,cells=0,mathErrors=[];
for(const b of seed.blocks){for(const lang of ['en','zh']){
 const raw=b[lang],el=document.createElement('div');el.innerHTML=renderBlock(raw,b.type,seed,b.number);
 if(!['table','figure'].includes(b.type)){assert.equal(serialize(el),raw,`Round-trip ${b.id} ${lang}`);total++;}
 if(b.type==='table'){for(const table of tables(raw))for(const row of table.rows)for(const cell of row){const ce=document.createElement('div');ce.innerHTML=renderBlock(cell.text,'paragraph',seed);assert.equal(serialize(ce),cell.text,`Cell ${b.id}`);cells++;}assert(el.querySelector('table'),b.id+' no table');}
 if(b.type==='figure'){assert(el.querySelector('img'),b.id+' no image');}
 if(el.querySelector('.katex-error'))mathErrors.push({id:b.id,lang,errors:Array.from(el.querySelectorAll('.katex-error')).map(x=>x.textContent)});
}}
assert.equal(mathErrors.length,0,JSON.stringify(mathErrors));
let pos=0,result='';for(const b of seed.blocks){assert(b.start>=pos);result+=seed.original.slice(pos,b.start)+b.en;pos=b.end;}result+=seed.original.slice(pos);assert.equal(result,seed.original);
console.log(JSON.stringify({roundtrips:total,tableCells:cells,formulasWithErrors:mathErrors.length,sourceExact:true}));

const paragraph=seed.blocks.find(block=>block.type==='paragraph');
const annotated=document.createElement('div');
annotated.innerHTML=renderBlock(paragraph.en,paragraph.type,seed)+'<button class="annotation-pin origin-ai" data-ignore="true" contenteditable="false">AI</button><button class="annotation-pin origin-human completed" data-ignore="true" contenteditable="false">人</button>';
assert.equal(serialize(annotated),paragraph.en,'Annotation source labels must stay outside LaTeX');
