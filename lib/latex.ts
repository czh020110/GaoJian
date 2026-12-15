import katex from 'katex';
import {diffArrays} from 'diff';
import {changeAuthors,uniqueChangeAuthors} from './change-authors.mjs';
import type {ChangeTracking,ChangeAuthor,SourceRange} from './types';
export type DiffTracking={base?:ChangeTracking;current?:ChangeTracking;updatedAt?:string;humanAttributionOnly?:true};
const trackedAuthors = (tracking: DiffTracking | undefined, kind: 'add' | 'delete', start: number, end: number) =>
  changeAuthors(tracking?.base, tracking?.current, kind, start, end, !tracking?.humanAttributionOnly);
const attribution=(authors:ChangeAuthor[],tracking?:DiffTracking)=>` data-edit-authors="${esc(JSON.stringify(authors))}"${tracking?.updatedAt?` data-edit-updated-at="${esc(tracking.updatedAt)}"`:''}`;
export const esc=(s:string)=>s.replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]!));
export type RenderContext={
  cites:Record<string,number>;
  refs:Record<string,{block:string;number:any;type:string}>;
  bibliography?:Record<string,any>;
  baselineCitations?:Pick<RenderContext,"cites"|"bibliography">;
  assetId?:string;
  assetEndpoint?:string;
  assetFiles?:string[];
  humanAttributionOnly?:true;
};
export function baselineRenderContext(ctx: RenderContext): RenderContext {
  return ctx.baselineCitations ? { ...ctx, ...ctx.baselineCitations } : ctx;
}
export function group(s:string,pos:number){if(s[pos]!=='{')return null;let d=1,i=pos+1;for(;i<s.length&&d;i++){if(s[i]==='\\'){i++;continue;}if(s[i]==='{')d++;else if(s[i]==='}')d--;}return {start:pos+1,end:i-1,next:i,text:s.slice(pos+1,i-1)};}
const raw=(s:string)=>`<span hidden data-raw="${esc(s)}" contenteditable="false"></span>`;
const wrap=(pre:string,post:string,body:string,cls='',tag='span')=>`<${tag} data-prefix="${esc(pre)}" data-suffix="${esc(post)}" class="${cls}">${body}</${tag}>`;
function atom(s:string,html:string,cls='',attrs=''){return `<span contenteditable="false" data-raw="${esc(s)}" class="latex-atom ${cls}" ${attrs}>${html}</span>`;}
export function math(s:string,display=false){try{return katex.renderToString(s.replace(/\\label\s*\{[^}]*\}/g,''),{displayMode:display,throwOnError:false,strict:'ignore',trust:false,output:'htmlAndMathml',macros:{'\\bm':'\\boldsymbol{#1}'}});}catch{return `<span class="math-error">${esc(s)}</span>`;}}
const conflictMark = (html: string) => '<mark class="merge-conflict-text">' + html + '</mark>';
const hasConflict = (ranges: readonly SourceRange[] | undefined, start: number, end: number) =>
  ranges?.some(range => Math.max(start, range.start) < Math.min(end, range.end));

function highlightedSourceText(text: string, offset: number, ranges: readonly SourceRange[] | undefined) {
  if (!ranges?.length) return esc(text);
  let html = "", cursor = 0;
  for (const range of ranges) {
    const start = Math.max(cursor, range.start - offset);
    const end = Math.min(text.length, range.end - offset);
    if (start >= end) continue;
    html += esc(text.slice(cursor, start)) + conflictMark(esc(text.slice(start, end)));
    cursor = end;
  }
  return html + esc(text.slice(cursor));
}

export function inline(s:string,ctx:RenderContext,conflicts?:readonly SourceRange[],offset=0):string{
 let out='',i=0;
 const visibleAtom = (html: string, end: number) => hasConflict(conflicts, offset + i, offset + end) ? conflictMark(html) : html;
 while(i<s.length){
  if(s[i]==='%'){const j=s.indexOf('\n',i);const end=j<0?s.length:j+1;out+=raw(s.slice(i,end));i=end;continue;}
  if(s[i]==='$'||s.startsWith('\\(',i)||s.startsWith('\\[',i)){
   const open=s[i]==='$'?(s.startsWith('$$',i)?'$$':'$'):s.slice(i,i+2),close=open==='\\('? '\\)':open==='\\['?'\\]':open;let end=s.indexOf(close,i+open.length);if(end<0)end=s.length-open.length;
   const full=s.slice(i,end+close.length);out+=visibleAtom(atom(full,math(s.slice(i+open.length,end),open==='$$'||open==='\\['),'math-inline','data-atom="math" title="双击编辑公式"'),end+close.length);i=end+close.length;continue;
  }
  if(s[i]==='\\'){
   if(s[i+1]&&/[%&#_${}]/.test(s[i+1])){out+=visibleAtom(atom(s.slice(i,i+2),esc(s[i+1]),'escaped'),i+2);i+=2;continue;}
   if(s.startsWith('\\,',i)){out+=atom('\\,','&thinsp;');i+=2;continue;}
   if(s.startsWith('\\\\',i)){out+=atom('\\\\','<br/>');i+=2;continue;}
   const cm=/^\\([A-Za-z]+\*?)/.exec(s.slice(i));if(!cm){out+=highlightedSourceText(s[i],offset+i,conflicts);i++;continue;}
   const name=cm[1];let j=i+cm[0].length;
   if(s[j]==='['){const e=s.indexOf(']',j);if(e>=0)j=e+1;}
   const g=group(s,j);
   if(['label','hypertarget','vspace','hspace','setlength'].includes(name)&&g){let end=g.next;if(['hypertarget','setlength'].includes(name)){const g2=group(s,end);if(g2)end=g2.next;}out+=raw(s.slice(i,end));i=end;continue;}
   if(['centering','small','footnotesize','scriptsize','noindent','normalsize','vfill'].includes(name)){out+=raw(cm[0]);i+=cm[0].length;continue;}
   if((name==='textsuperscript'||name==='tnote')&&g){out+=wrap(s.slice(i,g.start),'}',inline(g.text,ctx,conflicts,offset+g.start),'','sup');i=g.next;continue;}
   if(['textbf','textit','emph','underline','uline','textrm','textsf','texttt','mbox','makecell'].includes(name)&&g){out+=wrap(s.slice(i,g.start),'}',inline(g.text,ctx,conflicts,offset+g.start),['textbf'].includes(name)?'tex-bold':['textit','emph'].includes(name)?'tex-italic':['underline','uline'].includes(name)?'tex-underline':'');i=g.next;continue;}
   if(name==='textcolor'&&g){const g2=group(s,g.next);if(g2){out+=wrap(s.slice(i,g2.start),'}',inline(g2.text,ctx,conflicts,offset+g2.start),g.text==='red'?'authored-red':'');i=g2.next;continue;}}
   if(name==='IEEEPARstart'&&g){const g2=group(s,g.next);if(g2){out+=visibleAtom(atom(s.slice(i,g2.next),esc(g.text+g2.text),'dropstart','data-atom="latex"'),g2.next);i=g2.next;continue;}}
   if(name.startsWith('cite')&&g){
    const links=g.text.split(',').map(value=>{
     const key=value.trim();
     const number=Object.hasOwn(ctx.cites,key)?ctx.cites[key]:'?';
     return `<a class="citation" data-cite="${esc(key)}" title="${esc(ctx.bibliography?.[key]?.title||key)}">[${number}]</a>`;
    });
    out+=visibleAtom(atom(s.slice(i,g.next),links.join(', ')),g.next);i=g.next;continue;
   }
   if(['ref','eqref'].includes(name)&&g){const r=ctx.refs[g.text];out+=visibleAtom(atom(s.slice(i,g.next),`<a class="cross-ref" data-target="${esc(r?.block||'')}">${name==='eqref'?'(':''}${esc(String(r?.number||g.text))}${name==='eqref'?')':''}</a>`),g.next);i=g.next;continue;}
   if(['LaTeX','TeX','times','pm','checkmark'].includes(name)){out+=visibleAtom(atom(cm[0],({LaTeX:'LaTeX',TeX:'TeX',times:'×',pm:'±',checkmark:'✓'} as any)[name]),i+cm[0].length);i+=cm[0].length;continue;}
   if(name==='item'){out+=visibleAtom(atom(cm[0],'• '),i+cm[0].length);i+=cm[0].length;continue;}
   if(['begin','end'].includes(name)&&g){out+=raw(s.slice(i,g.next));i=g.next;continue;}
   // Preserve unsupported macros as atomic, editable source; never discard them.
   if(g){out+=visibleAtom(atom(s.slice(i,g.next),inline(g.text,ctx),'unknown-command','data-atom="latex"'),g.next);i=g.next;continue;}
   out+=visibleAtom(atom(cm[0],esc(name),'unknown-command','data-atom="latex"'),i+cm[0].length);i+=cm[0].length;continue;
  }
  if(s[i]==='{'){const g=group(s,i);if(g){out+=wrap('{','}',inline(g.text,ctx,conflicts,offset+g.start));i=g.next;continue;}}
  if(s[i]==='~'){out+=visibleAtom(atom('~','&nbsp;'),i+1);i++;continue;}
  let j=i+1;while(j<s.length&&!['\\','$','%','{','~'].includes(s[j]))j++;out+=highlightedSourceText(s.slice(i,j),offset+i,conflicts);i=j;
 }
 return out;
}
export function serialize(node:Node):string{
 if(node.nodeType===Node.TEXT_NODE)return (node.textContent||'').replace(/\u00a0/g,' ').replace(/[\\%&#_${}~^]/g,c=>({'\\':'\\textbackslash{}','~':'\\textasciitilde{}','^':'\\textasciicircum{}'}[c]||'\\'+c));
 if(node.nodeType!==Node.ELEMENT_NODE)return '';
 const el=node as HTMLElement;if(el.dataset.ignore!==undefined)return '';if(el.dataset.raw!==undefined)return el.dataset.raw;
 let inner=Array.from(el.childNodes).map(serialize).join('');if(el.tagName==='BR')inner='\n';if(el.tagName==='DIV'&&el.parentElement?.isContentEditable&&el.previousSibling)inner='\n'+inner;
 return (el.dataset.prefix||'')+inner+(el.dataset.suffix||'');
}
export function figureParts(s:string){const m=/\\caption(?:\[[^\]]*\])?\{/.exec(s);const g=m?group(s,m.index+m[0].length-1):null;return {caption:g,images:[...s.matchAll(/\\includegraphics(?:\[[^\]]*\])?\{([^}]+)\}/g)].map(m=>m[1])};}
export const imagePath=(p:string)=>'/figures/'+encodeURIComponent(p.replace(/^figures\//,'').replace(/\.pdf$/i,'.webp'));
export type Cell={start:number;end:number;text:string;colSpan:number;rowSpan:number};
export function tables(s:string){
 const result:{rows:Cell[][]}[]=[];const re=/\\begin\{tabular(\*?)\}/g;let m;
 while((m=re.exec(s))){let pos=m.index+m[0].length;const groups=m[1]?2:1;for(let g=0;g<groups;g++){while(/\s/.test(s[pos]||'x'))pos++;const a=group(s,pos);if(a)pos=a.next;}
 const end=s.indexOf('\\end{tabular'+m[1]+'}',pos);if(end<0)continue;
 const rows:Cell[][]=[];let row:Cell[]=[],cell=pos,depth=0,i=pos;
 const add=(e:number)=>{
  let a=cell,b=e;
  // Strip layout directives and comments outside semantic cell content.
  let changed=true;while(changed){changed=false;const lead=/^(?:\s+|%[^\n]*(?:\n|$)|\\(?:toprule|midrule|bottomrule|hline|addlinespace)(?:\[[^\]]*\])?|\\cmidrule(?:\([^)]*\))?\{[^}]*\})/.exec(s.slice(a,b));if(lead){a+=lead[0].length;changed=true;}}
  while(b>a&&/\s/.test(s[b-1]))b--;
  let colSpan=1,rowSpan=1,text=s.slice(a,b);
  const multi=/^\\(multicolumn|multirow)\{/.exec(text);
  if(multi){let x=group(s,a+multi[0].length-1);if(x){const count=parseInt(x.text)||1;let y=group(s,x.next);if(y){let z=group(s,y.next);if(z){if(multi[1]==='multicolumn')colSpan=count;else rowSpan=count;a=z.start;b=z.end;text=z.text;}}}}
  row.push({start:a,end:b,text,colSpan,rowSpan});
 };
 for(;i<end;i++){
  if(s[i]==='%'&&s[i-1]!=='\\'){const j=s.indexOf('\n',i);i=j<0?end:j;continue;}
  if(s[i]==='\\'&&s[i+1]==='\\'&&depth===0){add(i);if(row.some(c=>c.text))rows.push(row);row=[];i++;cell=i+1;if(s[cell]==='['){const j=s.indexOf(']',cell);if(j>=0){i=j;cell=j+1;}}continue;}
  if(s[i]==='\\'){i++;continue;}
  if(s[i]==='{')depth++;else if(s[i]==='}')depth--;else if(s[i]==='&'&&depth===0){add(i);cell=i+1;}
 }
 if(cell<end){add(end);if(row.some(c=>c.text))rows.push(row);}result.push({rows});re.lastIndex=end+15;
 }
 return result;
}

type NoteText = { start: number; end: number; text: string };
type TableNote = { label?: NoteText; body: NoteText };

function tableNotes(source: string): TableNote[] {
 const notes: TableNote[] = [];
 if (!/\\begin\s*\{tablenotes\}/.test(source)) return notes;

 // Mask comments while keeping edit offsets in the original table source.
 const masked = source.replace(/\\[\\%]|%[^\n]*/g, token => token.startsWith('%') ? ' '.repeat(token.length) : token);
 const span = (from: number, to: number): NoteText => {
  const leadingTrimmed = masked.slice(from, to).trimStart();
  const start = to - leadingTrimmed.length;
  const end = start + leadingTrimmed.trimEnd().length;
  return { start, end, text: source.slice(start, end) };
 };

 const environments = /\\begin\s*\{tablenotes\}(?:\s*\[[^\]]*\])?([\s\S]*?)(\\end\s*\{tablenotes\})/g;
 for (const match of masked.matchAll(environments)) {
  const body = match[1];
  const end = match.index + match[0].length - match[2].length;
  const start = end - body.length;
  const items = [...body.matchAll(/\\(?:\\|item(?![A-Za-z])(?:\s*\[([^\]]*)\])?)/g)]
   .filter(item => item[0] !== '\\\\');
  if (!items.length) {
   const text = span(start, end);
   if (visibleSource(text.text)) notes.push({ body: text });
   continue;
  }
  for (const [index, item] of items.entries()) {
   const itemEnd = start + item.index + item[0].length;
   const label = item[1] ? span(itemEnd - item[1].length - 1, itemEnd - 1) : undefined;
   const text = span(itemEnd, start + (items[index + 1]?.index ?? body.length));
   if (label?.text || visibleSource(text.text)) notes.push({ label: label?.text ? label : undefined, body: text });
  }
 }
 return notes;
}

function compareTableNotes(before: TableNote[], after: TableNote[]) {
 const pairs: { before?: TableNote; after?: TableNote }[] = [];
 let removed: TableNote[] = [], added: TableNote[] = [];
 const flush = () => {
  for (let index = 0; index < Math.max(removed.length, added.length); index++) {
   pairs.push({ before: removed[index], after: added[index] });
  }
  removed = [];
  added = [];
 };
 for (const part of diffArrays(before, after, { comparator: (a, b) => a.body.text === b.body.text && a.label?.text === b.label?.text })) {
  if (part.removed) removed.push(...part.value);
  else if (part.added) added.push(...part.value);
  else {
   flush();
   for (const note of part.value) pairs.push({ before: note, after: note });
  }
 }
 flush();
 return pairs;
}

function renderTableNotes(source: string, baseline: string | undefined, ctx: RenderContext, tracking?: DiffTracking, conflicts?: readonly SourceRange[]) {
 const notes = tableNotes(source);
 const pairs = baseline === undefined ? notes.map(note => ({ before: note, after: note })) : compareTableNotes(tableNotes(baseline), notes);
 if (!pairs.length) return '';

 const renderText = (tag: 'sup' | 'span', before?: NoteText, after?: NoteText) => {
  const previous = before?.text ?? '', current = after?.text ?? '';
  if (!previous && !current) return '';
  const unchanged = previous === current || visibleSource(previous) === visibleSource(current);
  const html = after && unchanged ? inline(current, ctx, conflicts, after.start)
   : renderDiff(previous, current, ctx, tracking, before?.start, after?.start, conflicts);
  const editable = after ? ` data-edit-start="${after.start}" data-edit-end="${after.end}" contenteditable="true" spellcheck="false"` : '';
  return `<${tag}${editable}>${html}</${tag}>`;
 };
 const items = pairs.map(({ before, after }) => {
  const label = renderText('sup', before?.label, after?.label);
  const body = renderText('span', before?.body, after?.body);
  return `<li>${label}${label && body ? ' ' : ''}${body}</li>`;
 });
 return `<ul class="table-notes" role="list">${items.join('')}</ul>`;
}

function renderEquation(source: string, rendered: string, number?: number, removed = false, conflicted = false) {
 const attributes = removed ? '' : 'data-atom="equation" title="双击编辑公式"';
 const formula = atom(source,rendered,'',attributes);
 return `<div class="display-math">${conflicted ? conflictMark(formula) : formula}<span class="equation-number" data-ignore>(${number||''})</span></div>`;
}

function renderDisplayMath(source: string) {
 const environments: Record<string, string> = {
  equation: '', displaymath: '', align: 'aligned', alignat: 'alignedat',
  gather: 'gathered', multline: 'gathered',
 };
 const clean = source.replace(/(?<!\\)%[^\n]*/g, '').replace(
  /\\(begin|end)\{(equation\*?|displaymath|align\*?|alignat\*?|gather\*?|multline\*?)\}/g,
  (_, boundary: string, environment: string) => {
   const target = environments[environment.replace(/\*$/, '')];
   return target ? `\\${boundary}{${target}}` : '';
  },
 );
 return math(clean,true);
}

function renderMathBlock(value: string, number?: number, baseline?: string, tracking?:DiffTracking, conflicts?:readonly SourceRange[]) {
 const current = value ? renderDisplayMath(value) : '';
 const conflicted = hasConflict(conflicts, 0, value.length);
 if (baseline === undefined || value === baseline)
  return value ? renderEquation(value,current,number,false,conflicted) : '';
 const previous = baseline ? renderDisplayMath(baseline) : '';
 let revisions = '';
 const authorSets=diffAttribution(baseline||'',value,tracking);
 if (baseline) revisions += `<del class="math-revision" data-ignore="true" contenteditable="false" aria-label="删除的公式"${attribution(authorSets.deleted,tracking)}><span class="math-revision-sign" aria-hidden="true">−</span>${renderEquation(baseline,previous,number,true)}</del>`;
 if (value) revisions += `<ins class="math-revision" aria-label="新增的公式"${attribution(authorSets.added,tracking)}><span class="math-revision-sign" data-ignore="true" aria-hidden="true">+</span>${renderEquation(value,current,number,false,conflicted)}</ins>`;
 return `<div class="math-revisions">${revisions}</div>`;
}

export function renderBlock(s:string,type:string,ctx:RenderContext,number?:number,baseline?:string,tracking?:DiffTracking,conflicts?:readonly SourceRange[]):string{
 if(type==='math')return renderMathBlock(s,number,baseline,tracking,conflicts);
 if(!s)return '';
 if(type==='figure'){
  const {caption}=figureParts(s);
  const oldCaption=baseline?figureParts(baseline).caption:null;
  const pictures=[...s.matchAll(/\\includegraphics(?:\[([^\]]*)\])?\{([^}]+)\}/g)].map(match=>{
    const p=match[2];
    const src=ctx.assetEndpoint?ctx.assetEndpoint+'&path='+encodeURIComponent(p):ctx.assetId?'/paper-assets/'+ctx.assetId+'/'+p.split('/').map(encodeURIComponent).join('/'):imagePath(p);
    const label='Figure '+(number||'');
    if(ctx.assetEndpoint&&!/\.(png|jpe?g|gif|webp|avif)$/i.test(p)){
      const page=/(?:^|,)\s*page\s*=\s*(\d+)/.exec(match[1]||'')?.[1]||'1';
      return `<div class="paper-graphic loading" data-ignore contenteditable="false" data-figure-src="${esc(src)}" data-figure-page="${esc(page)}" role="img" aria-label="${label}" aria-busy="true"><span class="figure-loading" aria-label="正在加载 PDF"></span></div>`;
    }
    return `<img data-ignore contenteditable="false" src="${esc(src)}" alt="${label}" loading="lazy" data-image="${esc(src)}"/>`;
  }).join('');
  return `<div class="paper-figure"><span class="object-number" data-ignore>${/[\u3400-\u9fff]/.test(caption?.text||'')?'图':'Figure'} ${number||''}</span>${pictures}${caption?`<div class="figure-caption" data-edit-start="${caption.start}" data-edit-end="${caption.end}" contenteditable="true" spellcheck="false">${oldCaption&&oldCaption.text!==caption.text?renderDiff(oldCaption.text,caption.text,ctx,tracking,oldCaption.start,caption.start,conflicts):inline(caption.text,ctx,conflicts,caption.start)}</div>`:''}</div>`;
 }
 if(type==='table'){
  const {caption}=figureParts(s);const oldCaption=baseline?figureParts(baseline).caption:null;let html=caption?`<span class="object-number" data-ignore>${/[\u3400-\u9fff]/.test(caption.text)?'表':'Table'} ${number||''}</span><div class="table-caption" data-edit-start="${caption.start}" data-edit-end="${caption.end}" contenteditable="true">${oldCaption&&oldCaption.text!==caption.text?renderDiff(oldCaption.text,caption.text,ctx,tracking,oldCaption.start,caption.start,conflicts):inline(caption.text,ctx,conflicts,caption.start)}</div>`:'';
  const previous=baseline?tables(baseline):[];let ti=0;for(const table of tables(s)){const old=previous[ti++];let occupied:number[]=[];html+='<div class="table-scroll"><table><tbody>';for(let ri=0;ri<table.rows.length;ri++){html+='<tr>';let col=0,ci=0;for(const c of table.rows[ri]){const before=old?.rows[ri]?.[ci++];if(occupied[col]>0&&!c.text){occupied[col]--;col++;continue;}const tag=ri<2?'th':'td';html+=`<${tag} colspan="${c.colSpan}" rowspan="${c.rowSpan}"><div data-edit-start="${c.start}" data-edit-end="${c.end}" contenteditable="true" spellcheck="false">${before&&before.text!==c.text?renderDiff(before.text,c.text,ctx,tracking,before.start,c.start,conflicts):inline(c.text,ctx,conflicts,c.start)}</div></${tag}>`;if(c.rowSpan>1)occupied[col]=c.rowSpan-1;col+=c.colSpan;}html+='</tr>';}html+='</tbody></table></div>';}
  return html + renderTableNotes(s, baseline, ctx, tracking, conflicts);
 }
 return inline(s,ctx,conflicts);
}
// Token-aware diff keeps math and commands intact; review view never changes source.
function diffTokens(s:string){const tokens:string[]=[];let i=0;while(i<s.length){
 if(s[i]==='$'||s.startsWith('\\(',i)||s.startsWith('\\[',i)){const open=s[i]==='$'?(s.startsWith('$$',i)?'$$':'$'):s.slice(i,i+2),close=open==='\\('? '\\)':open==='\\['?'\\]':open;const e=s.indexOf(close,i+open.length);const end=e<0?s.length:e+close.length;tokens.push(s.slice(i,end));i=end;continue;}
 if(s[i]==='\\'){const m=/^\\(?:[A-Za-z]+\*?|.)/.exec(s.slice(i));if(m){let end=i+m[0].length;if(s[end]==='['){const x=s.indexOf(']',end);if(x>=0)end=x+1;}while(s[end]==='{'){const g=group(s,end);if(!g)break;end=g.next;}tokens.push(s.slice(i,end));i=end;continue;}}
 const m=/^(?:[A-Za-z0-9]+|\s+|.)/u.exec(s.slice(i));if(!m)break;tokens.push(m[0]);i+=m[0].length;
}return tokens;}

// The renderer hides these source-only constructs completely. Comparing the
// visible remainder keeps a label, comment, spacing command or line-wrapping
// edit from becoming a revision that shows no readable difference.
const invisibleCommands = new Set(["label","hypertarget","vspace","hspace","setlength"]);
const invisibleDeclarations = new Set(["centering","small","footnotesize","scriptsize","noindent","normalsize","vfill"]);
function visibleSourceWithMap(source:string){
 const kept:{from:number;to:number}[]=[];
 let i=0;
 while(i<source.length){
  if(source[i]==='%'){const end=source.indexOf('\n',i);i=end<0?source.length:end+1;continue;}
  if(source[i]==='\\'){
   const escaped=source[i+1];
   if(escaped&&/[%&#_${}]/.test(escaped)){kept.push({from:i,to:i+2});i+=2;continue;}
   if(source.startsWith('\\\\',i)){kept.push({from:i,to:i+2});i+=2;continue;}
   const command=/^\\([A-Za-z]+\*?)/.exec(source.slice(i));
   if(!command){kept.push({from:i,to:i+1});i++;continue;}
   const name=command[1];
   if(invisibleDeclarations.has(name)){i+=command[0].length;continue;}
   let at=i+command[0].length;
   if(source[at]==='['){const close=source.indexOf(']',at);if(close>=0)at=close+1;}
   const argument=group(source,at);
   if(argument&&(invisibleCommands.has(name)||name==='begin'||name==='end')){
    let end=argument.next;
    if(name==='hypertarget'||name==='setlength'){const second=group(source,end);if(second)end=second.next;}
    if(name==='begin'&&argument.text==='tablenotes')end+=/^\s*\[[^\]]*\]/.exec(source.slice(end))?.[0].length??0;
    i=end;continue;
   }
   kept.push({from:i,to:at});i=at;continue;
  }
  kept.push({from:i,to:i+1});i++;
 }
 let text='',sawNonSpace=false,spaceStart=-1,spaceEnd=-1;
 const starts:number[]=[],ends:number[]=[];
 for(const slice of kept){
  for(let k=slice.from;k<slice.to;k++){
   const ch=source[k];
   if(/\s/.test(ch)){
    if(sawNonSpace){if(spaceStart<0)spaceStart=k;spaceEnd=k+1;}
    continue;
   }
   if(spaceStart>=0){text+=' ';starts.push(spaceStart);ends.push(spaceEnd);spaceStart=-1;}
   sawNonSpace=true;text+=ch;starts.push(k);ends.push(k+1);
  }
 }
 return {text,starts,ends};
}
export function visibleSource(source:string){return visibleSourceWithMap(source).text;}

export type RevisionChangeBreakdown={total:number;human:number;ai:number;authors:ChangeAuthor[]};
function rawSpanFromMap(tokens:string[],starts:number[],ends:number[],fromIdx:number,toIdx:number,offset:number,charFrom:number,charTo:number){
 if(fromIdx>=toIdx)return undefined;
 const start=starts.length?starts[charFrom]??0:charFrom;
 const end=ends.length?ends[charTo-1]??start+1:charTo;
 return {start:offset+start,end:offset+Math.max(start,end)};
}
function countTextBreakdown(before:string,after:string,tracking?:DiffTracking,baseOffset=0,valueOffset=0,stripInvisible=false):RevisionChangeBreakdown{
 if(before===after)return {total:0,human:0,ai:0,authors:[]};
 const left=stripInvisible?visibleSourceWithMap(before):{text:before,starts:[],ends:[]};
 const right=stripInvisible?visibleSourceWithMap(after):{text:after,starts:[],ends:[]};
 if(left.text===right.text)return {total:0,human:0,ai:0,authors:[]};
 const tLeft=diffTokens(left.text),tRight=diffTokens(right.text);
 const parts=diffArrays(tLeft,tRight);
 let total=0,human=0,ai=0;
 const authors:ChangeAuthor[]=[];
 let lTok=0,rTok=0,lChar=0,rChar=0;
 const tokLen=(arr:string[])=>arr.reduce((sum,t)=>sum+t.length,0);
 let pendingDel:ChangeAuthor[]=[],pendingAdd:ChangeAuthor[]=[],inChange=false;
 const flush=()=>{
  if(!inChange)return;
  total++;
  const combined=uniqueChangeAuthors([...pendingDel,...pendingAdd]);
  authors.push(...combined);
  if(combined.some(a=>!a.provider))human++;
  if(combined.some(a=>Boolean(a.provider)))ai++;
  pendingDel=[];pendingAdd=[];inChange=false;
 };
 for(const part of parts){
  const len=tokLen(part.value);
  if(part.removed){
   inChange=true;
   const span=rawSpanFromMap(tLeft,left.starts,left.ends,lTok,lTok+part.value.length,baseOffset,lChar,lChar+len);
   if(span)pendingDel.push(...trackedAuthors(tracking,'delete',span.start,span.end));
   lTok+=part.value.length;lChar+=len;
  }else if(part.added){
   inChange=true;
   const span=rawSpanFromMap(tRight,right.starts,right.ends,rTok,rTok+part.value.length,valueOffset,rChar,rChar+len);
   if(span)pendingAdd.push(...trackedAuthors(tracking,'add',span.start,span.end));
   rTok+=part.value.length;rChar+=len;
  }else{
   flush();
   lTok+=part.value.length;rTok+=part.value.length;lChar+=len;rChar+=len;
  }
 }
 flush();
 return {total,human,ai,authors:uniqueChangeAuthors(authors)};
}
function mergeBreakdowns(list:RevisionChangeBreakdown[]):RevisionChangeBreakdown{
 let total=0,human=0,ai=0;const authors:ChangeAuthor[]=[];
 for(const item of list){total+=item.total;human+=item.human;ai+=item.ai;authors.push(...item.authors);}
 return {total,human,ai,authors:uniqueChangeAuthors(authors)};
}
function spanAuthors(tracking:DiffTracking|undefined,kind:'add'|'delete',start:number,end:number):RevisionChangeBreakdown{
 const authors=trackedAuthors(tracking,kind,start,end);
 return {total:1,human:authors.some(a=>!a.provider)?1:0,ai:authors.some(a=>Boolean(a.provider))?1:0,authors};
}

// Count adjacent removal/addition pairs as one replacement, using the same
// tokens and semantic table cells as the revision renderer. Author tracking
// and the number of editing operations do not affect this count.
export function revisionChangeBreakdown(base:string,value:string,type:string,tracking?:DiffTracking):RevisionChangeBreakdown{
 if(base===value)return {total:0,human:0,ai:0,authors:[]};
 if(!base||!value||type==='math'){
  if(base&&value&&type==='math'){
   const attr=diffAttribution(base,value,tracking);
   const authors=uniqueChangeAuthors([...attr.deleted,...attr.added]);
   return {total:1,human:authors.some(a=>!a.provider)?1:0,ai:authors.some(a=>Boolean(a.provider))?1:0,authors};
  }
  return value?spanAuthors(tracking,'add',0,value.length):spanAuthors(tracking,'delete',0,base.length);
 }
 if(visibleSource(base)===visibleSource(value))return {total:0,human:0,ai:0,authors:[]};
 if(type==='table'||type==='figure'){
  const baseParts=figureParts(base),valParts=figureParts(value);
  const items:RevisionChangeBreakdown[]=[countTextBreakdown(baseParts.caption?.text||'',valParts.caption?.text||'',tracking,baseParts.caption?.start||0,valParts.caption?.start||0,false)];
  if(type==='table'){
   for (const { before, after } of compareTableNotes(tableNotes(base), tableNotes(value))) {
    if (!before || !after) {
     const note = after ?? before!;
     items.push(spanAuthors(tracking, after ? 'add' : 'delete', note.label?.start ?? note.body.start, note.body.end));
     continue;
    }
    items.push(countTextBreakdown(before.label?.text || '',after.label?.text || '',tracking,before.label?.start,after.label?.start,true));
    items.push(countTextBreakdown(before.body.text,after.body.text,tracking,before.body.start,after.body.start,true));
   }
   const before=tables(base),after=tables(value);
   for(let ti=0;ti<Math.max(before.length,after.length);ti++){
    if(!before[ti]||!after[ti]){items.push(after[ti]?spanAuthors(tracking,'add',0,value.length):spanAuthors(tracking,'delete',0,base.length));continue;}
    const countRows=(oldRows:Cell[][],newRows:Cell[][])=>{
     const paired=Math.min(oldRows.length,newRows.length);
     for(let ri=0;ri<paired;ri++){
      const oldRow=oldRows[ri],newRow=newRows[ri];
      for(let ci=0;ci<Math.max(oldRow.length,newRow.length);ci++){
       const oldCell=oldRow[ci],newCell=newRow[ci];
       if(!oldCell||!newCell){items.push(newCell?spanAuthors(tracking,'add',newCell.start,newCell.end):oldCell?spanAuthors(tracking,'delete',oldCell.start,oldCell.end):{total:1,human:0,ai:0,authors:[]});continue;}
       items.push(countTextBreakdown(oldCell.text,newCell.text,tracking,oldCell.start,newCell.start,false));
       if(oldCell.colSpan!==newCell.colSpan||oldCell.rowSpan!==newCell.rowSpan)items.push(spanAuthors(tracking,'add',Math.max(0,newCell.start-20),newCell.end));
      }
     }
     // A contiguous group of whole added/deleted rows is one diff fragment.
     if(oldRows.length!==newRows.length){
      const extraNew=newRows.slice(paired),extraOld=oldRows.slice(paired);
      const ns=extraNew[0]?.[0]?.start??0,ne=extraNew.at(-1)?.at(-1)?.end??value.length;
      const os=extraOld[0]?.[0]?.start??0,oe=extraOld.at(-1)?.at(-1)?.end??base.length;
      const authors=uniqueChangeAuthors([...(extraNew.length?trackedAuthors(tracking,'add',ns,ne):[]),...(extraOld.length?trackedAuthors(tracking,'delete',os,oe):[])]);
      items.push({total:1,human:authors.some(a=>!a.provider)?1:0,ai:authors.some(a=>Boolean(a.provider))?1:0,authors});
     }
    };
    const rowKey=(row:Cell[])=>JSON.stringify(row.map(cell=>[cell.text,cell.colSpan,cell.rowSpan]));
    let removed:Cell[][]=[],added:Cell[][]=[];
    const flush=()=>{countRows(removed,added);removed=[];added=[];};
    // Match unchanged rows before pairing replacements: inserting one row
    // must not mark every subsequent cell as changed because its index moved.
    for(const part of diffArrays(before[ti].rows,after[ti].rows,{comparator:(a,b)=>rowKey(a)===rowKey(b)})){
     if(part.removed)removed.push(...part.value);
     else if(part.added)added.push(...part.value);
     else flush();
    }
    flush();
   }
  }else{
   let inChange=false;
   for(const part of diffArrays(baseParts.images,valParts.images)){
    if(part.added||part.removed){
     if(!inChange){
      const authors=uniqueChangeAuthors([...(part.added?trackedAuthors(tracking,'add',0,value.length):[]),...(part.removed?trackedAuthors(tracking,'delete',0,base.length):[])]);
      items.push({total:1,human:authors.some(a=>!a.provider)?1:0,ai:authors.some(a=>Boolean(a.provider))?1:0,authors});
     }
     inChange=true;
    }else inChange=false;
   }
  }
  // Keep source-only structural changes discoverable when cells/captions match.
  const merged=mergeBreakdowns(items);
  if(merged.total)return merged;
  const attr=diffAttribution(base,value,tracking);
  const authors=uniqueChangeAuthors([...attr.deleted,...attr.added]);
  return {total:1,human:authors.some(a=>!a.provider)?1:0,ai:authors.some(a=>Boolean(a.provider))?1:0,authors};
 }
 return countTextBreakdown(base,value,tracking,0,0,true);
}
export function revisionChangeCount(base:string,value:string,type:string):number{return revisionChangeBreakdown(base,value,type).total;}
function diffAttribution(base:string,value:string,tracking?:DiffTracking){let old=0,current=0;const added:ChangeAuthor[]=[],deleted:ChangeAuthor[]=[];for(const part of diffArrays(diffTokens(base),diffTokens(value))){const size=part.value.join('').length;if(part.added){added.push(...trackedAuthors(tracking,'add',current,current+size));current+=size;}else if(part.removed){deleted.push(...trackedAuthors(tracking,'delete',old,old+size));old+=size;}else{old+=size;current+=size;}}return {added:uniqueChangeAuthors(added),deleted:uniqueChangeAuthors(deleted)};}
export function renderDiff(base:string,value:string,ctx:RenderContext,tracking?:DiffTracking,baseOffset=0,valueOffset=0,conflicts?:readonly SourceRange[]){
 let old=baseOffset,current=valueOffset;
 const before = baselineRenderContext(ctx);
 return diffArrays(diffTokens(base),diffTokens(value)).map(part=>{
  if(!part.added&&!part.removed){const raw=part.value.join(''),start=current;old+=raw.length;current+=raw.length;return inline(raw,ctx,conflicts,start);}
  const groups:{raw:string;authors:ChangeAuthor[];key:string;start:number}[]=[];
  for(const raw of part.value){
   const start=part.added?current:old,end=start+raw.length;
   const authors=trackedAuthors(tracking,part.added?'add':'delete',start,end),key=JSON.stringify(authors),last=groups.at(-1);
   if(last?.key===key)last.raw+=raw;else groups.push({raw,authors,key,start});
   if(part.added)current=end;else old=end;
  }
  return groups.map(({raw,authors,start})=>part.added?`<ins${attribution(authors,tracking)}>${inline(raw,ctx,conflicts,start)}</ins>`:`<del contenteditable="false"${attribution(authors,tracking)}>${inline(raw,before)}</del>`).join('');
 }).join('');
}
export function renderRevision(value:string,base:string,type:string,ctx:RenderContext,number?:number,showDiff=true,tracking?:DiffTracking,conflicts?:readonly SourceRange[]){
 if(!showDiff||value===base)return renderBlock(value,type,ctx,number,undefined,undefined,conflicts);
 const inlineType=!['table','figure','math'].includes(type);
 // Math keeps its explicit source-change markers; every other type hides an
 // invisible-only difference instead of emitting an empty revision.
 if(type!=='math'&&visibleSource(value)===visibleSource(base))return renderBlock(value,type,ctx,number,undefined,undefined,conflicts);
 if(inlineType)return renderDiff(base,value,ctx,tracking,0,0,conflicts);
 if(type!=='math'&&(!value||!base)){const authors=diffAttribution(base,value,tracking);return value?`<ins class="object-revision"${attribution(authors.added,tracking)}>${renderBlock(value,type,ctx,number,undefined,undefined,conflicts)}</ins>`:`<del class="object-revision" contenteditable="false"${attribution(authors.deleted,tracking)}>${renderBlock(base,type,baselineRenderContext(ctx),number)}</del>`;}
 return renderBlock(value,type,ctx,number,base,tracking,conflicts);
}
export function plainText(s:string){return s.replace(/(?<!\\)%[^\n]*/g,'').replace(/\\(?:cite\w*|ref|eqref|label)\{[^}]*\}/g,'').replace(/\\[A-Za-z]+\*?(?:\[[^\]]*\])?/g,'').replace(/[{}]/g,'').replace(/\s+/g,' ').trim();}
// Same stripping pipeline as plainText, but records the raw source offset of
// every surviving character so a match in the readable text can be replaced
// inside the raw LaTeX without touching \cite/\ref/\label keys or command names.
// Removals are marked first, then the kept characters are scanned, so
// whitespace runs separated only by removed markup still collapse into one
// space exactly like plainText's post-removal collapse.
export function searchableText(s:string){
 const citation=/\\(?:cite\w*|ref|eqref|label)\{[^}]*\}/y;const command=/\\[A-Za-z]+\*?(?:\[[^\]]*\])?/y;
 const removed=new Uint8Array(s.length);let i=0;
 while(i<s.length){const ch=s[i];
  if(ch==='%'&&(i===0||s[i-1]!=='\\')){const nl=s.indexOf('\n',i);const end=nl===-1?s.length:nl;for(let k=i;k<end;k++)removed[k]=1;i=end;continue;}
  citation.lastIndex=i;const cite=citation.exec(s);if(cite&&cite.index===i){for(let k=i;k<i+cite[0].length;k++)removed[k]=1;i+=cite[0].length;continue;}
  command.lastIndex=i;const cmd=command.exec(s);if(cmd&&cmd.index===i){for(let k=i;k<i+cmd[0].length;k++)removed[k]=1;i+=cmd[0].length;continue;}
  if(ch==='{'||ch==='}'){removed[i]=1;}
  i++;}
 const map:number[]=[];let text='';let spaceAt=-1;
 for(let k=0;k<s.length;k++){
  if(removed[k])continue;
  if(/\s/.test(s[k])){if(spaceAt===-1)spaceAt=k;continue;}
  if(spaceAt!==-1){text+=' ';map.push(spaceAt);spaceAt=-1;}
  text+=s[k];map.push(k);}
 const start=text.search(/\S/);
 if(start===-1)return {text:'',map:[]};
 return {text:text.slice(start),map:map.slice(start)};}
export function searchRegex(query:string,{caseSensitive,wholeWord}:{caseSensitive?:boolean;wholeWord?:boolean}={}){
 const source=query.replace(/[.*+?^${}()|[\]\\]/g,'\\$&');
 const word=/^[\p{L}\p{N}_-]+$/u.test(query);
 return new RegExp(word&&wholeWord?'\\b(?:'+source+')\\b':source,caseSensitive?'g':'gi');}
