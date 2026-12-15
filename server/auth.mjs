import {randomBytes,createHash,scrypt as cryptoScrypt,timingSafeEqual,randomUUID} from 'node:crypto';
import {promisify} from 'node:util';
import {getDatabase} from './database.mjs';
import {seal,unseal} from './agent-store.mjs';
import {oauthAccessRecord,mcpResource} from './mcp-oauth-store.mjs';
const scrypt=promisify(cryptoScrypt),SESSION_MS=7*24*3600*1000;
const internalMcpTokens = globalThis.__gaojianInternalMcpTokens ||= new Map();
const header = (req,name) => typeof req.headers?.get === 'function' ? req.headers.get(name) || '' : req.headers?.[name] || '';
export const digest=s=>createHash('sha256').update(s).digest('hex');
export async function hashPassword(password){
 const salt=randomBytes(16).toString('hex');const hash=await scrypt(password,salt,64,{N:32768,r:8,p:1,maxmem:64*1024*1024});
 return 'scrypt$'+salt+'$'+hash.toString('hex');
}
export async function verifyPassword(password,stored){
 if(typeof password!=='string'||password.length>1024)return false;
 const [algorithm,salt,value]=stored.split('$');if(algorithm!=='scrypt')return false;
 const hash=await scrypt(password,salt,64,{N:32768,r:8,p:1,maxmem:64*1024*1024});const expected=Buffer.from(value,'hex');
 return hash.length===expected.length&&timingSafeEqual(hash,expected);
}
export async function initializeAccount(){
 const db=getDatabase();if(db.prepare('SELECT id FROM accounts WHERE id=1').get())return;
 const username=process.env.INITIAL_USERNAME||'admin',password=process.env.INITIAL_PASSWORD||'admin123';
 const stamp=new Date().toISOString(),hash=await hashPassword(password);
 db.prepare('INSERT OR IGNORE INTO accounts(id,username,password_hash,created_at,updated_at) VALUES(1,?,?,?,?)').run(username,hash,stamp,stamp);
}
export function accountById(id='1'){
 const db=getDatabase();
 return id==='1' ? db.prepare("SELECT '1' AS id,username,password_hash,created_at,updated_at FROM accounts WHERE id=1").get() : db.prepare('SELECT id,username,password_hash,created_at,updated_at FROM collab_users WHERE id=?').get(id);
}
export function accountByName(username){
 const db=getDatabase();
 return db.prepare("SELECT '1' AS id,username,password_hash,created_at,updated_at FROM accounts WHERE username=?").get(username) || db.prepare('SELECT id,username,password_hash,created_at,updated_at FROM collab_users WHERE username=?').get(username);
}
export function currentAccount(id='1'){
 const account=accountById(id); if(!account)return null;
 const profile=getDatabase().prepare('SELECT updated_at AS avatarVersion,avatar_mime FROM user_profiles WHERE user_id=?').get(id);
 return {id:account.id,username:account.username,created_at:account.created_at,updated_at:account.updated_at,avatarVersion:profile?.avatar_mime?profile.avatarVersion:null,isSystemOwner:id==='1'};
}
export function validateUsername(username){return typeof username==='string' && /^[a-zA-Z0-9_.@-]{3,64}$/.test(username);}
export async function registerAccount(username,password){
 if(!validateUsername(username))throw Object.assign(new Error('用户名需为 3–64 位字母、数字或 _ . @ -'),{status:400});
 if(typeof password!=='string'||password.length<8||password.length>128)throw Object.assign(new Error('密码需为 8–128 个字符'),{status:400});
 const hash=await hashPassword(password),db=getDatabase(),id='u_'+randomUUID(),stamp=new Date().toISOString();
 db.exec('BEGIN IMMEDIATE');
 try{if(accountByName(username))throw Object.assign(new Error('用户名已存在'),{status:409});
  db.prepare('INSERT INTO collab_users(id,username,password_hash,created_at,updated_at) VALUES(?,?,?,?,?)').run(id,username,hash,stamp,stamp);
  db.exec('COMMIT');return {id,username};
 }catch(error){db.exec('ROLLBACK');throw error;}
}
export function createSession(userId='1'){
 const token=randomBytes(32).toString('base64url'),now=Date.now(),db=getDatabase();
 if(userId==='1'){
  db.prepare('DELETE FROM sessions WHERE expires_at<?').run(now);
  db.prepare('INSERT INTO sessions VALUES(?,?,?)').run(digest(token),now+SESSION_MS,now);
 }else{
  if(!accountById(userId))throw Object.assign(new Error('用户不存在'),{status:404});
  db.prepare('DELETE FROM collab_sessions WHERE expires_at<?').run(now);
  db.prepare('INSERT INTO collab_sessions(token_hash,user_id,expires_at,created_at) VALUES(?,?,?,?)').run(digest(token),userId,now+SESSION_MS,now);
 }
 return token;
}
export function sessionFromRequest(req){
 const item=header(req,'cookie').split(';').map(s=>s.trim()).find(s=>s.startsWith('pm_session='));
 if(!item)return null;const token=item.slice(11);if(token.length>100)return null;
 const db=getDatabase(),hash=digest(token);
 const row=db.prepare("SELECT token_hash,'1' AS userId FROM sessions WHERE token_hash=? AND expires_at>?").get(hash,Date.now()) || db.prepare('SELECT token_hash,user_id AS userId FROM collab_sessions WHERE token_hash=? AND expires_at>?').get(hash,Date.now());
 if(!row)return null;const account=accountById(row.userId);return account?{...row,username:account.username}:null;
}
export function bearerFromRequest(req){
 const authorization=header(req,'authorization');if(!/^Bearer /i.test(authorization))return null;
 const raw=authorization.slice(7);if(raw.length>200)return null;
 const hash=digest(raw),internal=internalMcpTokens.get(hash);
 if(internal){if(internal.expiresAt>Date.now())return internal;internalMcpTokens.delete(hash);return null;}
 if(raw.startsWith('goa_')){const row=oauthAccessRecord(raw,mcpResource(req));if(row){const account=accountById(row.userId);return account?{...row,username:account.username}:null;}}
 const db=getDatabase(),row=db.prepare("SELECT id,name,workspace_id AS workspaceId,last_used_at AS lastUsedAt,'1' AS userId,'access' AS tokenKind FROM access_tokens WHERE token_hash=? AND revoked_at IS NULL AND (expires_at IS NULL OR expires_at>?)").get(hash,Date.now()) || db.prepare('SELECT id,name,workspace_id AS workspaceId,last_used_at AS lastUsedAt,user_id AS userId,\'collab\' AS tokenKind FROM collab_tokens WHERE token_hash=? AND revoked_at IS NULL AND (expires_at IS NULL OR expires_at>?)').get(hash,Date.now());
 if(row&&(!row.lastUsedAt||Date.now()-Date.parse(row.lastUsedAt)>60000))db.prepare('UPDATE '+(row.userId==='1'?'access_tokens':'collab_tokens')+' SET last_used_at=? WHERE id=?').run(new Date().toISOString(),row.id);
 const account=row&&accountById(row.userId);
 if(!account)return null;
 const scopes=db.prepare('SELECT workspace_id AS workspaceId FROM mcp_token_workspaces WHERE token_kind=? AND token_id=?').all(row.tokenKind,row.id).map(item=>item.workspaceId);
 const workspaceIds=scopes.length?scopes:(row.workspaceId?[row.workspaceId]:[]);
 return {...row,username:account.username,workspaceIds};
}
export function setSessionCookie(req,res,token){
 const secure=req.headers['x-forwarded-proto']==='https';res.setHeader('Set-Cookie','pm_session='+token+'; Path=/; HttpOnly; SameSite=Lax; Max-Age='+(token?604800:0)+(secure?'; Secure':''));
}
export function createAccessToken(name,expiresAt=null,options={}){
 const db=getDatabase(),token=options.token||'pm_'+randomBytes(32).toString('base64url'),id=randomUUID();
 if(typeof name!=='string'||!name.trim()||name.length>80)throw Object.assign(new Error('请输入 1–80 个字符的密钥名称'),{status:400});
 if(typeof token!=='string'||token.length<24||token.length>200||!/^[A-Za-z0-9._~+\/-]+={0,2}$/.test(token))throw Object.assign(new Error('API Key 需为 24–200 位字母、数字或密钥符号，不能包含空格'),{status:400});
 const requested=options.workspaceIds ?? (options.workspaceId ? [options.workspaceId] : []);
 if(!Array.isArray(requested)||requested.some(item=>typeof item!=='string'||!item))throw Object.assign(new Error('工作区范围参数无效'),{status:400});
 const workspaceIds=[...new Set(requested)];
 if(workspaceIds.some(item=>!db.prepare('SELECT id FROM workspaces WHERE id=?').get(item)))throw Object.assign(new Error('工作区不存在'),{status:404});
 const workspaceId=workspaceIds.length===1?workspaceIds[0]:null;
 const userId=options.userId||'1',hash=digest(token);
 if(db.prepare('SELECT id FROM access_tokens WHERE token_hash=?').get(hash)||db.prepare('SELECT id FROM collab_tokens WHERE token_hash=?').get(hash))throw Object.assign(new Error('该 API Key 已使用过，请填写新的密钥'),{status:409});
 const kind=userId==='1'?'access':'collab';
 const encrypted=seal(token);
 db.exec('BEGIN IMMEDIATE');
 try{
  if(userId==='1')db.prepare('INSERT INTO access_tokens(id,name,token_hash,created_at,expires_at,workspace_id) VALUES(?,?,?,?,?,?)').run(id,name.trim(),hash,new Date().toISOString(),expiresAt,workspaceId);
  else db.prepare('INSERT INTO collab_tokens(id,user_id,name,token_hash,created_at,expires_at,workspace_id) VALUES(?,?,?,?,?,?,?)').run(id,userId,name.trim(),hash,new Date().toISOString(),expiresAt,workspaceId);
  for(const workspace of workspaceIds)db.prepare('INSERT INTO mcp_token_workspaces(token_kind,token_id,workspace_id) VALUES(?,?,?)').run(kind,id,workspace);
  db.prepare('INSERT INTO mcp_token_secrets(token_kind,token_id,payload) VALUES(?,?,?)').run(kind,id,encrypted);
  db.exec('COMMIT');
 }catch(error){db.exec('ROLLBACK');throw error;}
 return {id,token,workspaceIds};
}
export function listAccessTokens(userId='1'){
 const db=getDatabase(),kind=userId==='1'?'access':'collab';
 const rows=userId==='1'?db.prepare('SELECT id,name,created_at AS createdAt,expires_at AS expiresAt,workspace_id AS workspaceId,last_used_at AS lastUsedAt FROM access_tokens WHERE revoked_at IS NULL AND (expires_at IS NULL OR expires_at>?) ORDER BY created_at DESC').all(Date.now()):db.prepare('SELECT id,name,created_at AS createdAt,expires_at AS expiresAt,workspace_id AS workspaceId,last_used_at AS lastUsedAt FROM collab_tokens WHERE user_id=? AND revoked_at IS NULL AND (expires_at IS NULL OR expires_at>?) ORDER BY created_at DESC').all(userId,Date.now());
 return rows.map(row=>{
  const scoped=db.prepare('SELECT workspace_id AS workspaceId FROM mcp_token_workspaces WHERE token_kind=? AND token_id=?').all(kind,row.id).map(item=>item.workspaceId);
  const workspaceIds=[...new Set([...scoped,...(row.workspaceId?[row.workspaceId]:[])])];
  return {...row,workspaceIds};
 });
}
export function updateAccessToken(id,input={},userId='1'){
 const db=getDatabase(),kind=userId==='1'?'access':'collab',table=userId==='1'?'access_tokens':'collab_tokens';
 if(typeof id!=='string'||!id||!input||typeof input!=='object'||Array.isArray(input))throw Object.assign(new Error('密钥参数无效'),{status:400});
 if(input.name===undefined&&input.workspaceIds===undefined)throw Object.assign(new Error('请选择需要修改的密钥设置'),{status:400});
 if(input.name!==undefined&&(typeof input.name!=='string'||!input.name.trim()||input.name.length>80))throw Object.assign(new Error('请输入 1–80 个字符的密钥名称'),{status:400});
 if(input.workspaceIds!==undefined&&(!Array.isArray(input.workspaceIds)||input.workspaceIds.some(item=>typeof item!=='string'||!item)))throw Object.assign(new Error('工作区范围参数无效'),{status:400});
 const workspaceIds=input.workspaceIds===undefined?undefined:[...new Set(input.workspaceIds)];
 if(workspaceIds?.some(item=>!db.prepare('SELECT id FROM workspaces WHERE id=?').get(item)))throw Object.assign(new Error('工作区不存在'),{status:404});
 db.exec('BEGIN IMMEDIATE');
 try{
  const row=db.prepare('SELECT name,workspace_id FROM '+table+' WHERE id=? AND revoked_at IS NULL AND (expires_at IS NULL OR expires_at>?)'+(userId==='1'?'':' AND user_id=?')).get(id,Date.now(),...(userId==='1'?[]:[userId]));
  if(!row)throw Object.assign(new Error('访问密钥不存在或已撤销'),{status:404});
  db.prepare('UPDATE '+table+' SET name=?,workspace_id=? WHERE id=?').run(input.name===undefined?row.name:input.name.trim(),workspaceIds===undefined?row.workspace_id:workspaceIds.length===1?workspaceIds[0]:null,id);
  if(workspaceIds!==undefined){
   db.prepare('DELETE FROM mcp_token_workspaces WHERE token_kind=? AND token_id=?').run(kind,id);
   for(const workspace of workspaceIds)db.prepare('INSERT INTO mcp_token_workspaces(token_kind,token_id,workspace_id) VALUES(?,?,?)').run(kind,id,workspace);
  }
  db.exec('COMMIT');
 }catch(error){db.exec('ROLLBACK');throw error;}
 return listAccessTokens(userId).find(row=>row.id===id);
}
export function revokeAccessToken(id,userId='1'){
 const db=getDatabase();if(userId==='1')db.prepare('UPDATE access_tokens SET revoked_at=? WHERE id=?').run(new Date().toISOString(),id);else db.prepare('UPDATE collab_tokens SET revoked_at=? WHERE id=? AND user_id=?').run(new Date().toISOString(),id,userId);
 if(userId==='1'||db.prepare('SELECT 1 FROM collab_tokens WHERE id=? AND user_id=?').get(id,userId))db.prepare('DELETE FROM mcp_token_secrets WHERE token_kind=? AND token_id=?').run(userId==='1'?'access':'collab',id);
}
// Read only the current session user's own active key, on explicit request.
export function accessTokenSecret(id,userId){
 const db=getDatabase(),kind=userId==='1'?'access':'collab',table=userId==='1'?'access_tokens':'collab_tokens';
 const row=typeof id==='string'&&db.prepare('SELECT token_hash FROM '+table+' WHERE id=? AND revoked_at IS NULL AND (expires_at IS NULL OR expires_at>?)'+(userId==='1'?'':' AND user_id=?')).get(id,Date.now(),...(userId==='1'?[]:[userId]));
 if(!row)throw Object.assign(new Error('访问密钥不存在或已撤销'),{status:404});
 const saved=db.prepare('SELECT payload FROM mcp_token_secrets WHERE token_kind=? AND token_id=?').get(kind,id);
 try{if(saved){const token=unseal(saved.payload);if(typeof token==='string'&&digest(token)===row.token_hash)return token;}}catch{ /* Return the same unavailable-key response for missing or damaged storage. */ }
 throw Object.assign(new Error('此密钥无法读取，请删除后重新创建。'),{status:409});
}
export function issueInternalMcpToken(workspaceId,manuscriptId,userId='1',provider='',annotationView=3){
 const token='gji_'+randomBytes(32).toString('base64url'),hash=digest(token);
 for(const [key,value] of internalMcpTokens)if(value.expiresAt<=Date.now())internalMcpTokens.delete(key);
 internalMcpTokens.set(hash,{id:randomUUID(),name:'站内 Agent',userId,username:accountById(userId)?.username||'',provider,internal:true,workspaceId,manuscriptId,annotationView,expiresAt:Date.now()+11*60*1000});
 return {token,revoke:()=>internalMcpTokens.delete(hash)};
}
export function loginLimit(client){
 const now=Date.now(),db=getDatabase();db.prepare('DELETE FROM auth_attempts WHERE reset_at<?').run(now);
 const row=db.prepare('SELECT failures,reset_at FROM auth_attempts WHERE client=?').get(client);return row&&row.failures>=10;
}
export function failedLogin(client){
 getDatabase().prepare('INSERT INTO auth_attempts(client,failures,reset_at) VALUES(?,1,?) ON CONFLICT(client) DO UPDATE SET failures=failures+1').run(client,Date.now()+15*60*1000);
}
export function clearLoginFailures(client){getDatabase().prepare('DELETE FROM auth_attempts WHERE client=?').run(client);}
