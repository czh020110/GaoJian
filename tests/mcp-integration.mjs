// Disposable Shanghai QA service only. Exercises a real, independent MCP SDK client.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
const base='http://127.0.0.1:17831';
let cookie='';const checks=[],clients=[];
async function request(path,body,headers={},method=body===undefined?'GET':'POST') {
 const response=await fetch(base+path,{method,headers:{'Content-Type':'application/json',...(cookie?{Cookie:cookie}:{}),...headers},...(body!==undefined?{body:JSON.stringify(body)}:{})});
 if(path==='/api/auth/login'&&response.ok)cookie=response.headers.get('set-cookie').split(';')[0];
 return {status:response.status,value:await response.json().catch(()=>null)};
}
async function ok(path,body,headers={},method) {const {status,value}=await request(path,body,headers,method);assert([200,201].includes(status),JSON.stringify({path,status,value}));return value;}
async function connect(key,workspace='') {
 const client=new Client({name:'external-editor-test',version:'1.0'});
 await client.connect(new StreamableHTTPClientTransport(new URL(base+'/mcp'+(workspace?'?workspace='+workspace:'')),{requestInit:{headers:{Authorization:'Bearer '+key}}}));clients.push(client);return client;
}
async function call(client,name,args={},reject=false) {
 const result=await client.callTool({name,arguments:args});assert.equal(!!result.isError,reject,JSON.stringify(result));
 const data=JSON.parse(result.content[0].text);assert.deepEqual(result.structuredContent.data,data);return data;
}
try {
 let ready=false;
 for(let i=0;i<70;i++){try{if((await fetch(base+'/healthz')).ok){ready=true;break;}}catch{}await new Promise(resolve=>setTimeout(resolve,200));}
 assert(ready,'QA service did not become ready');
 await ok('/api/auth/login',{username:'admin',password:'admin123'});
 const source=await ok('/api/state?init=1');
 const other=(await ok('/api/workspaces',{id:crypto.randomUUID(),name:'MCP 隔离测试'})).workspace.id;
 assert.equal((await request('/api/auth/tokens',{name:'Denied',currentPassword:'wrong'})).status,403);
 const key=await ok('/api/auth/tokens',{name:'External MCP QA',currentPassword:'admin123',token:'mcp_external_qa_'+crypto.randomUUID(),workspaceId:'main'});
 const globalKey=await ok('/api/auth/tokens',{name:'Global MCP QA',currentPassword:'admin123'});
 const publicKeys=await ok('/api/auth/tokens');assert(!JSON.stringify(publicKeys).includes(key.token));assert(!JSON.stringify(publicKeys).includes('token_hash'));
 assert.equal((await request('/api/auth/tokens',{name:'Duplicate',currentPassword:'admin123',token:key.token})).status,409);
 checks.push('create/customize keys with password verification and no secret read-back');
 const client=await connect(key.token);
 assert.equal(client.getServerVersion().name,'gaojian');assert(client.getInstructions().includes('apply_patch'));
 const tools=(await client.listTools()).tools;
 const names=tools.map(tool=>tool.name);
 for(const name of ['read_manuscript','apply_patch','apply_source_patch','revert_paragraph','update_paragraph','add_annotation','add_annotation_reply','update_annotation','resolve_annotation','delete_annotation','restore_annotation','confirm_translation_alignment','retain_version','list_versions','read_version','restore_version','export_latex','read_activity','list_workspaces'])assert(names.includes(name),name);
 assert(tools.find(tool=>tool.name==='read_manuscript').annotations.readOnlyHint);
 assert.equal((await client.getPrompt({name:'collaborate'})).messages[0].role,'user');
 const listed=await call(client,'list_workspaces');assert.deepEqual(listed.map(workspace=>workspace.id),['main']);
 assert.equal((await call(client,'read_manuscript',{workspace_id:other},true)).status,403);
 const globalClient=await connect(globalKey.token);assert((await call(globalClient,'list_workspaces')).length>=2);
 assert.equal((await call(globalClient,'read_manuscript',{workspace_id:other})).workspace.id,other);
 const wrong=await fetch(base+'/mcp?workspace='+other,{headers:{Authorization:'Bearer '+key.token}});assert.equal(wrong.status,403);
 checks.push('real SDK handshake, prompt, full tool discovery and enforced workspace scopes');
 let doc=await call(client,'read_manuscript',{full:true});
 const block=doc.blocks.find(block=>block.type==='paragraph');assert(block);
 const original=await call(client,'export_latex');
 let result=await call(client,'apply_patch',{patches:[{block_id:block.id,language:'en',old_text:block.en,new_text:block.en+' MCP exact edit.'},{block_id:block.id,language:'zh',old_text:block.zh,new_text:block.zh+' MCP中文核验。'}],expected_revision:doc.revision});
 assert((await call(client,'export_latex')).content.includes('MCP exact edit.'));
 const stale=await call(client,'apply_patch',{patches:[{block_id:block.id,language:'en',old_text:'MCP exact edit.',new_text:'stale'}],expected_revision:doc.revision},true);assert.equal(stale.status,409);
 const revision=result.revision;
 await call(client,'apply_patch',{patches:[{block_id:block.id,language:'en',old_text:'MCP exact edit.',new_text:'should roll back'},{block_id:block.id,language:'zh',old_text:'absent-token',new_text:'fail'}],expected_revision:revision},true);
 assert.equal((await call(client,'read_manuscript')).revision,revision);
 const note=await call(client,'add_annotation',{model_provider:'ChatGPT',block_id:block.id,language:'en',quote:'MCP exact edit.',body:'检查修改。',expected_revision:revision});
 doc=await call(client,'read_manuscript',{full:true});
 assert.equal(doc.comments.find(item=>item.id===note.comment_id).origin,'ai');
 assert.match(doc.comments.find(item=>item.id===note.comment_id).actor,/admin/);
 result=await call(client,'update_annotation',{comment_id:note.comment_id,body:'已核对源码和译文。',expected_revision:doc.revision});
 const browserAction = { kind: 'annotation_reply', id: crypto.randomUUID(), commentId: note.comment_id,
  body: '从网页追评。', expectedRevision: result.revision };
 const receipt = await ok('/api/action?reply=1', browserAction);
 assert.equal(receipt.revision, result.revision + 1);
 assert.equal(receipt.commentId, note.comment_id);
 assert.equal(receipt.reply.id, browserAction.id);
 assert.equal(receipt.reply.body, browserAction.body);
 assert.equal(receipt.reply.author.origin, 'human');
 assert.equal(receipt.state, undefined);
 assert(Buffer.byteLength(JSON.stringify(receipt)) < 1024);
 assert.deepEqual(await ok('/api/action?reply=1', browserAction), receipt);
 const replyArgs = { comment_id: note.comment_id, body: '请同时核对这个术语。', expected_revision: receipt.revision };
 assert.equal((await call(client, 'add_annotation_reply', replyArgs, true)).status, 400);
 const reply = await call(client, 'add_annotation_reply', { ...replyArgs, model_provider: 'Claude' });
 assert.equal(reply.comment.status, 'open');
 assert.equal(reply.comment.resolvedAt, undefined);
 assert.equal(reply.comment.resolution, undefined);
 assert.deepEqual(reply.comment.replies, [receipt.reply, {
  id: reply.reply_id, body: replyArgs.body, createdAt: reply.comment.replies[1].createdAt,
  author: { userId: reply.comment.authorUserId, username: 'admin', origin: 'ai', provider: 'Claude' },
 }]);
 const retryAfterAnotherWrite = await ok('/api/action?reply=1', browserAction);
 assert.equal(retryAfterAnotherWrite.revision, reply.revision);
 assert.deepEqual(retryAfterAnotherWrite.state.comments.find(item => item.id === note.comment_id).replies, reply.comment.replies);
 const returned = await call(client, 'read_manuscript', { block_ids: [block.id] });
 assert.deepEqual(returned.comments.find(item => item.id === note.comment_id).replies, reply.comment.replies);
 assert.equal((await call(client, 'add_annotation_reply', { ...replyArgs, model_provider: 'Claude' }, true)).status, 409);
 result = reply;
 result=await call(client,'resolve_annotation',{comment_id:note.comment_id,resolution:'Verified',model_provider:'ChatGPT',expected_revision:result.revision});
 assert.equal((await call(client,'read_manuscript')).comments.find(item=>item.id===note.comment_id).status,'completed');
 assert.equal((await call(client, 'add_annotation_reply', { ...replyArgs, model_provider: 'Claude', expected_revision: result.revision }, true)).status, 409);
 result=await call(client,'confirm_translation_alignment',{block_id:block.id,expected_revision:result.revision});
 result=await call(client,'retain_version',{label:'MCP QA retained',expected_revision:result.revision});
 const version=await call(client,'read_version',{version_id:result.checkpoint.id});
 assert(version.state.comments.find(item=>item.id===note.comment_id).resolvedAt);
 assert.deepEqual(version.state.comments.find(item=>item.id===note.comment_id).replies, reply.comment.replies);
 assert.equal((await call(client, 'add_annotation_reply', { ...replyArgs, model_provider: 'Claude', expected_revision: result.revision }, true)).status, 409);
 checks.push('follow-ups preserve open status and attribution, require a current revision and stay in the retained discussion');
 // Default output keeps unarchived annotations only (open + completed),
 // unhandled first then handled, each group newest-first; the archived set is an explicit query.
 const live=await call(client,'read_manuscript');
 assert(!live.comments.some(item=>item.id===note.comment_id),'archived annotation excluded by default');
 assert(!live.comments.some(item=>item.archivedIn),'no archived annotations in default output');
 const liveStatuses=live.comments.map(item=>item.status);
 const firstHandled=liveStatuses.findIndex(s=>s!=='open');
 if (firstHandled !== -1) assert(liveStatuses.lastIndexOf('open') < firstHandled,'open annotations come first');
 const handled=live.comments.filter(item=>item.status!=='open');
 assert(handled.every((item,i,arr)=>i===0 || arr[i-1].createdAt >= item.createdAt),'handled annotations newest-first');
 const archivedView=await call(client,'read_manuscript',{comments:'archived'});
 assert.equal(archivedView.comments.find(item=>item.id===note.comment_id).status,'archived');
 const allView=await call(client,'read_manuscript',{comments:'all'});
 assert.equal(allView.comments.find(item=>item.id===note.comment_id).status,'archived');
 assert.equal((await call(client,'read_manuscript',{comments:'resolved'},true)).status,400);
 assert.equal((await call(client,'update_annotation',{comment_id:note.comment_id,body:'rewrite history',expected_revision:result.revision},true)).status,409);
 assert((await call(client,'list_versions')).some(item=>item.id===result.checkpoint.id));
 assert((await call(client,'read_activity')).some(item=>item.actor.includes('admin')));
 checks.push('exact LaTeX/Chinese patches, atomic conflicts, AI annotations, completion/archive and retained history');
 await call(client,'restore_version',{version_id:'original',expected_revision:result.revision});
 assert.equal((await call(client,'export_latex')).content,original.content);
 assert((await call(client,'list_versions')).some(item=>item.label.includes('恢复前')));
 checks.push('version restore with automatic pre-restore backup');
 const rpc={jsonrpc:'2.0',id:1,method:'tools/list'};
 for(const method of ['POST','GET'])assert.equal((await fetch(base+'/mcp',{method,headers:{Authorization:'Bearer '+key.token,Origin:'https://unexpected.invalid','Content-Type':'application/json',Accept:'application/json, text/event-stream'},...(method==='POST'?{body:JSON.stringify(rpc)}:{})})).status,403);
 assert.equal((await fetch(base+'/api/auth/tokens',{headers:{Authorization:'Bearer '+key.token}})).status,401);
 assert.equal((await request('/mcp',rpc,{Authorization:'Bearer invalid',Accept:'application/json, text/event-stream'})).status,401);
 const malformed=await fetch(base+'/mcp',{method:'POST',headers:{Authorization:'Bearer '+key.token,'Content-Type':'application/json',Accept:'application/json, text/event-stream'},body:'{bad'});assert.equal(malformed.status,400);
 checks.push('origin validation, protected account APIs, invalid token precedence and JSON-RPC errors');
 execFileSync('docker',['restart','gaojian-qa'],{stdio:'ignore'});
 for(let i=0;i<70;i++){try{if((await fetch(base+'/healthz')).ok)break;}catch{}await new Promise(resolve=>setTimeout(resolve,200));}
 assert((await client.listTools()).tools.length===tools.length);
 assert.equal((await call(client,'export_latex')).content,original.content);
 checks.push('keys, original manuscript and stateless SDK connection survive restart');
 await ok('/api/auth/tokens',{id:key.id},{},'DELETE');
 await assert.rejects(()=>client.listTools(),error=>error.code===401);
 await ok('/api/auth/tokens',{id:globalKey.id},{},'DELETE');
 checks.push('revoked key immediately loses access on an existing client');
 console.log(JSON.stringify({passed:checks.length,tools:tools.length,checks},null,2));
} finally {await Promise.allSettled(clients.map(client=>client.close()));}
