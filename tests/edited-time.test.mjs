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
const { attributionTime, formatIdentityTime } = await import(moduleUrl('lib/identity-time.ts'));
const { AttributionRows } = await import(moduleUrl('app/change-tooltip.tsx'));
const { renderRevision, renderDiff, serialize } = await import(moduleUrl('lib/latex.ts'));
const { advanceTracking } = await import(moduleUrl('lib/change-tracking.ts'));
const { renderHistoricalBlock } = await import(moduleUrl('lib/review-render.ts'));
const { document, window } = parseHTML('<html><body></body></html>');
globalThis.Node = window.Node;
const now = new Date(2026, 10, 13, 15);
const editedAt = new Date(2026, 10, 13, 9, 36).toISOString();
const updatedAt = new Date(2026, 10, 13, 14, 20).toISOString();
assert.equal(formatIdentityTime(editedAt, now), 'Today 9:36 AM');
assert.equal(formatIdentityTime(new Date(2026, 10, 12, 21, 36).toISOString(), now), 'Yesterday 9:36 PM');
assert.equal(formatIdentityTime(new Date(2026, 10, 10, 21, 36).toISOString(), now), 'Nov 10, 2026 · 9:36 PM');
assert.deepEqual(attributionTime(editedAt, updatedAt, now), { text: 'Today 9:36 AM', dateTime: editedAt, source: 'edit' });
assert.deepEqual(attributionTime('', updatedAt, now), { text: 'Block updated Today 2:20 PM', dateTime: updatedAt, source: 'block' });
assert.deepEqual(attributionTime('invalid', undefined, now), { text: 'Time not recorded', source: 'unavailable' });

const people = [{ id:'owner', username:'Author' }];
const ai = { userId:'owner', username:'Author', origin:'ai', provider:'ChatGPT' };
const human = { userId:'owner', username:'Author', origin:'human' };
function rows(value) {
  const root = document.createElement('div');
  root.innerHTML = renderToStaticMarkup(createElement(AttributionRows, { rows:value, participants:people, workspaceId:'sample' }));
  return root;
}
const tip = rows([
  {action:'Edited',identity:ai,at:editedAt,updatedAt},
  {action:'Edited',identity:human,at:'',updatedAt},
  {action:'Edited',identity:ai,at:''},
]);
assert.equal(tip.querySelectorAll('.attribution-time').length,3,'time must never silently disappear');
assert.equal(tip.querySelector('[data-time-source="edit"]').getAttribute('dateTime'),editedAt);
assert.equal(tip.querySelector('[data-time-source="block"]').getAttribute('dateTime'),updatedAt);
assert(tip.querySelector('[data-time-source="block"]').textContent.includes('Block updated'));
assert(tip.querySelector('[data-time-source="unavailable"]').textContent.includes('Time not recorded'));
assert.equal(tip.querySelectorAll('.identity-stack').length,2);
assert(tip.textContent.includes('Edited by ChatGPT · Author'));
assert.equal(rows([{action:'Created',identity:human,at:'',updatedAt}]).querySelector('time').dataset.timeSource,'unavailable','a block update must not be shown as a comment creation time');

const ctx = {cites:{},refs:{}};
const source = 'The old wording.';
const value = 'The new wording.';
const base = {runs:[{id:'base',from:0,length:source.length}],deleted:[]};
const current = advanceTracking(source,value,base,{...ai,at:editedAt});
const tracking = {base,current,updatedAt};
const beforeTracking = JSON.stringify(tracking);
const tracked = document.createElement('div');
tracked.innerHTML = renderDiff(source,value,ctx,tracking);
for (const node of tracked.querySelectorAll('ins,del')) {
  assert.equal(node.dataset.editUpdatedAt,updatedAt);
  assert.equal(JSON.parse(node.dataset.editAuthors)[0].at,editedAt,'per-edit timestamps must remain exact');
}
const editable=tracked.cloneNode(true);editable.querySelectorAll('del').forEach(node=>node.remove());
assert.equal(serialize(editable),value,'time attributes must not leak into exported LaTeX');
assert.equal(JSON.stringify(tracking),beforeTracking,'rendering must not backfill or rewrite stored history');

for (const [type,previous,next] of [
  ['paragraph',source,value],
  ['math',String.raw`\begin{equation}x=1\end{equation}`,String.raw`\begin{equation}x=2\end{equation}`],
  ['table',String.raw`\begin{table}\caption{A}\begin{tabular}{c}1\end{tabular}\end{table}`,String.raw`\begin{table}\caption{B}\begin{tabular}{c}2\end{tabular}\end{table}`],
  ['figure','',String.raw`\begin{figure}\caption{A sample}\end{figure}`],
]) {
  const root=document.createElement('div');
  root.innerHTML=renderRevision(next,previous,type,ctx,1,true,{updatedAt});
  const changes=[...root.querySelectorAll('[data-edit-authors]')];
  assert(changes.length,type);
  assert(changes.every(node=>node.dataset.editUpdatedAt===updatedAt),type+' must carry the recorded block time');
}

const historicalTime='2026-10-01T09:00:00Z';
const row={block:{id:'same',type:'paragraph',en:value,zh:'',chapter:'sample'},content:{en:value,zh:'',sync:'aligned',updatedAt:historicalTime},baseline:{en:source,zh:'',sync:'aligned'},removed:false};
const beforeRow=JSON.stringify(row);
const history=document.createElement('div');
renderHistoricalBlock(history,row,'en',ctx,[],true);
assert([...history.querySelectorAll('[data-edit-authors]')].every(node=>node.dataset.editUpdatedAt===historicalTime),'history must use the saved version time');
assert.equal(JSON.stringify(row),beforeRow);
assert.equal(history.querySelectorAll('[contenteditable="true"]').length,0);
console.log(JSON.stringify({passed:5,relativeAndAbsoluteTimes:true,exactEditsPreferred:true,missingTimesExplicit:true,proseAndObjects:true,historicalTimePreserved:true,sourceUnchanged:true}));
