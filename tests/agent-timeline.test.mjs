import assert from 'node:assert/strict';
import fs from 'node:fs';
import {createElement} from 'react';
import {renderToStaticMarkup} from 'react-dom/server';
import {parseHTML} from 'linkedom';
import ts from 'typescript';

let source = ts.transpileModule(fs.readFileSync('app/agent-timeline.tsx', 'utf8'), {
  compilerOptions: {target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ESNext, jsx: ts.JsxEmit.ReactJSX},
}).outputText;
source = source.replace(/(\bfrom\s*)(['"])([^'"\n]+)\2/g, (_, prefix, quote, specifier) => prefix + JSON.stringify(import.meta.resolve(specifier)));
const {default: AgentTimeline, formatToolName, groupAgentMessages} = await import('data:text/javascript;base64,' + Buffer.from(source).toString('base64'));
const tool = (id, status, extra={}) => ({id,role:'tool',name:'read_manuscript',status,createdAt:'2026-11-12T07:00:00Z',...extra});
const messages = [
  {id:'user-1',role:'user',text:'修改'}, tool('tool-1','completed'), tool('tool-2','error'),
  {id:'assistant-1',role:'assistant',text:'已核对，继续处理。'}, tool('tool-3','completed'), tool('tool-4','running'),
  {id:'assistant-2',role:'assistant',text:'结果'}, {id:'user-2',role:'user',text:'继续'}, tool('tool-5','running'),
];
const before = JSON.stringify(messages);
const groups = groupAgentMessages(messages);
assert.deepEqual(groups.map(group=>group.kind), ['message','tools','message','tools','message','message','tools']);
assert.deepEqual(groups.flatMap(group=>group.kind==='tools'?group.items:[group.item]), messages, 'every message keeps its original position and payload');
assert.equal(JSON.stringify(messages),before,'grouping must not mutate stream snapshots');
assert.equal(groups[1].id,'tool-1','a growing tool group keeps its first message as its key');
assert.deepEqual(groupAgentMessages([]),[]);
const steps = [tool('done','completed',{name:'apply_patch',args:{patches:[{block_id:'b030',language:'en'},{block_id:'b031',language:'zh'}]}}),
  tool('failed','error',{result:{error:'<script>unsafe</script>'}}),tool('working','running',{name:'list-workspaces',args:{block_ids:['b032']}})];
const renderTimeline = items => parseHTML(renderToStaticMarkup(createElement(AgentTimeline,{items}))).document;
const doc = renderTimeline(steps);
assert.equal(doc.querySelectorAll('ol[aria-label="Agent 处理步骤"] > li').length,3);
assert.deepEqual([...doc.querySelectorAll('.agent-step')].map(node=>node.dataset.status),['completed','error','running']);
assert.deepEqual([...doc.querySelectorAll('.agent-step-title')].map(node=>node.textContent),['Apply Patch','Read Manuscript','List Workspaces']);
assert.equal(doc.querySelector('.agent-step-count'),null,'one call has no count');
assert.equal(doc.querySelectorAll('.agent-step-dot').length,1,'only actual running tools get the animated marker');
assert.equal(doc.querySelector('[data-status=completed] time').getAttribute('dateTime'),steps[0].createdAt);
assert.match(doc.querySelector('[data-status=completed] .agent-step-meta').textContent,/^· 已完成/);
assert.equal(doc.querySelector('[data-status=error] .agent-step-meta').textContent,'· 执行失败');
assert.equal(doc.querySelector('[data-status=running] .agent-step-meta').textContent,'· 进行中');
assert.equal(doc.querySelector('.agent-step-description').textContent,'2 处修改 · 英文 / 中文 · b030、b031');
for (const button of doc.querySelectorAll('.agent-step-summary')) {
  assert.equal(button.getAttribute('aria-expanded'),'false');
  const detail=doc.getElementById(button.getAttribute('aria-controls'));
  assert.equal(detail.getAttribute('aria-hidden'),'true');
  assert(detail.hasAttribute('inert'));
}
assert.equal(doc.querySelectorAll('script').length,0);
assert(doc.querySelector('pre').textContent.includes('b030'));

assert.equal(formatToolName('read--workspace__memory'),'Read Workspace Memory');
const reads = Array.from({length:9},(_,index)=>tool('read-'+index,index === 0 ? 'error' : 'completed',{
  name:'read_workspace_memory',args:{topic:index},result:{text:'result '+index},
}));
const lastRead = tool('read-last','running',{name:'read_workspace_memory',createdAt:'2026-11-12T07:01:00Z'});
const active = renderTimeline([...reads,lastRead]);
assert.equal(active.querySelectorAll('.agent-step').length,1);
assert.equal(active.querySelector('.agent-step-title').textContent,'Read Workspace Memory × 10');
assert.equal(active.querySelector('.agent-step').dataset.status,'running','the latest call controls the group status');
assert.equal(active.querySelectorAll('.agent-step-call').length,10);
assert.match(active.querySelector('.agent-step-call-label').textContent,/^第 1 次 · 执行失败$/);
assert.match(active.querySelectorAll('.agent-step-call pre')[8].textContent,/result 8/);

const completed = renderTimeline([...reads,{...lastRead,status:'completed'},steps[2],{...lastRead,id:'read-again'}]);
assert.deepEqual([...completed.querySelectorAll('.agent-step-title')].map(node=>node.textContent),[
  'Read Workspace Memory × 10','List Workspaces','Read Workspace Memory',
]);
assert.equal(completed.querySelector('[data-status=completed] time').getAttribute('dateTime'),lastRead.createdAt);
assert.match(completed.querySelector('[data-status=completed] .agent-step-meta').textContent,/^· 已完成/);
assert.equal(renderTimeline([reads[1],{...lastRead,status:'error'}]).querySelector('.agent-step').dataset.status,'error');
assert.equal(renderTimeline([reads[1],{...lastRead,name:'read-workspace-memory'}]).querySelectorAll('.agent-step').length,2,'grouping uses the actual tool name');
console.log(JSON.stringify({passed:true,chronologicalGrouping:true,repeatedCalls:true,liveStates:true,collapsedDetails:true,safeText:true}));
