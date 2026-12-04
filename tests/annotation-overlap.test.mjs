import assert from 'node:assert/strict';
import fs from 'node:fs';
import {pathToFileURL} from 'node:url';
import ts from 'typescript';
import { parseHTML } from 'linkedom';
import { renderBlock, renderRevision, serialize } from '../lib/latex.ts';
import { manuscriptFixture } from './manuscript-fixture.mjs';
const asModule = source => 'data:text/javascript;base64,' + Buffer.from(ts.transpileModule(source, {compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.ESNext}}).outputText).toString('base64');
const commentsUrl = asModule(fs.readFileSync('lib/comments.ts','utf8'));
const identityUrl = asModule(fs.readFileSync('lib/annotation-identity.ts','utf8').replace('"./comments"', JSON.stringify(commentsUrl)));
const { markComments, annotationText, annotationTargets } = await import(asModule(fs.readFileSync('lib/annotation-dom.ts','utf8').replace('"./annotation-identity"',JSON.stringify(identityUrl)).replace('"./comments"', JSON.stringify(commentsUrl)).replace('"./latex"',JSON.stringify(pathToFileURL(process.cwd()+'/lib/latex.ts').href)).replace('"diff"',JSON.stringify(import.meta.resolve('diff')))));
const {window,document} = parseHTML('<html><body></body></html>');
globalThis.Node = window.Node;
const make = (id, quote, extra={}) => ({id,blockId:'b1',lang:'en',quote,body:id,actor:'本人',createdAt:'2026-11-09T00:00:00Z',...extra});
let passed=0;
function fixture(raw, comments, diffBase, options={}) {
 const root=document.createElement('div');
 const type=options.type||'paragraph';
 const ctx={cites:{},refs:{}};
 root.innerHTML=renderRevision(raw,diffBase??raw,type,ctx,12);
 const before=annotationText(root);
 const sourceBefore=serialize(root);
 markComments(root,comments,{baseline:diffBase,...options});
 assert.equal(serialize(root),sourceBefore);
 assert.equal(annotationText(root),before,'Decorations must not enter the quote text');
 if(!diffBase) assert.equal(serialize(root),raw,'Decorations must not alter LaTeX');
 return root;
}
function highlighted(root,id){return [...root.querySelectorAll('mark')].filter(el=>el.dataset.comment===id).map(el=>annotationText(el)).join('');}
function countPins(root,id){return [...root.querySelectorAll('.annotation-pin')].filter(el=>el.dataset.comment===id).length;}
const raw='Alpha \\textbf{beta gamma} delta \\emph{epsilon} zeta.';
const small=make('small','beta gamma');
const big=make('big','Alpha beta gamma delta epsilon zeta.');
for(const order of [[small,big],[big,small]]){
 const root=fixture(raw,order);
 assert.equal(highlighted(root,'small'),small.quote);
 assert.equal(highlighted(root,'big'),big.quote);
 assert.equal(countPins(root,'small'),1);assert.equal(countPins(root,'big'),1);
 assert(root.querySelector('mark[data-comment="big"] mark[data-comment="small"]'));
 assert.equal(root.querySelectorAll('button button').length,0);
}passed++;
const crossing=[make('one','Alpha beta gamma'),make('two','gamma delta epsilon',{origin:'ai'}),make('three','delta epsilon zeta.',{resolvedAt:'2026-11-09T01:00:00Z'})];
let root=fixture(raw,crossing);
for(const c of crossing){assert.equal(highlighted(root,c.id),c.quote);assert.equal(countPins(root,c.id),1);}
assert(root.querySelector('mark.origin-ai'));assert(root.querySelector('mark.completed'));assert(root.querySelector('mark mark'));passed++;
root=fixture('repeat and repeat.',[make('first','repeat',{suffix:' and'}),make('second','repeat',{prefix:' and '}),make('same','repeat',{prefix:' and '})]);
assert.equal(highlighted(root,'first'),'repeat');assert.equal(highlighted(root,'second'),'repeat');
assert(root.querySelector('mark[data-comment="same"] mark[data-comment="second"]')||root.querySelector('mark[data-comment="second"] mark[data-comment="same"]'));
assert.equal(root.querySelectorAll('.annotation-pin').length,3);passed++;
root=fixture('甲乙丙丁戊。',[make('zh-outer','甲乙丙丁戊。',{lang:'zh'}),make('zh-inner','乙丙',{lang:'zh'}),make('zh-cross','丙丁戊',{lang:'zh'})]);
assert.equal(highlighted(root,'zh-outer'),'甲乙丙丁戊。');assert(root.querySelector('mark mark mark'));passed++;
root=fixture('Current text.',[make('deleted','Current',{deletedAt:'today'}),make('archived','Current',{archivedIn:'v1'}),make('missing','Old wording'),make('whole','')]);
assert.equal(root.querySelectorAll('mark').length,0);assert.equal(root.querySelectorAll('.annotation-pin').length,2);assert.equal(countPins(root,'missing'),1);assert.equal(countPins(root,'whole'),1);passed++;
root=fixture('Alpha NEW gamma.',[make('new','Alpha NEW gamma.'),make('inside','NEW')],'Alpha OLD gamma.');
assert.equal(highlighted(root,'new'),'Alpha NEW gamma.');assert.equal(highlighted(root,'inside'),'NEW');assert.equal(root.querySelector('del').querySelectorAll('mark').length,0);passed++;

const beforeEdit='The model uses the old detector for ships. The last sentence remains.';
const afterEdit='The model uses the revised model for ships. The last sentence remains.';
const editedNote=make('edited','old detector',{prefix:'The model uses the ',suffix:' for ships.',anchorSource:beforeEdit});
root=fixture(afterEdit,[editedNote],beforeEdit);
assert.equal(highlighted(root,'edited'),'old detector');
assert(root.querySelector('del mark[data-comment="edited"]'));
assert(annotationTargets(root,editedNote).every(el=>el.classList.contains('annotation-highlight')));passed++;
root=fixture(afterEdit,[editedNote]);
assert.equal(highlighted(root,'edited'),'revised model');
assert.equal(countPins(root,'edited'),1);passed++;

const oldSentence='Feature alignment uses contrastive learning within target regions.';
const newSentence='ROI feature alignment promotes consistency within ship regions.';
const sentenceNote=make('sentence',oldSentence,{prefix:'First sentence. ',suffix:' Last sentence.',anchorSource:'First sentence. '+oldSentence+' Last sentence.'});
root=fixture('First sentence. '+newSentence+' Last sentence.',[sentenceNote]);
assert.equal(highlighted(root,'sentence'),newSentence);
assert(!highlighted(root,'sentence').includes('First sentence'));passed++;

const duplicateNote=make('duplicate','old value',{prefix:'Alpha ',suffix:'. Beta old value.',anchorSource:'Alpha old value. Beta old value. End.'});
root=fixture('Inserted lead. Alpha new value. Beta old value. End.',[duplicateNote]);
assert.equal(highlighted(root,'duplicate'),'new value');passed++;

const chineseBefore='第一句。特征对齐采用目标区域内的对比学习监督。最后一句。';
const chineseAfter='第一句。ROI 特征对齐促进舰船区域内的幅相一致性。最后一句。';
const chineseNote=make('zh-edited','特征对齐采用目标区域内的对比学习监督。',{lang:'zh',prefix:'第一句。',suffix:'最后一句。',anchorSource:chineseBefore});
root=fixture(chineseAfter,[chineseNote]);
assert.equal(highlighted(root,'zh-edited'),'ROI 特征对齐促进舰船区域内的幅相一致性。');passed++;

root=fixture('The beta~gamma term uses $x^2$ and \\textbf{bold words}.',[
 make('spacing','beta gamma'),make('tex-math','$x^2$'),make('tex-format','\\textbf{bold words}')
]);
assert.equal(highlighted(root,'spacing').replace(/\s/g,' '),'beta gamma');
assert(highlighted(root,'tex-math').includes('x'));
assert.equal(highlighted(root,'tex-format'),'bold words');passed++;

const inlineMath='Use $x^2 + y = z$ in the loss.';
const mathSentence=make('math-sentence','Use $x^2 + y = z$ in the loss');
const wholeFormula=make('formula','$x^2 + y = z$',{origin:'ai'});
const partOfFormula=make('math-term','y=z');
root=fixture(inlineMath,[partOfFormula,wholeFormula,mathSentence]);
const formulaHighlight=root.querySelector('.katex-html mark[data-comment="formula"]');
assert(formulaHighlight?.querySelector('.base'));
assert.equal(root.querySelectorAll('.katex-html mark[data-comment="formula"]').length,1);
assert.equal(highlighted(root,'math-sentence'),'Use x2+y=z in the loss');
assert.equal(highlighted(root,'math-term'),'y=z');
assert(formulaHighlight.closest('mark[data-comment="math-sentence"]'));
assert.equal(countPins(root,'formula'),1);
assert(!root.querySelector('.annotation-pin[data-comment="formula"]').closest('.base,[aria-hidden="true"]'));
passed++;

const equation=String.raw`\begin{equation}\frac{a+b}{c}=d\end{equation}`;
const previousEquation=String.raw`\begin{equation}\frac{a-b}{c}=d\end{equation}`;
const equationNote=make('equation',String.raw`$\frac{a+b}{c}=d$`);
const previousEquationNote=make('previous-equation',String.raw`$\frac{a-b}{c}=d$`,{resolvedAt:'2026-11-09T01:00:00Z'});
root=fixture(equation,[equationNote,previousEquationNote],previousEquation,{type:'math'});
for(const [revision,note] of [['ins',equationNote],['del',previousEquationNote]]) {
 const rendered=root.querySelector(revision);
 const marks=rendered.querySelectorAll(`mark[data-comment="${note.id}"]`);
 assert.equal(marks.length,1);
 assert(marks[0].querySelector('.mfrac'));
 assert.equal(countPins(rendered,note.id),1);
 assert.equal(rendered.querySelector('.equation-number').textContent,'(12)');
 assert(!rendered.querySelector('.equation-number').closest('mark'));
}
passed++;

const absentNote=make('removed-reference','obsolete phrase',{prefix:'Before ',anchorSource:'Before obsolete phrase after. Last sentence.'});
root=fixture('Before after. Last sentence.',[absentNote]);
assert.equal(highlighted(root,'removed-reference'),'');
const absentTargets=annotationTargets(root,absentNote);
assert.equal(absentTargets.length,1);
assert(absentTargets[0].classList.contains('annotation-pin'));
assert.equal(absentTargets[0].dataset.anchorStatus,'missing');
assert(absentTargets[0].nextSibling.textContent.startsWith('after.'));
assert(!absentTargets.includes(root));passed++;

root=fixture(afterEdit,[editedNote,make('edited-small','detector',{anchorSource:beforeEdit})],beforeEdit);
assert.equal(highlighted(root,'edited'),'old detector');
assert.equal(highlighted(root,'edited-small'),'detector');
assert(root.querySelector('del mark mark'));
assert.equal(countPins(root,'edited'),1);
assert.equal(countPins(root,'edited-small'),1);passed++;

root=fixture('First. Replace final wording. End.',[make('snapshot','old phrase',{anchorSource:'First. Replace old phrase. End.'})],undefined,{baseline:'First. Replace revised phrase. End.'});
assert.equal(highlighted(root,'snapshot'),'final wording');passed++;

const wholeNote=make('block-reference','');
const missingNote=make('unknown-reference','Unrecoverable old wording');
root=fixture('Current paragraph.',[wholeNote,missingNote]);
assert.deepEqual(annotationTargets(root,wholeNote),[root]);
assert(annotationTargets(root,missingNote)[0].classList.contains('annotation-pin'));
assert(!annotationTargets(root,missingNote).includes(root));passed++;

const seed=manuscriptFixture();
let checked=0;
for(const block of seed.blocks){for(const lang of ['en','zh']){
 if(['table','figure'].includes(block.type))continue;
 const root=document.createElement('div');root.innerHTML=renderBlock(block[lang],block.type,seed,block.number);
 const text=annotationText(root);if(!text)continue;
 const notes=[make('outer',text,{lang}),make('inner',text.slice(Math.floor(text.length/3),Math.max(Math.floor(text.length/3)+1,Math.floor(2*text.length/3))),{lang})];
 markComments(root,notes);assert.equal(highlighted(root,'outer'),text,block.id+lang);assert.equal(serialize(root),block[lang],block.id+lang);checked++;
}}passed++;
console.log(JSON.stringify({passed,manuscriptBlocks:checked,nestingCrossingAndSourceExact:true}));
