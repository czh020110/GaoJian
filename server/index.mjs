import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import next from 'next';
import {recoverAgentRuns} from './agent-store.mjs';
import {openAgentStream} from './agent-stream.mjs';
import {startLoopbackCallback} from './oauth.mjs';
import {getDatabase,backupDatabase,pruneExpiredManuscriptBackups,resolveWorkspaceIdentifier,legacyPaperDir} from './database.mjs';
import {initializeAccount,currentAccount,accountById,accountByName,validateUsername,registerAccount,verifyPassword,hashPassword,createSession,sessionFromRequest,bearerFromRequest,setSessionCookie,createAccessToken,listAccessTokens,updateAccessToken,revokeAccessToken,accessTokenSecret,loginLimit,failedLogin,clearLoginFailures,digest} from './auth.mjs';
import {sendSkillArchive} from './skill-package.mjs';
import {handleMcpOAuth} from './mcp-oauth.mjs';
import {mcpAuthChallenge,listOAuthConnections,revokeOAuthConnection} from './mcp-oauth-store.mjs';
import {startMemoryWorker} from './memory-runtime.mjs';
import {workspaceAccess,requireWorkspace,participants,createInvite,inviteLinkToken,acceptInvite,listShares,updateMember,revokeInvite} from './collaboration.mjs';
process.umask(0o077);
const port=Number(process.env.PORT||3000),dev=process.env.NODE_ENV!=='production';
await initializeAccount();
recoverAgentRuns();
const oauthCallbackServer = startLoopbackCallback();
const app=next({dev,hostname:'0.0.0.0',port});await app.prepare();const handle=app.getRequestHandler();
const staticAuth=new Map([
 ['/login',{file:'server/login.html',type:'text/html; charset=utf-8'}],
 ['/join',{file:'server/login.html',type:'text/html; charset=utf-8'}],
 ['/login.css',{file:'server/login.css',type:'text/css; charset=utf-8'}],
 ['/login.js',{file:'server/login.js',type:'text/javascript; charset=utf-8'}],
 ['/oauth.css',{file:'server/mcp-oauth.css',type:'text/css; charset=utf-8'}],
 ['/oauth.js',{file:'server/mcp-oauth.js',type:'text/javascript; charset=utf-8'}],
 ['/favicon.svg',{file:'public/favicon.svg',type:'image/svg+xml'}],
]);
function json(res,status,value){res.statusCode=status;res.setHeader('Content-Type','application/json; charset=utf-8');res.setHeader('Cache-Control','no-store');res.end(JSON.stringify(value));}
const paperAssetTypes = new Map([
 ['.png','image/png'],['.jpg','image/jpeg'],['.jpeg','image/jpeg'],['.webp','image/webp'],
 ['.gif','image/gif'],['.svg','image/svg+xml'],['.pdf','application/pdf'],['.json','application/json'],
]);
async function sendLegacyAsset(req,res,pathname){
 if(req.method!=='GET'&&req.method!=='HEAD')return json(res,405,{error:'请求方法不受支持'});
 let content,stat;
 try{
  const root=await fs.promises.realpath(legacyPaperDir);
  const folder=path.join(root,pathname.startsWith('/paper/')?'paper':'figures');
  const file=await fs.promises.realpath(path.join(root,pathname.slice(1)));
  if(!file.startsWith(folder+path.sep))return json(res,404,{error:'资源不存在'});
  stat=await fs.promises.stat(file);
  if(!stat.isFile())return json(res,404,{error:'资源不存在'});
  if(req.method==='GET')content=await fs.promises.readFile(file);
 }catch(error){
  if(error.code==='ENOENT'||error.code==='ENOTDIR')return json(res,404,{error:'资源不存在'});
  throw error;
 }
 res.writeHead(200,{
  'Content-Type':paperAssetTypes.get(path.extname(pathname).toLowerCase())||'text/plain; charset=utf-8',
  'Content-Length':content?.length??stat.size,
  'Content-Security-Policy':"default-src 'none'; sandbox",
 });
 return res.end(content);
}
function redirect(res,to){res.writeHead(303,{Location:to,'Cache-Control':'no-store'});res.end();}
async function body(req,limit=32768){const chunks=[];let size=0;for await(const chunk of req){size+=chunk.length;if(size>limit)throw Object.assign(new Error('请求内容过大'),{status:413});chunks.push(chunk);}try{return JSON.parse(Buffer.concat(chunks).toString()||'{}');}catch{throw Object.assign(new Error('请求格式无效'),{status:400});}}
function normalizeProxy(req){
 const address=req.socket.remoteAddress||'',local=/^(::1|127\.|::ffff:127\.|10\.|::ffff:10\.|192\.168\.|::ffff:192\.168\.|172\.(1[6-9]|2\d|3[01])\.|::ffff:172\.(1[6-9]|2\d|3[01])\.)/.test(address);
 const trust=process.env.TRUST_PROXY==='1'&&local;
 const proto=trust&&req.headers['x-forwarded-proto']==='https'?'https':'http';
 const forwarded=trust?String(req.headers['x-forwarded-host']||'').split(',')[0].trim():'';
 if(forwarded&&/^[a-zA-Z0-9.:[\]-]+$/.test(forwarded))req.headers.host=forwarded;
 req.headers['x-forwarded-proto']=proto;delete req.headers['x-forwarded-host'];
 req.clientAddress=trust?String(req.headers['x-forwarded-for']||address).split(',')[0].trim():address;
}
function checkOrigin(req){
 const origin=req.headers.origin;if(!origin)return;
 const expected=process.env.APP_ORIGIN||req.headers['x-forwarded-proto']+'://'+req.headers.host;
 if(origin!==expected)throw Object.assign(new Error('不允许跨站修改'),{status:403});
}
const server=http.createServer(async(req,res)=>{
 try{
  normalizeProxy(req);res.setHeader('X-Content-Type-Options','nosniff');res.setHeader('X-Frame-Options','DENY');res.setHeader('Referrer-Policy','same-origin');res.setHeader('Cache-Control','no-store');
  let pathname;
  try{pathname=decodeURIComponent(new URL(req.url,'http://localhost').pathname);}catch{return json(res,400,{error:'请求路径无效'});}
  if(/[\\\0]/.test(pathname))return json(res,400,{error:'请求路径无效'});
  pathname=path.posix.normalize(pathname);
  if(pathname==='/healthz'){getDatabase().prepare('SELECT 1').get();return json(res,200,{status:'ok'});}
  const skillServerUrl=()=>new URL('/mcp',process.env.APP_ORIGIN||req.headers['x-forwarded-proto']+'://'+req.headers.host).href;
  if(pathname==='/skills/gaojian.zip'&&req.method==='GET')return sendSkillArchive(res,skillServerUrl());
  if(await handleMcpOAuth(req,res,{checkOrigin}))return;
  if(pathname==='/mcp'||!['GET','HEAD','OPTIONS'].includes(req.method))checkOrigin(req);
  if(pathname==='/api/auth/login'&&req.method==='POST'){
   const input=await body(req);const client=digest(req.clientAddress||'unknown');
   if(loginLimit(client))return json(res,429,{error:'尝试次数较多，请 15 分钟后再试'});
   const account=accountByName(String(input.username||''));
   const valid=await verifyPassword(input.password,account?.password_hash||('scrypt$'+'0'.repeat(32)+'$'+'0'.repeat(128)));
   if(!account||!valid){failedLogin(client);return json(res,401,{error:'用户名或密码不正确'});}
   clearLoginFailures(client);setSessionCookie(req,res,createSession(account.id));return json(res,200,{ok:true,username:account.username});
  }
  if(pathname==='/api/auth/register'&&req.method==='POST'){
   const input=await body(req),client='register:'+digest(req.clientAddress||'unknown');
   if(loginLimit(client))return json(res,429,{error:'注册次数较多，请 15 分钟后再试'});
   failedLogin(client);
   const account=await registerAccount(String(input.username||'').trim(),input.password);setSessionCookie(req,res,createSession(account.id));return json(res,201,{ok:true,username:account.username});
  }
  const session=sessionFromRequest(req);
  if(staticAuth.has(pathname)&&['GET','HEAD'].includes(req.method)){
   if(pathname==='/login'&&session)return redirect(res,'/');
   const asset=staticAuth.get(pathname);res.setHeader('Content-Type',asset.type);res.setHeader('Content-Security-Policy',"default-src 'none'; script-src 'self'; style-src 'self'; img-src 'self' data:; connect-src 'self'; form-action 'self'; frame-ancestors 'none'; base-uri 'none'");
   return res.end(req.method==='HEAD'?undefined:fs.readFileSync(path.join(process.cwd(),asset.file)));
  }
  const bearer=pathname==='/mcp'?bearerFromRequest(req):null;
  if(!session&&!bearer){if(pathname.startsWith('/api/')||pathname==='/mcp'){if(pathname==='/mcp')res.setHeader('WWW-Authenticate',mcpAuthChallenge(req));return json(res,401,pathname==='/mcp'?{error:'请使用 OAuth 登录授权或提供有效的 MCP API Key'}:{error:'请先登录',loginRequired:true});}return redirect(res,'/login?next='+encodeURIComponent(req.url));}
  // Resolve human-readable workspace names for API/MCP requests while leaving
  // the document URL itself readable and rename-friendly.
  if(pathname==='/mcp'||pathname.startsWith('/api/')){
   const requestUrl=new URL(req.url,'http://localhost'),requestedWorkspace=requestUrl.searchParams.get('workspace');
   if(requestedWorkspace){
    const resolvedWorkspace=resolveWorkspaceIdentifier(requestedWorkspace);
    if(!resolvedWorkspace)return json(res,404,{error:'工作区不存在'});
    requestUrl.searchParams.set('workspace',resolvedWorkspace);req.url=requestUrl.pathname+requestUrl.search;
   }
  }
  if(pathname==='/api/files')res.setHeader('X-Frame-Options','SAMEORIGIN');
  if(pathname.startsWith('/api/auth/')){
   if(!session)return json(res,401,{error:'请先登录'});
   if(pathname==='/api/auth/session'&&req.method==='GET')return json(res,200,currentAccount(session.userId));
   if(pathname==='/api/auth/logout'&&req.method==='POST'){getDatabase().prepare('DELETE FROM '+(session.userId==='1'?'sessions':'collab_sessions')+' WHERE token_hash=?').run(session.token_hash);setSessionCookie(req,res,'');return json(res,200,{ok:true});}
   if(pathname==='/api/auth/account'&&req.method==='POST'){
    const input=await body(req),account=accountById(session.userId);
    if(!await verifyPassword(input.currentPassword,account.password_hash))return json(res,403,{error:'当前密码不正确'});
    const username=String(input.username||'').trim();
    if(!validateUsername(username))return json(res,400,{error:'用户名需为 3–64 位字母、数字或 _ . @ -'});
    if(input.newPassword&&(typeof input.newPassword!=='string'||input.newPassword.length<8||input.newPassword.length>128))return json(res,400,{error:'新密码需为 8–128 个字符'});
    const passwordHash=input.newPassword?await hashPassword(input.newPassword):account.password_hash,db=getDatabase();
    db.exec('BEGIN IMMEDIATE');try{const existing=accountByName(username);if(existing&&existing.id!==session.userId)throw Object.assign(new Error('用户名已存在'),{status:409});
     if(session.userId==='1'){db.prepare('UPDATE accounts SET username=?,password_hash=?,updated_at=? WHERE id=1').run(username,passwordHash,new Date().toISOString());db.exec('DELETE FROM sessions');}
     else{db.prepare('UPDATE collab_users SET username=?,password_hash=?,updated_at=? WHERE id=?').run(username,passwordHash,new Date().toISOString(),session.userId);db.prepare('DELETE FROM collab_sessions WHERE user_id=?').run(session.userId);}db.exec('COMMIT');}catch(e){db.exec('ROLLBACK');throw e;}
    setSessionCookie(req,res,createSession(session.userId));return json(res,200,{ok:true,username});
   }
   if(pathname==='/api/auth/tokens'&&req.method==='GET')return json(res,200,{tokens:listAccessTokens(session.userId)});
   if(pathname==='/api/auth/connections'&&req.method==='GET')return json(res,200,{connections:listOAuthConnections(session.userId)});
   if(pathname==='/api/auth/connections'&&req.method==='DELETE'){const input=await body(req);if(typeof input.id!=='string')return json(res,400,{error:'请选择要断开的授权应用'});revokeOAuthConnection(input.id,session.userId);return json(res,200,{ok:true});}
   if(pathname==='/api/auth/tokens/reveal'&&req.method==='POST'){
    const input=await body(req);
    if(!input||typeof input!=='object'||Array.isArray(input)||typeof input.id!=='string')return json(res,400,{error:'请选择要复制的密钥'});
    return json(res,200,{token:accessTokenSecret(input.id,session.userId)});
   }
   if(pathname==='/api/auth/skill'&&req.method==='POST'){
    const input=await body(req);
    if(!input||typeof input!=='object'||Array.isArray(input)||input.tokenId!==undefined&&typeof input.tokenId!=='string')return json(res,400,{error:'下载参数无效'});
    const secret=input.tokenId?accessTokenSecret(input.tokenId,session.userId):'';
    return sendSkillArchive(res,skillServerUrl(),secret);
   }
   if(pathname==='/api/auth/tokens'&&req.method==='POST'){
    const input=await body(req),account=accountById(session.userId);
    if(!await verifyPassword(input.currentPassword,account.password_hash))return json(res,403,{error:'当前密码不正确'});
    const name=String(input.name||'AI 协作者').trim().slice(0,80);if(listAccessTokens(session.userId).length>=20)return json(res,400,{error:'请先撤销不再使用的密钥'});
    const rawScopes=input.workspaceIds ?? (input.workspaceId ? [input.workspaceId] : []);
    if(!Array.isArray(rawScopes)||rawScopes.some(item=>typeof item!=='string'))return json(res,400,{error:'工作区范围参数无效'});
    const workspaceIds=[...new Set(rawScopes.map(item=>resolveWorkspaceIdentifier(item)||item))];
    for(const workspaceId of workspaceIds)requireWorkspace(session.userId,workspaceId);
    return json(res,201,createAccessToken(name,null,{token:input.token,workspaceIds,userId:session.userId}));
   }
   if(pathname==='/api/auth/tokens'&&req.method==='PATCH'){
    const input=await body(req);
    if(!input||!listAccessTokens(session.userId).some(key=>key.id===input.id))return json(res,404,{error:'访问密钥不存在或已撤销'});
    const changes={...(input.name!==undefined?{name:input.name}:{})};
    if(input.workspaceIds!==undefined){
     if(!Array.isArray(input.workspaceIds)||input.workspaceIds.some(item=>typeof item!=='string'||!item))return json(res,400,{error:'工作区范围参数无效'});
     changes.workspaceIds=[...new Set(input.workspaceIds.map(item=>resolveWorkspaceIdentifier(item)||item))];
     for(const workspaceId of changes.workspaceIds)requireWorkspace(session.userId,workspaceId);
    }
    return json(res,200,{ok:true,key:updateAccessToken(input.id,changes,session.userId)});
   }
   if(pathname==='/api/auth/tokens'&&req.method==='DELETE'){const input=await body(req);revokeAccessToken(String(input.id||''),session.userId);return json(res,200,{ok:true});}
   if(pathname==='/api/auth/avatar'&&req.method==='POST'){
    const input=await body(req,1500000),encoded=input.data;
    if(typeof encoded!=='string'||encoded.length>1400000||!/^data:image\/(png|jpeg|webp);base64,[A-Za-z0-9+/]+={0,2}$/.test(encoded))return json(res,400,{error:'请上传不超过 1 MB 的 PNG、JPEG 或 WebP 图片'});
    const [prefix,value]=encoded.split(','),bytes=Buffer.from(value,'base64'),mime=prefix.slice(5,prefix.indexOf(';'));
    const valid=bytes.length<=1024*1024&&((mime==='image/png'&&bytes.subarray(0,8).equals(Buffer.from('89504e470d0a1a0a','hex')))||(mime==='image/jpeg'&&bytes[0]===255&&bytes[1]===216&&bytes[2]===255)||(mime==='image/webp'&&bytes.subarray(0,4).toString()==='RIFF'&&bytes.subarray(8,12).toString()==='WEBP'));
    if(!valid)return json(res,400,{error:'头像图片格式无效或超过 1 MB'});
    getDatabase().prepare('INSERT INTO user_profiles(user_id,avatar_mime,avatar,updated_at) VALUES(?,?,?,?) ON CONFLICT(user_id) DO UPDATE SET avatar_mime=excluded.avatar_mime,avatar=excluded.avatar,updated_at=excluded.updated_at').run(session.userId,mime,bytes,new Date().toISOString());
    return json(res,200,currentAccount(session.userId));
   }
   if(pathname==='/api/auth/avatar'&&req.method==='DELETE'){getDatabase().prepare('DELETE FROM user_profiles WHERE user_id=?').run(session.userId);return json(res,200,{ok:true});}
   return json(res,404,{error:'接口不存在'});
  }
  if(pathname==='/api/shares/accept'&&req.method==='POST'){const input=await body(req);return json(res,200,acceptInvite(session.userId,input.token));}
  if(pathname==='/api/shares/link'&&req.method==='POST'){
   const workspaceId=new URL(req.url,'http://localhost').searchParams.get('workspace')||'main';
   const input=await body(req);
   return json(res,200,{token:inviteLinkToken(session.userId,workspaceId,input?.id,input?.token)});
  }
  if(pathname==='/api/shares'){
   const url=new URL(req.url,'http://localhost'),workspaceId=url.searchParams.get('workspace')||'main';
   if(req.method==='GET')return json(res,200,listShares(session.userId,workspaceId));
   const input=await body(req);
   if(req.method==='POST')return json(res,201,createInvite(session.userId,workspaceId,input));
   if(req.method==='PATCH'){updateMember(session.userId,workspaceId,String(input.userId||''),input);return json(res,200,{ok:true});}
   if(req.method==='DELETE'){revokeInvite(session.userId,workspaceId,String(input.id||''));return json(res,200,{ok:true});}
  }
  if(pathname==='/api/participants'&&req.method==='GET'){
   const workspaceId=new URL(req.url,'http://localhost').searchParams.get('workspace')||'main';
   return json(res,200,{participants:participants(session.userId,workspaceId),access:requireWorkspace(session.userId,workspaceId)});
  }
  if(pathname==='/api/avatar'&&req.method==='GET'){
   const url=new URL(req.url,'http://localhost'),workspaceId=url.searchParams.get('workspace')||'main',id=url.searchParams.get('id')||session.userId;
   if(!participants(session.userId,workspaceId).some(item=>item.id===id))return json(res,404,{error:'头像不存在'});
   const profile=getDatabase().prepare('SELECT avatar_mime,avatar FROM user_profiles WHERE user_id=?').get(id);
   if(!profile?.avatar)return json(res,404,{error:'头像不存在'});
   res.writeHead(200,{'Content-Type':profile.avatar_mime,'Content-Disposition':'inline','Cache-Control':'private, no-cache','Content-Security-Policy':"default-src 'none'; sandbox"});return res.end(profile.avatar);
  }
  if(pathname.startsWith('/api/')&&!pathname.startsWith('/api/workspaces')&&pathname!=='/api/agent/oauth/callback'){
   const workspaceId=new URL(req.url,'http://localhost').searchParams.get('workspace')||'main';
   const access=requireWorkspace(session.userId,workspaceId,pathname.startsWith('/api/agent/')?'agent':'read');
   if((pathname==='/api/import'||pathname==='/api/files')&&!['GET','HEAD'].includes(req.method)){
    if(!access.canManageFiles||(pathname==='/api/import'&&!access.canEdit))return json(res,403,{error:'当前工作区权限不允许此操作'});
   }
  }
  if(pathname.startsWith('/paper-assets/')){
   const assetId=pathname.split('/')[2]||'',db=getDatabase();
   const rows=db.prepare("SELECT workspace_id FROM manuscripts WHERE json_extract(payload,'$.assetId')=?").all(assetId);
   if(!rows.some(row=>workspaceAccess(session.userId,row.workspace_id)))return json(res,403,{error:'没有访问此资源的权限'});
  }
  if(pathname.startsWith('/paper/')||pathname.startsWith('/figures/')){
   requireWorkspace(session.userId,'main');
   return await sendLegacyAsset(req,res,pathname);
  }
  if(pathname==='/api/agent/events'&&req.method==='GET')return openAgentStream(req,res);
  const postLimit=pathname==='/mcp'?60*1024*1024:2*1024*1024;
  if(req.method==='POST'&&!['/api/import','/api/files','/api/agent/attachments'].includes(pathname)&&Number(req.headers['content-length']||0)>postLimit)return json(res,413,{error:'请求内容过大'});
  await handle(req,res);
 }catch(e){console.error('Request failed:',e.name);if(!res.headersSent)json(res,e.status||500,{error:e.status?e.message:'服务器暂时无法处理请求'});else res.end();}
});
server.requestTimeout=60000;server.headersTimeout=15000;
function cleanManuscriptBackups(){
  try {pruneExpiredManuscriptBackups();}
  catch(error){console.error('Manuscript backup cleanup failed:',error.message);}
}
cleanManuscriptBackups();
server.listen(port,process.env.LISTEN_HOST||'0.0.0.0',()=>console.log('Gaojian listening on port '+port));
const stopMemoryWorker=startMemoryWorker();
const timer=setInterval(()=>{
  cleanManuscriptBackups();
  return backupDatabase().catch(e=>console.error('Backup failed:',e.message));
},6*3600*1000);timer.unref();
for(const signal of ['SIGTERM','SIGINT'])process.on(signal,()=>{clearInterval(timer);stopMemoryWorker();oauthCallbackServer.close();server.close(()=>{getDatabase().close();process.exit(0);});setTimeout(()=>process.exit(1),10000).unref();});
