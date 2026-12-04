import assert from 'node:assert/strict';
import {mkdtempSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {spawn} from 'node:child_process';
import {once} from 'node:events';
import {createServer} from 'node:net';
import {zipSync,strToU8} from 'fflate';

const data=mkdtempSync(join(tmpdir(),'gaojian-drop-qa-'));
const socket=createServer().listen(0,'127.0.0.1');await once(socket,'listening');
const port=socket.address().port;await new Promise(resolve=>socket.close(resolve));
const base='http://127.0.0.1:'+port,password='FileDropQA2026';
let logs='';
const server=spawn(process.execPath,['server/index.mjs'],{env:{...process.env,PORT:String(port),DATA_DIR:data,NODE_ENV:'production',INITIAL_USERNAME:'drop_owner',INITIAL_PASSWORD:password},stdio:['ignore','pipe','pipe']});
for(const stream of [server.stdout,server.stderr])stream.on('data',chunk=>logs=(logs+chunk).slice(-6000));
function client(){let cookie='';return {async request(path,method='GET',value){
 const form=value instanceof FormData;
 const response=await fetch(base+path,{method,headers:{...(cookie?{Cookie:cookie}:{}),...(!form&&value!==undefined?{'Content-Type':'application/json'}:{})},...(value!==undefined?{body:form?value:JSON.stringify(value)}:{})});
 if(response.headers.has('set-cookie'))cookie=response.headers.get('set-cookie').split(';')[0];
 return {status:response.status,value:response.headers.get('content-type')?.includes('application/json')?await response.json():Buffer.from(await response.arrayBuffer())};
}};}
async function ok(who,path,method='GET',value){const result=await who.request(path,method,value);assert([200,201].includes(result.status),JSON.stringify(result));return result.value;}
try{
 for(let i=0;;i++){
  if(server.exitCode!==null)throw Error(logs);
  try{if((await fetch(base+'/healthz')).ok)break;}catch{}
  assert(i<200,logs);await new Promise(resolve=>setTimeout(resolve,100));
 }
 const owner=client(),guest=client(),anonymous=client();
 await ok(owner,'/api/auth/login','POST',{username:'drop_owner',password});
 const workspace=(await ok(owner,'/api/workspaces','POST',{id:crypto.randomUUID(),name:'Drop QA'})).workspace.id;
 const endpoint='/api/files?workspace='+workspace;
 const tex=String.raw`\documentclass{article}
\title{Drag and drop specimen}\author{A. Researcher}
\begin{document}\maketitle
\section{Overview}
A paragraph used only for upload verification.
\end{document}`;
 const zip=zipSync({'main.tex':strToU8(tex),'figures/old.txt':strToU8('old-left'),'figures/deep/anchor.txt':strToU8('nested'),'other/old.txt':strToU8('old-right')});
 const form=new FormData();form.set('file',new File([zip],'project.zip'));form.set('revision','0');
 let doc=await ok(owner,'/api/import?workspace='+workspace,'POST',form);
 const manuscriptId=doc.state.manuscriptId;
 function upload(path,content,{revision=doc.revision,replace=false}={}){
  const form=new FormData();form.set('file',new File([content],path.split('/').at(-1)));form.set('path',path);form.set('replace',String(replace));
  form.set('revision',String(revision));form.set('id',crypto.randomUUID());form.set('manuscriptId',manuscriptId);return form;
 }
 const original=await ok(owner,endpoint+'&path=main.tex');
 doc=await ok(owner,endpoint,'POST',upload('figures/deep/new.txt','first'));
 doc=await ok(owner,endpoint,'POST',upload('other/new.txt','second'));
 assert.equal((await ok(owner,endpoint+'&path=figures/deep/new.txt')).toString(),'first');
 assert.equal((await ok(owner,endpoint+'&path=other/new.txt')).toString(),'second');
 assert.equal((await owner.request(endpoint,'POST',upload('figures/old.txt','wrong'))).status,409);
 assert.equal((await ok(owner,endpoint+'&path=figures/old.txt')).toString(),'old-left');
 doc=await ok(owner,endpoint,'POST',upload('figures/old.txt','replaced',{replace:true}));
 assert.equal((await ok(owner,endpoint+'&path=figures/old.txt')).toString(),'replaced');
 assert.equal((await ok(owner,endpoint+'&path=other/old.txt')).toString(),'old-right');
 assert.deepEqual(await ok(owner,endpoint+'&path=main.tex'),original);
 const before=doc.revision;
 assert.equal((await owner.request(endpoint,'POST',upload('../escape.txt','invalid'))).status,400);
 assert.equal((await owner.request(endpoint,'POST',upload('figures/old.txt/child','invalid'))).status,409);
 assert.equal((await ok(owner,'/api/state?workspace='+workspace)).revision,before);
 doc=await ok(owner,endpoint,'POST',upload('batch-first.txt','first',{revision:before}));
 assert.equal((await owner.request(endpoint,'POST',upload('batch-stale.txt','stale',{revision:before}))).status,409);
 assert.equal((await owner.request(endpoint+'&path=batch-stale.txt')).status,404);
 assert.equal((await ok(owner,endpoint+'&path=batch-first.txt')).toString(),'first');
 await ok(guest,'/api/auth/register','POST',{username:'drop_guest',password});
 const invitation=await ok(owner,'/api/shares?workspace='+workspace,'POST',{});
 await ok(guest,'/api/shares/accept','POST',{token:invitation.token});
 assert.equal((await guest.request(endpoint,'POST',upload('not-allowed.txt','denied'))).status,403);
 assert.equal((await anonymous.request(endpoint,'POST',upload('anonymous.txt','denied'))).status,401);
 assert.equal((await owner.request(endpoint+'&path=not-allowed.txt')).status,404);
 const other=(await ok(owner,'/api/workspaces','POST',{id:crypto.randomUUID(),name:'Independent QA'})).workspace.id;
 assert.equal((await owner.request('/api/files?workspace='+other+'&path=figures/old.txt')).status,404);
 console.log(JSON.stringify({passed:6,foldersAndRoot:true,explicitOverwrite:true,otherFilesUnchanged:true,revisionConflicts:true,sharedPermissions:true,workspaceIsolation:true,data,workspace}));
}finally{
 if(server.exitCode===null){const ended=once(server,'exit');server.kill('SIGTERM');await ended;}
}
