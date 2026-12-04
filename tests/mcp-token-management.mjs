// Starts a disposable service; never uses a deployed manuscript or real keys.
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createServer } from 'node:net';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { fileURLToPath } from 'node:url';
import { randomUUID } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';

const root=fileURLToPath(new URL('../',import.meta.url));
const data=mkdtempSync(join(tmpdir(),'gaojian-token-management-'));
const reservation=createServer().listen(0,'127.0.0.1');await once(reservation,'listening');
const port=reservation.address().port;await new Promise(resolve=>reservation.close(resolve));
const base='http://127.0.0.1:'+port, password='token-management-test-password', checks=[], clients=[];
let service,logs='',db;
async function start(){
 logs='';service=spawn(process.execPath,['server/index.mjs'],{cwd:root,env:{...process.env,NODE_ENV:'production',PORT:String(port),DATA_DIR:data,INITIAL_USERNAME:'token_owner',INITIAL_PASSWORD:password},stdio:['ignore','pipe','pipe']});
 for(const stream of [service.stdout,service.stderr])stream.on('data',chunk=>{logs=(logs+chunk).slice(-8000);});
 const until=Date.now()+30000;
 while(Date.now()<until){
  if(service.exitCode!==null)throw new Error('Test service exited: '+logs);
  try{if((await fetch(base+'/healthz')).ok)return;}catch{}
  await new Promise(resolve=>setTimeout(resolve,100));
 }
 throw new Error('Test service not ready: '+logs);
}
async function stop(){if(service&&service.exitCode===null){const exited=once(service,'exit');service.kill('SIGTERM');await exited;}}
function browser(){let cookie='';return {async request(path,method='GET',body,headers={}){
 const response=await fetch(base+path,{method,headers:{'Content-Type':'application/json',...(cookie?{Cookie:cookie}:{}),...headers},...(body!==undefined?{body:JSON.stringify(body)}:{})});
 if(response.headers.has('set-cookie'))cookie=response.headers.get('set-cookie').split(';')[0];
 const value=await response.json();return {status:response.status,value};
}};}
async function ok(client,path,method='GET',body){const result=await client.request(path,method,body);assert([200,201].includes(result.status),JSON.stringify(result));return result.value;}
async function connect(token){const client=new Client({name:'key-management-test',version:'1'});await client.connect(new StreamableHTTPClientTransport(new URL(base+'/mcp'),{requestInit:{headers:{Authorization:'Bearer '+token}}}));clients.push(client);return client;}
async function call(client,name,args={},error=false){const value=await client.callTool({name,arguments:args});assert.equal(!!value.isError,error);return value.structuredContent?.data??JSON.parse(value.content[0].text);}
const sorted=items=>[...items].sort();
const ids=async client=>sorted((await call(client,'list_workspaces')).map(space=>space.id));
const row=id=>db.prepare('SELECT * FROM access_tokens WHERE id=?').get(id);
try{
 await start();db=new DatabaseSync(join(data,'pimaf.sqlite'),{readOnly:true});
 const owner=browser(),guest=browser(),anonymous=browser();
 await ok(owner,'/api/auth/login','POST',{username:'token_owner',password});
 const b=(await ok(owner,'/api/workspaces','POST',{id:randomUUID(),name:'Token Space B'})).workspace.id;
 const c=(await ok(owner,'/api/workspaces','POST',{id:randomUUID(),name:'Token Space C'})).workspace.id;
 const alpha=await ok(owner,'/api/auth/tokens','POST',{name:'Alpha',currentPassword:password});
 const beta=await ok(owner,'/api/auth/tokens','POST',{name:'Beta',currentPassword:password});
 const alphaBefore=row(alpha.id),betaBefore=row(beta.id);
 const agent=await connect(alpha.token);
 assert.deepEqual(await ids(agent),sorted(['main',b,c]));
 await ok(owner,'/api/auth/tokens','PATCH',{id:alpha.id,name:'Alpha scoped',workspaceIds:['Token Space B']});
 assert.deepEqual(await ids(agent),[b]);
 assert.equal((await call(agent,'list_versions',{workspace_id:'main'},true)).status,403);
 assert.equal((await owner.request('/mcp?workspace=main','POST',{jsonrpc:'2.0',id:1,method:'tools/list'},{Authorization:'Bearer '+alpha.token})).status,403);
 checks.push('scope changes immediately affect an already connected MCP client');

 await ok(owner,'/api/auth/tokens','PATCH',{id:alpha.id,name:'Alpha renamed'});
 assert.deepEqual(await ids(agent),[b]);
 const metadata=(await ok(owner,'/api/auth/tokens')).tokens.find(key=>key.id===alpha.id);
 assert.equal(metadata.name,'Alpha renamed');assert.deepEqual(metadata.workspaceIds,[b]);
 assert.equal(row(alpha.id).token_hash,alphaBefore.token_hash);assert.equal(row(alpha.id).created_at,alphaBefore.created_at);
 assert.deepEqual(row(beta.id),betaBefore);
 assert(!JSON.stringify(metadata).includes(alpha.token));assert(!JSON.stringify(metadata).includes('token_hash'));
 checks.push('renaming preserves key identity, token, scopes and other keys; metadata never reveals secrets');

 await ok(owner,'/api/auth/tokens','PATCH',{id:alpha.id,workspaceIds:['main',b,b]});
 assert.deepEqual(await ids(agent),sorted(['main',b]));assert.equal(row(alpha.id).workspace_id,null);
 await call(agent,'list_versions',{workspace_id:'main'});
 await ok(owner,'/api/auth/tokens','PATCH',{id:alpha.id,workspaceIds:[]});
 assert.deepEqual(await ids(agent),sorted(['main',b,c]));assert.equal(row(alpha.id).workspace_id,null);
 assert.equal(db.prepare("SELECT count(*) AS n FROM mcp_token_workspaces WHERE token_kind='access' AND token_id=?").get(alpha.id).n,0);
 checks.push('single, multiple and all-workspace transitions clear obsolete legacy restrictions');

 const beforeInvalid=(await ok(owner,'/api/auth/tokens')).tokens;
 for(const patch of [{name:''},{name:' '.repeat(3)},{name:'x'.repeat(81)},{workspaceIds:'main'},{workspaceIds:['']},{workspaceIds:[123]},{name:'Must not save',workspaceIds:['does-not-exist']}]){
  assert([400,403,404].includes((await owner.request('/api/auth/tokens','PATCH',{id:alpha.id,...patch})).status));
 }
 assert.deepEqual((await ok(owner,'/api/auth/tokens')).tokens,beforeInvalid);
 assert.equal((await owner.request('/api/auth/tokens','PATCH',{id:randomUUID(),name:'Missing'})).status,404);
 assert.equal((await anonymous.request('/api/auth/tokens','PATCH',{id:alpha.id,name:'Bearer attack'},{Authorization:'Bearer '+alpha.token})).status,401);
 assert.equal((await owner.request('/api/auth/tokens','PATCH',{id:alpha.id,name:'Cross-site attack'},{Origin:'https://untrusted.invalid'})).status,403);
 checks.push('invalid edits are atomic; session authentication and origin checks protect management');

 await ok(guest,'/api/auth/register','POST',{username:'token_guest',password});
 const shared=await ok(owner,'/api/shares?workspace=main','POST',{});
 await ok(guest,'/api/shares/accept','POST',{token:shared.token});
 const own=(await ok(guest,'/api/workspaces','POST',{id:randomUUID(),name:'Guest private'})).workspace.id;
 const guestKey=await ok(guest,'/api/auth/tokens','POST',{name:'Guest shared',workspaceIds:['main'],currentPassword:password});
 const guestAgent=await connect(guestKey.token);assert.deepEqual(await ids(guestAgent),['main']);
 assert.equal((await guest.request('/api/auth/tokens','PATCH',{id:alpha.id,name:'Foreign attack'})).status,404);
 assert.equal((await owner.request('/api/auth/tokens','PATCH',{id:guestKey.id,name:'Foreign attack'})).status,404);
 assert.equal((await guest.request('/api/auth/tokens','PATCH',{id:guestKey.id,name:'Must not save',workspaceIds:[b]})).status,403);
 assert.equal((await owner.request('/api/auth/tokens','PATCH',{id:alpha.id,name:'Must not save',workspaceIds:[own]})).status,403);
 await ok(guest,'/api/auth/tokens','PATCH',{id:guestKey.id,name:'Guest own and shared',workspaceIds:['main',own]});
 assert.deepEqual(await ids(guestAgent),sorted(['main',own]));
 assert.equal((await ok(guest,'/api/auth/tokens')).tokens[0].name,'Guest own and shared');
 assert.deepEqual(row(beta.id),betaBefore);
 checks.push('each user edits only their own keys; owned and shared workspace scopes respect membership');

 await ok(owner,'/api/auth/tokens','PATCH',{id:alpha.id,workspaceIds:['main',b]});
 db.close();db=null;await stop();await start();
 assert.deepEqual(await ids(agent),sorted(['main',b]));
 assert.deepEqual(await ids(guestAgent),sorted(['main',own]));
 assert.equal((await ok(owner,'/api/auth/tokens')).tokens.find(key=>key.id===alpha.id).name,'Alpha renamed');
 checks.push('independent key names and scopes persist across a service restart');
 await ok(owner,'/api/auth/tokens','DELETE',{id:alpha.id});
 await assert.rejects(()=>agent.listTools(),error=>error.code===401);
 assert.equal((await owner.request('/api/auth/tokens','PATCH',{id:alpha.id,name:'Resurrect'})).status,404);
 assert((await ids(await connect(beta.token))).includes(c));
 checks.push('confirmed revocation invalidates an existing client without changing other keys');
 console.log(JSON.stringify({passed:checks.length,checks},null,2));
}finally{
 await Promise.allSettled(clients.map(client=>client.close()));
 db?.close();await stop();rmSync(data,{recursive:true,force:true});
}
