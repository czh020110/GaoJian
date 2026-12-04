import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync, readFileSync, mkdirSync, statSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { createServer } from 'node:net';
import { fileURLToPath } from 'node:url';
import { DatabaseSync } from 'node:sqlite';
import { unzipSync, strFromU8 } from 'fflate';

const root=fileURLToPath(new URL('../',import.meta.url)),data=mkdtempSync(join(tmpdir(),'gaojian-skill-qa-'));
const reservation=createServer().listen(0,'127.0.0.1');await once(reservation,'listening');
const port=reservation.address().port;await new Promise(resolve=>reservation.close(resolve));
const base='http://127.0.0.1:'+port,password='SkillIntegration2026',checks=[];
let service,logs='',db;
async function processResult(command,args,options={}){
 const child=spawn(command,args,{cwd:root,...options,stdio:['pipe','pipe','pipe']});let stdout='',stderr='';
 child.stdout.on('data',chunk=>stdout+=chunk);child.stderr.on('data',chunk=>stderr+=chunk);
 child.stdin.end(options.input||'');const [code]=await once(child,'exit');return {code,stdout,stderr};
}
async function start(){
 service=spawn(process.execPath,['server/index.mjs'],{cwd:root,env:{...process.env,PORT:String(port),DATA_DIR:data,NODE_ENV:'production',INITIAL_USERNAME:'skill_owner',INITIAL_PASSWORD:password},stdio:['ignore','pipe','pipe']});
 for(const stream of [service.stdout,service.stderr])stream.on('data',chunk=>logs=(logs+chunk).slice(-8000));
 const until=Date.now()+40000;
 while(Date.now()<until){if(service.exitCode!==null)throw Error(logs);try{if((await fetch(base+'/healthz')).ok)return;}catch{}await new Promise(resolve=>setTimeout(resolve,100));}
 throw Error('Service startup timed out: '+logs);
}
async function stop(){if(service&&service.exitCode===null){const done=once(service,'exit');service.kill('SIGTERM');await done;}}
function browser(){let cookie='';return {async request(path,method='GET',body,headers={}){
 const form=body instanceof FormData;
 const response=await fetch(base+path,{method,headers:{...(!form?{'Content-Type':'application/json'}:{}),...(cookie?{Cookie:cookie}:{}),...headers},...(body!==undefined?{body:form?body:JSON.stringify(body)}:{})});
 if(response.headers.has('set-cookie'))cookie=response.headers.get('set-cookie').split(';')[0];
 const isZip=response.headers.get('content-type')?.includes('application/zip');
 const value=isZip?new Uint8Array(await response.arrayBuffer()):await response.json();
 return {status:response.status,value,headers:response.headers};
 }};}
async function ok(client,path,method='GET',body){const r=await client.request(path,method,body);assert([200,201].includes(r.status),JSON.stringify(r.value));return r.value;}
const unpack=archive=>Object.fromEntries(Object.entries(unzipSync(archive)).map(([name,bytes])=>[name,strFromU8(bytes)]));
function install(archive,name){const folder=join(data,name);for(const [file,bytes] of Object.entries(unzipSync(archive))){const target=join(folder,file);mkdirSync(dirname(target),{recursive:true});writeFileSync(target,bytes,{mode:0o600});}return join(folder,'gaojian');}
async function cli(folder,args,input='',error=false){const r=await processResult('python3',[join(folder,'scripts/gaojian.py'),...args],{input});assert.equal(r.code,error?1:0,r.stderr);return JSON.parse(error?r.stderr:r.stdout);}
const call=(folder,name,args={},extra=[])=>cli(folder,['call',name,'--args-file','-',...extra],JSON.stringify(args));
async function rawTool(client,token,name,args){
 const r=await client.request('/mcp','POST',{jsonrpc:'2.0',id:1,method:'tools/call',params:{name,arguments:args}},{Accept:'application/json, text/event-stream',Authorization:'Bearer '+token});
 assert.equal(r.status,200,JSON.stringify(r.value));return r.value.result;
}

try{
 await start();db=new DatabaseSync(join(data,'pimaf.sqlite'));
 const owner=browser(),guest=browser(),anon=browser();
 const publicZip=await anon.request('/skills/gaojian.zip');assert.equal(publicZip.status,200);
 assert.equal(publicZip.headers.get('cache-control'),'no-store, private');
 const blank=unpack(publicZip.value);assert.equal(JSON.parse(blank['gaojian/config.json']).api_key,'');
 assert(!Object.keys(blank).some(file=>/\.(?:tex|bib|pdf)$/i.test(file)));
 checks.push('public standard archive contains no credentials, paper identity or paper content');
 await ok(owner,'/api/auth/login','POST',{username:'skill_owner',password});
 const space=(await ok(owner,'/api/workspaces','POST',{id:crypto.randomUUID(),name:'Skill QA'})).workspace.id;
 const key=await ok(owner,'/api/auth/tokens','POST',{name:'Primary Skill',workspaceIds:[space],currentPassword:password});
 const other=await ok(owner,'/api/auth/tokens','POST',{name:'Other Skill',workspaceIds:[space],currentPassword:password});
 assert.equal((await owner.request('/api/auth/skill','POST',{tokenId:key.id},{Origin:'https://untrusted.invalid'})).status,403);
 assert.equal((await anon.request('/api/auth/skill','POST',{tokenId:key.id},{Authorization:'Bearer '+key.token})).status,401);
 const first=await ok(owner,'/api/auth/skill','POST',{tokenId:key.id}),second=await ok(owner,'/api/auth/skill','POST',{tokenId:other.id});
 const alpha=unpack(first),beta=unpack(second);
 assert.equal(JSON.parse(alpha['gaojian/config.json']).api_key,key.token);
 assert.equal(JSON.parse(beta['gaojian/config.json']).api_key,other.token);
 for(const name of Object.keys(alpha))if(name!=='gaojian/config.json'){assert.equal(alpha[name],beta[name]);assert.equal(alpha[name],blank[name]);assert(!alpha[name].includes(key.token));}
 assert(!db.prepare('SELECT payload FROM mcp_token_secrets WHERE token_id=?').get(key.id).payload.includes(key.token));
 const listed=(await ok(owner,'/api/auth/tokens')).tokens;assert(!JSON.stringify(listed).includes(key.token));
 checks.push('named-key downloads differ only in config; secrets are encrypted at rest and absent from token metadata');

 const beforeCopy=db.prepare('SELECT * FROM access_tokens WHERE id=?').get(key.id);
 const revealed=await owner.request('/api/auth/tokens/reveal','POST',{id:key.id});
 assert.equal(revealed.status,200);assert.equal(revealed.value.token,key.token);assert.equal(revealed.headers.get('cache-control'),'no-store');
 assert.equal((await ok(owner,'/api/auth/tokens/reveal','POST',{id:key.id})).token,key.token);
 assert.equal((await anon.request('/api/auth/tokens/reveal','POST',{id:key.id},{Authorization:'Bearer '+key.token})).status,401);
 assert.equal((await owner.request('/api/auth/tokens/reveal','POST',{id:key.id},{Origin:'https://untrusted.invalid'})).status,403);
 assert.equal((await owner.request('/api/auth/tokens/reveal','POST',{})).status,400);
 assert.deepEqual(db.prepare('SELECT * FROM access_tokens WHERE id=?').get(key.id),beforeCopy);
 const savedSecret=db.prepare('SELECT payload FROM mcp_token_secrets WHERE token_id=?').get(other.id).payload;
 db.prepare('DELETE FROM mcp_token_secrets WHERE token_id=?').run(other.id);
 for(const path of ['/api/auth/tokens/reveal','/api/auth/skill']){
  const result=await owner.request(path,'POST',path.endsWith('reveal')?{id:other.id}:{tokenId:other.id});
  assert.equal(result.status,409);assert(!/校验值|补填|原值|模板/.test(result.value.error));
 }
 db.prepare('INSERT INTO mcp_token_secrets(token_kind,token_id,payload) VALUES(?,?,?)').run('access',other.id,savedSecret);
 checks.push('copy returns the real key without changing identity or scope; session/origin checks protect retrieval and no recovery-input flow is exposed');

 const folder=install(first,'client');
 assert.deepEqual((await cli(folder,['workspaces'])).map(s=>s.id),[space]);
 const tools=await cli(folder,['tools']);assert.equal(tools.length,29);
 const memoryInitial=await cli(folder,['memory','--workspace','Skill QA','--status']);assert.equal(memoryInitial.revision,0);assert.equal(memoryInitial.index,'');
 const memoryNote={id:crypto.randomUUID(),body:'Use established terminology consistently.',resolution:'Use the same established term for the same concept.',resolvedAt:'2024-01-02T00:00:00Z',createdAt:'2024-01-01T00:00:00Z',actor:'Author',origin:'human',blockId:'test',lang:'en'};
 db.prepare('INSERT INTO checkpoints(id,label,payload,created_at,actor,workspace_id) VALUES(?,?,?,?,?,?)').run(crypto.randomUUID(),'Terminology review',JSON.stringify({comments:[memoryNote]}),'2024-01-03T00:00:00Z','Author',space);
 const memoryBatch=await cli(folder,['summarize-memory','--workspace','Skill QA']),ref=memoryBatch.sources[0].source_id;
 const memoryText=`Use the same established term for the same concept. [${ref}](#memory-${ref})`;
 await call(folder,'update_workspace_memory',{expected_memory_revision:0,batch_id:memoryBatch.batch_id,files:[{filename:'terminology.md',title:'Terminology consistency',description:'Keep established terms consistent.',content:memoryText,source_ids:[ref]}]},['--workspace','Skill QA']);
 const traced=await cli(folder,['memory','--workspace','Skill QA','--reference',ref,'--status']);assert.equal(traced.resolution,memoryNote.resolution);assert.match(traced.annotation_number,/^C\d+/);

 const memoryIndex=await processResult('python3',[join(folder,'scripts/gaojian.py'),'memory','--workspace','Skill QA']);
 assert.equal(memoryIndex.code,0,memoryIndex.stderr);assert.match(memoryIndex.stdout,/\[Terminology consistency\]\(terminology.md\)：/);assert(!memoryIndex.stdout.includes('Use the same established term'));
 const memoryBody=await processResult('python3',[join(folder,'scripts/gaojian.py'),'memory','--workspace','Skill QA','--file','terminology.md']);assert.equal(memoryBody.code,0,memoryBody.stderr);assert.equal(memoryBody.stdout.trim(),memoryText);
 assert.equal((await cli(folder,['summarize-memory','--workspace','Skill QA'])).batch_id,null);
 checks.push('skill memory commands print Markdown indexes/bodies, send explicit workspace names and prepare summaries without built-in API credentials');
 const tool=await cli(folder,['tools','add_annotation']);assert(tool.inputSchema.required.includes('model_provider'));
 for(const entry of tools)if(entry.inputSchema.properties.model_provider)assert(entry.inputSchema.properties.model_provider.enum.includes('Hunyuan'),entry.name);
 assert.equal((await cli(folder,['status'])).workspace.id,space);
 const initial=await call(folder,'read_manuscript',{full:true});
 const text='\\documentclass{article}\n\\title{Generic manuscript}\\author{A. Researcher}\n\\begin{document}\n\\maketitle\n\\begin{abstract}A generic abstract.\\end{abstract}\n\\section{Overview}\\label{sec:overview}\n\nAn initial statement for integration testing.\n\nA separate paragraph.\n\\end{document}\n';
 const form=new FormData();form.set('file',new Blob([text]),'manuscript.tex');form.set('revision',String(initial.revision));form.set('workspaceId',space);
 await ok(owner,'/api/import?workspace='+space,'POST',form);
 let current=await call(folder,'read_manuscript',{full:true}),target=current.blocks.find(b=>b.en?.includes('An initial statement'));
 const numbered=current.blocks.filter(block=>block.display_number!==null);
 assert.deepEqual(numbered.map(block=>block.display_number),numbered.map((_,index)=>index+1));
 assert.equal(numbered[0].en,'A generic abstract.');assert.equal(numbered[0].display_label,'01');
 assert(current.blocks.some(block=>block.type==='metadata'));
 assert(current.blocks.filter(block=>['title','author','metadata'].includes(block.type)).every(block=>block.display_number===null&&block.display_label===null));
 const oneBlock=await call(folder,'read_manuscript',{block_ids:[target.id]});
 assert.equal(oneBlock.blocks[0].display_number,target.display_number);
 const oneChapter=await call(folder,'read_manuscript',{chapter:target.chapter});
 assert.equal(oneChapter.blocks.find(block=>block.id===target.id).display_label,target.display_label);
 checks.push('MCP exposes global body numbers matching the website, skips hidden masthead/metadata and preserves numbering under filters');
 await call(folder,'apply_patch',{patches:[{block_id:target.id,language:'zh',old_text:target.zh,new_text:'用于集成测试的原始说明。'}],expected_revision:current.revision},['--provider','Hunyuan']);
 current=await call(folder,'read_manuscript',{full:true});
 const editAuthor=current.blocks.find(block=>block.id===target.id).changeTracking.zh.runs.find(run=>run.by)?.by;
 assert.equal(editAuthor.provider,'Hunyuan');assert.equal(editAuthor.username,'skill_owner');assert(editAuthor.userId);
 await call(folder,'confirm_translation_alignment',{block_id:target.id,expected_revision:current.revision},['--provider','ChatGPT']);
 current=await call(folder,'read_manuscript',{full:true});
 await call(folder,'retain_version',{label:'Integration checkpoint',expected_revision:current.revision},['--provider','ChatGPT']);
 const baseline=await cli(folder,['status']);assert.equal(baseline.changes.modified_block_count,0);
 current=await call(folder,'read_manuscript',{full:true});target=current.blocks.find(b=>b.id===target.id);
 await call(folder,'apply_patch',{patches:[{block_id:target.id,language:'en',old_text:'initial',new_text:'updated'}],expected_revision:current.revision},['--provider','ChatGPT']);
 let report=await cli(folder,['status']);assert.equal(report.changes.modified_block_count,1);assert(report.translation.en_updated_review_zh.includes(target.id));
 current=await call(folder,'read_manuscript',{full:true});
 await call(folder,'apply_patch',{patches:[{block_id:target.id,language:'en',old_text:'updated',new_text:'initial'}],expected_revision:current.revision},['--provider','ChatGPT']);
 report=await cli(folder,['status']);assert.equal(report.changes.modified_block_count,0);assert(!report.translation.en_updated_review_zh.includes(target.id));
 checks.push('Python client discovers all 29 tools; status counts actual text differences and clears changes after reverting');

 current=await call(folder,'read_manuscript',{full:true});
 await call(folder,'add_annotation',{block_id:target.id,language:'en',quote:'initial statement',body:'Explain this wording.',expected_revision:current.revision},['--provider','Hunyuan']);
 report=await cli(folder,['status']);assert.equal(report.annotations.open_ai,1);assert.equal(report.annotations.completed,0);assert(report.next_action.includes('wait_for_confirmation'));
 assert.equal((await call(folder,'read_manuscript',{full:true})).revision,report.revision);
 const comment=report.annotations.pending[0];
 assert.equal(comment.modelProvider,'Hunyuan');assert.equal(comment.authorUserId,editAuthor.userId);
 const missingProvider=await cli(folder,['call','resolve_annotation','--args-file','-'],JSON.stringify({comment_id:comment.id,expected_revision:report.revision}),true);
 assert(missingProvider.error.includes('供应商'));
 for(const [name,extra] of [['resolve_annotation',{}],['update_annotation',{status:'completed',body:'must not be saved'}]]){
  const rejected=await rawTool(owner,key.token,name,{workspace_id:space,comment_id:comment.id,expected_revision:report.revision,...extra});
  assert(rejected.isError);assert.equal(rejected.structuredContent.data.status,400);assert(rejected.structuredContent.data.error.includes('model_provider'));
 }
 assert.equal((await call(folder,'read_manuscript',{full:true})).revision,report.revision);
 let completion=await call(folder,'resolve_annotation',{comment_id:comment.id,resolution:'The wording is deliberate; no manuscript change is needed.',expected_revision:report.revision},['--provider','ChatGPT']);
 assert.deepEqual(completion.comment.resolvedByIdentity,{userId:editAuthor.userId,username:'skill_owner',origin:'ai',provider:'ChatGPT'});
 const completedAt=completion.comment.resolvedAt;
 const savedConfig=readFileSync(join(folder,'config.json'));
 writeFileSync(join(folder,'config.json'),JSON.stringify({...JSON.parse(savedConfig.toString()),model_provider:'Gemini'}));
 completion=await call(folder,'set_annotation_model',{comment_id:comment.id,model_target:'completion',model_provider:'Claude',expected_revision:completion.revision});
 writeFileSync(join(folder,'config.json'),savedConfig);
 assert.equal(completion.comment.modelProvider,'Hunyuan');assert.equal(completion.comment.resolvedByIdentity.provider,'Claude');assert.equal(completion.comment.resolvedAt,completedAt);
 assert.equal(completion.comment.resolvedByIdentity.originalProvider,'ChatGPT');
 checks.push('MCP and skill reject missing completion providers atomically; completion provider correction leaves creator, owning user and time unchanged');
 const editedResult=await call(folder,'update_annotation',{comment_id:comment.id,resolution:completion.comment.resolution+' Checked again.',expected_revision:completion.revision},['--provider','Claude']);
 assert.deepEqual(editedResult.comment.resolvedByIdentity,completion.comment.resolvedByIdentity);assert.equal(editedResult.comment.resolvedAt,completion.comment.resolvedAt);
 const priorCompletionVersion=crypto.randomUUID(),priorState=(await ok(owner,'/api/state?init=1&workspace='+space)).state;
 priorState.reviewBase={mode:'captured',manuscriptId:priorState.manuscriptId};
 const priorPayload=JSON.stringify(priorState);
 db.prepare('INSERT INTO checkpoints(id,label,payload,created_at,actor,workspace_id) VALUES(?,?,?,?,?,?)').run(priorCompletionVersion,'Prior completion fixture',priorPayload,new Date().toISOString(),'skill_owner',space);
 const reopened=await call(folder,'update_annotation',{comment_id:comment.id,status:'open',expected_revision:editedResult.revision},['--provider','Gemini']);
 assert(!reopened.comment.resolvedAt&&!reopened.comment.resolvedByIdentity&&!reopened.comment.resolvedBy);assert.equal(reopened.comment.resolution,editedResult.comment.resolution);
 const recompleted=await call(folder,'update_annotation',{comment_id:comment.id,status:'completed',expected_revision:reopened.revision},['--provider','Gemini']);
 assert.equal(recompleted.comment.modelProvider,'Hunyuan');assert.equal(recompleted.comment.resolvedByIdentity.provider,'Gemini');
 const historicalCorrection=await call(folder,'set_annotation_model',{comment_id:comment.id,version_id:priorCompletionVersion,model_target:'completion',model_provider:'DeepSeek',expected_revision:recompleted.revision});
 assert.equal(historicalCorrection.comment.resolvedByIdentity.provider,'DeepSeek');assert.equal(historicalCorrection.comment.resolvedAt,completedAt);
 assert.equal(historicalCorrection.revision,recompleted.revision);
 assert.equal(db.prepare('SELECT payload FROM checkpoints WHERE id=?').get(priorCompletionVersion).payload,priorPayload);
 assert.equal((await call(folder,'read_manuscript',{full:true})).comments.find(c=>c.id===comment.id).resolvedByIdentity.provider,'Gemini');
 assert.equal((await call(folder,'read_version',{version_id:priorCompletionVersion})).state.comments.find(c=>c.id===comment.id).resolvedByIdentity.provider,'DeepSeek');
 checks.push('historical provider correction is bound to one completion event and leaves the saved snapshot and later completion unchanged');
 report=await cli(folder,['status']);assert.equal(report.annotations.open,0);assert.equal(report.annotations.completed,1);
 await call(folder,'retain_version',{label:'Resolved review',expected_revision:report.revision},['--provider','ChatGPT']);
 report=await cli(folder,['status']);assert.equal(report.annotations.completed,0);assert.equal(report.annotations.archived,1);
 const history=await call(folder,'read_version',{version_id:report.checkpoint.id});assert(history.state.comments.some(c=>c.resolution?.includes('wording is deliberate')));
 assert.equal(history.state.comments.find(c=>c.id===comment.id).modelProvider,'Hunyuan');
 assert.deepEqual(history.state.comments.find(c=>c.id===comment.id).resolvedByIdentity,recompleted.comment.resolvedByIdentity);
 assert.equal(history.state.comments.find(c=>c.id===comment.id).resolvedAt,recompleted.comment.resolvedAt);
 assert(history.state.blocks[target.id].changeTracking.zh.runs.some(run=>run.by?.provider==='Hunyuan'&&run.by.userId===editAuthor.userId));
 assert.equal(history.blocks.find(block=>block.id===target.id).display_number,target.display_number);
 assert.equal(history.blocks.find(block=>block.id===target.id).display_label,target.display_label);
 checks.push('Hunyuan annotations and edits preserve model and owner identity in current text and retained history; status separates annotation states');

 const resource=join(data,'payload.bin'),download=join(data,'download.bin'),payload=Buffer.alloc(2*1024*1024+321);for(let i=0;i<payload.length;i++)payload[i]=i%251;
 writeFileSync(resource,payload);report=await cli(folder,['status']);
 await cli(folder,['upload-file',resource,'assets/payload.bin','--revision',String(report.revision),'--provider','ChatGPT']);
 await cli(folder,['download-file','assets/payload.bin',download]);assert.deepEqual(readFileSync(download),payload);
 report=await cli(folder,['status']);await call(folder,'rename_project_file',{path:'assets/payload.bin',new_path:'assets/renamed.bin',expected_revision:report.revision},['--provider','ChatGPT']);
 report=await cli(folder,['status']);await call(folder,'delete_project_file',{path:'assets/renamed.bin',expected_revision:report.revision},['--provider','ChatGPT']);
 report=await cli(folder,['status']);await call(folder,'restore_project_file',{path:'assets/renamed.bin',expected_revision:report.revision},['--provider','ChatGPT']);
 checks.push('binary upload/download preserves bytes across pages; generic calls support rename/delete/restore');

 const preserved=['config.json','state.json','SKILL.md','scripts/gaojian.py'];
 const localFiles=new Map(preserved.map(name=>[name,readFileSync(join(folder,name))]));
 const removedCommand=await processResult('python3',[join(folder,'scripts/gaojian.py'),'sync']);
 assert.equal(removedCommand.code,2);assert(removedCommand.stderr.includes('invalid choice'));
 assert(!removedCommand.stderr.includes(key.token));
 for(const [name,bytes] of localFiles)assert.deepEqual(readFileSync(join(folder,name)),bytes);
 if(process.platform!=='win32')assert.equal(statSync(join(folder,'config.json')).mode&0o777,0o600);
 const unconfigured=install(publicZip.value,'unconfigured');assert((await cli(unconfigured,['workspaces'],'',true)).error.includes('未配置密钥'));
 const configured=await cli(unconfigured,['configure','--token-stdin','--provider','Hunyuan'],key.token+'\n');assert.equal(configured.configured,true);assert(!JSON.stringify(configured).includes(key.token));
 assert.equal(JSON.parse(readFileSync(join(unconfigured,'config.json'),'utf8')).model_provider,'Hunyuan');
 checks.push('removed self-update command leaves credentials, workspace state and installed files unchanged; first-use setup validates without echo');

 await ok(guest,'/api/auth/register','POST',{username:'skill_guest',password});
 const invite=await ok(owner,'/api/shares?workspace='+space,'POST',{});await ok(guest,'/api/shares/accept','POST',{token:invite.token});
 assert.equal((await guest.request('/api/auth/skill','POST',{tokenId:key.id})).status,404);
 assert.equal((await guest.request('/api/auth/tokens/reveal','POST',{id:key.id})).status,404);
 const guestKey=await ok(guest,'/api/auth/tokens','POST',{name:'Guest comment key',workspaceIds:[space],currentPassword:password});
 assert.equal((await owner.request('/api/auth/skill','POST',{tokenId:guestKey.id})).status,404);
 assert.equal((await owner.request('/api/auth/tokens/reveal','POST',{id:guestKey.id})).status,404);
 assert.equal((await ok(guest,'/api/auth/tokens/reveal','POST',{id:guestKey.id})).token,guestKey.token);
 const guestFolder=install(await ok(guest,'/api/auth/skill','POST',{tokenId:guestKey.id}),'guest');
 const guestDoc=await call(guestFolder,'read_manuscript',{full:true});
 const denied=await cli(guestFolder,['call','apply_patch','--provider','ChatGPT','--args-file','-'],JSON.stringify({patches:[{block_id:target.id,language:'en',old_text:'initial',new_text:'forbidden'}],expected_revision:guestDoc.revision}),true);
 assert(denied.error.includes('403'));
 await call(guestFolder,'add_annotation',{block_id:target.id,language:'en',quote:'initial statement',body:'Guest-owned AI note.',expected_revision:guestDoc.revision},['--provider','Gemini']);
 const guestNote=(await call(guestFolder,'read_manuscript',{full:true})).comments.find(c=>c.body==='Guest-owned AI note.');
 assert.equal(guestNote.authorUserId,db.prepare('SELECT user_id FROM collab_tokens WHERE id=?').get(guestKey.id).user_id);
 const discussionId = crypto.randomUUID();
 const discussion = await ok(owner, '/api/action?workspace=' + space, 'POST', {
  id: crypto.randomUUID(), kind: 'comment',
  comment: { id: discussionId, blockId: target.id, lang: 'en', quote: 'initial statement', body: 'Owner question.',
   replies: [{ body: 'Forged follow-up' }] },
 });
 const humanReplyAction = { id: crypto.randomUUID(), kind: 'annotation_reply', commentId: discussionId,
  body: 'A collaborator follow-up.', expectedRevision: discussion.revision, modelProvider: 'Gemini' };
 const humanReply = await ok(guest, '/api/action?workspace=' + space, 'POST', humanReplyAction);
 const retried = await ok(guest, '/api/action?workspace=' + space, 'POST', humanReplyAction);
 assert.equal(retried.revision, humanReply.revision);
 const guestReply = await call(guestFolder, 'add_annotation_reply', {
  comment_id: discussionId, body: 'An AI follow-up on the discussion.', expected_revision: humanReply.revision,
 }, ['--provider', 'Claude']);
 assert.equal(guestReply.comment.status, 'open');
 assert.equal(guestReply.comment.authorUserId, editAuthor.userId);
 assert.deepEqual(guestReply.comment.replies.map(({ body, author }) => ({ body, author })), [
  { body: humanReplyAction.body, author: { userId: guestNote.authorUserId, username: 'skill_guest', origin: 'human' } },
  { body: 'An AI follow-up on the discussion.', author: { userId: guestNote.authorUserId, username: 'skill_guest', origin: 'ai', provider: 'Claude' } },
 ]);
 const pendingDiscussion = (await cli(guestFolder, ['status'])).annotations.pending.find(comment => comment.id === discussionId);
 assert.deepEqual(pendingDiscussion.replies, guestReply.comment.replies);
 checks.push('comment-only members can post human and AI follow-ups to another user’s annotation with trusted identities and no duplicate retry');
 const handledGuest=await call(folder,'resolve_annotation',{comment_id:guestNote.id,expected_revision:(await call(folder,'read_manuscript',{full:true})).revision},['--provider','Hunyuan']);
 assert.equal(handledGuest.comment.authorUserId,guestNote.authorUserId);assert.equal(handledGuest.comment.resolvedByIdentity.userId,editAuthor.userId);
 assert.equal(handledGuest.comment.resolvedByIdentity.provider,'Hunyuan');assert.equal(handledGuest.comment.modelProvider,'Gemini');
 const wrongOwner=await rawTool(guest,guestKey.token,'set_annotation_model',{workspace_id:space,comment_id:guestNote.id,model_target:'completion',model_provider:'Claude',expected_revision:handledGuest.revision});
 assert(wrongOwner.isError);assert.equal(wrongOwner.structuredContent.data.status,403);
 const ownerFixed=await ok(owner,'/api/action?workspace='+space,'POST',{id:crypto.randomUUID(),kind:'annotation_model',commentId:guestNote.id,modelTarget:'completion',modelProvider:'Claude',baseResolvedAt:handledGuest.comment.resolvedAt,expectedRevision:handledGuest.revision});
 assert.equal(ownerFixed.state.comments.find(c=>c.id===guestNote.id).resolvedByIdentity.provider,'Claude');
 assert.equal(ownerFixed.state.comments.find(c=>c.id===guestNote.id).modelProvider,'Gemini');
 const humanId=crypto.randomUUID();
 await ok(guest,'/api/action?workspace='+space,'POST',{id:crypto.randomUUID(),kind:'comment',comment:{id:humanId,blockId:target.id,lang:'en',quote:'initial statement',body:'A human terminology question.',actor:'forged',origin:'ai',authorUserId:editAuthor.userId,resolvedAt:'forged',resolvedByIdentity:{userId:editAuthor.userId,username:'forged',origin:'ai',provider:'Claude'}}});
 let human=(await call(guestFolder,'read_manuscript',{full:true})).comments.find(c=>c.id===humanId);
 assert.equal(human.origin,'human');assert.equal(human.authorUserId,guestNote.authorUserId);assert(!human.resolvedByIdentity&&!human.resolvedAt);
 const aiHandledHuman=await call(guestFolder,'resolve_annotation',{comment_id:humanId,resolution:'Terminology checked; no text changes are needed.',expected_revision:(await call(guestFolder,'read_manuscript',{full:true})).revision},['--provider','Hunyuan']);
 assert.deepEqual(aiHandledHuman.comment.resolvedByIdentity,{userId:guestNote.authorUserId,username:'skill_guest',origin:'ai',provider:'Hunyuan'});
 const handlerFixed=await call(guestFolder,'set_annotation_model',{comment_id:humanId,model_target:'completion',model_provider:'Kimi',expected_revision:aiHandledHuman.revision});
 assert.equal(handlerFixed.comment.origin,'human');assert.equal(handlerFixed.comment.modelProvider,undefined);assert.equal(handlerFixed.comment.resolvedByIdentity.provider,'Kimi');
 await ok(guest,'/api/action?workspace='+space,'POST',{id:crypto.randomUUID(),kind:'annotation',commentId:humanId,annotationStatus:'open'});
 await ok(guest,'/api/action?workspace='+space,'POST',{id:crypto.randomUUID(),kind:'resolve',commentId:humanId});
 human=(await call(guestFolder,'read_manuscript',{full:true})).comments.find(c=>c.id===humanId);
 assert.deepEqual(human.resolvedByIdentity,{userId:guestNote.authorUserId,username:'skill_guest',origin:'human'});
 const humanRejection=await rawTool(owner,key.token,'set_annotation_model',{workspace_id:space,comment_id:humanId,model_target:'completion',model_provider:'ChatGPT',expected_revision:(await call(folder,'read_manuscript',{full:true})).revision});
 assert(humanRejection.isError);assert.equal(humanRejection.structuredContent.data.status,404);
 checks.push('website and MCP enforce handler ownership, allow workspace owner correction, support AI handling human notes and reject converting human completions to AI');
 checks.push('completion identity is authenticated, distinct from creator, preserved through history/result edits, and cleared/replaced on reopen for human and AI handlers');
 const latest = await call(folder, 'read_manuscript');
 await ok(owner, '/api/shares?workspace=' + space, 'PATCH', { userId: guestNote.authorUserId, canComment: false });
 assert.equal((await guest.request('/api/action?workspace=' + space, 'POST', {
  ...humanReplyAction, id: crypto.randomUUID(), expectedRevision: latest.revision,
 })).status, 403);
 const deniedReply = await rawTool(guest, guestKey.token, 'add_annotation_reply', {
  workspace_id: space, comment_id: discussionId, body: 'Denied follow-up', model_provider: 'Claude', expected_revision: latest.revision,
 });
 assert.equal(deniedReply.structuredContent.data.status, 403);
 assert.equal((await cli(folder,['call','list_versions','--workspace','main','--args','{}'],'',true)).error.includes('明确选择'),true);
 checks.push('downloads enforce session ownership; scoped skills cannot access other workspaces; shared comment-only identity can annotate but cannot edit');

 await stop();await start();assert.equal((await ok(owner,'/api/auth/skill','POST',{tokenId:key.id})).length>0,true);
 assert.deepEqual((await call(folder, 'read_manuscript')).comments.find(comment => comment.id === discussionId).replies, guestReply.comment.replies);
 assert.equal((await ok(owner,'/api/auth/tokens/reveal','POST',{id:key.id})).token,key.token);
 const backup=await processResult(process.execPath,['server/backup.mjs'],{env:{...process.env,DATA_DIR:data}});assert.equal(backup.code,0,backup.stderr);
 assert(existsSync(backup.stdout.trim()+'.key'));
 await ok(owner,'/api/auth/tokens','DELETE',{id:key.id});
 assert.equal((await owner.request('/api/auth/skill','POST',{tokenId:key.id})).status,404);
 assert.equal((await owner.request('/api/auth/tokens/reveal','POST',{id:key.id})).status,404);
 assert.equal(db.prepare('SELECT count(*) AS n FROM mcp_token_secrets WHERE token_id=?').get(key.id).n,0);
 assert((await cli(folder,['workspaces'],'',true)).error.includes('401'));
 checks.push('encrypted keys survive restart with backup key file; revocation deletes export secret and invalidates installed skill');
 console.log(JSON.stringify({passed:checks.length,checks,data},null,2));
}finally{await stop();db?.close();}
