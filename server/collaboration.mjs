import {randomBytes,randomUUID} from 'node:crypto';
import {getDatabase} from './database.mjs';
import {digest} from './auth.mjs';

const fail=(status,message)=>{throw Object.assign(new Error(message),{status});};
const stamp=()=>new Date().toISOString();
const asFlags=row=>({canComment:!!row.can_comment,canEdit:!!row.can_edit,canManageFiles:!!row.can_manage_files});
function flags(input={}) {
 for(const key of ['canComment','canEdit','canManageFiles'])if(input[key]!==undefined&&typeof input[key]!=='boolean')fail(400,'权限参数无效');
 return {canComment:input.canComment??true,canEdit:input.canEdit??false,canManageFiles:input.canManageFiles??false};
}
export function workspaceAccess(userId,workspaceId) {
 const db=getDatabase(),workspace=db.prepare('SELECT id FROM workspaces WHERE id=?').get(workspaceId);
 if(!workspace)return null;
 const ownerId=db.prepare('SELECT user_id FROM workspace_owners WHERE workspace_id=?').get(workspaceId)?.user_id||'1';
 if(userId===ownerId)return {owner:true,ownerId,canRead:true,canComment:true,canEdit:true,canManageFiles:true};
 const member=db.prepare('SELECT * FROM workspace_members WHERE workspace_id=? AND user_id=? AND revoked_at IS NULL').get(workspaceId,userId);
 return member?{owner:false,ownerId,canRead:true,...asFlags(member)}:null;
}
export function requireWorkspace(userId,workspaceId,permission='read') {
 const access=workspaceAccess(userId,workspaceId);
 if(!access)fail(403,'没有访问此工作区的权限');
 const allowed={read:access.canRead,comment:access.canComment,edit:access.canEdit,files:access.canManageFiles,owner:access.owner};
 if(!Object.hasOwn(allowed,permission)||!allowed[permission])fail(403,'当前工作区权限不允许此操作');
 return access;
}
export function actionPermission(kind) {
 if(['comment','annotation','annotation_reply','resolve','annotation_delete','annotation_restore','annotation_model'].includes(kind))return 'comment';
 if(['edit','edit_batch','patch','revert','source_draft','source_discard','source_apply','source_patch','source_merge','source_merge_resolve','align','checkpoint'].includes(kind))return 'edit';
 if(kind==='file'||kind==='restore')return 'files';
 return null;
}
export function requireAction(userId,workspaceId,action){
 const permission=actionPermission(action?.kind);if(!permission)fail(400,'不支持此操作');
 const access=requireWorkspace(userId,workspaceId,permission);
 // Replacing or restoring an entire project can also change the main text.
 if(action.kind==='restore'&&!access.canEdit)fail(403,'恢复版本同时需要正文编辑权限');
 return access;
}
export function participants(userId,workspaceId) {
 const access=requireWorkspace(userId,workspaceId),db=getDatabase();
 const ids=[access.ownerId,...db.prepare('SELECT user_id FROM workspace_members WHERE workspace_id=?').all(workspaceId).map(row=>row.user_id)];
 const owner=db.prepare("SELECT '1' AS id,username FROM accounts WHERE id=1").get();
 const user=db.prepare('SELECT id,username FROM collab_users WHERE id=?');
 const profile=db.prepare('SELECT avatar_mime,updated_at FROM user_profiles WHERE user_id=?');
 return [...new Set(ids)].map(id=>{
  const account=id==='1'?owner:user.get(id);if(!account)return null;const image=profile.get(id);
  return {id,username:account.username,avatarVersion:image?.avatar_mime?image.updated_at:null};
 }).filter(Boolean);
}
export function createInvite(userId,workspaceId,input) {
 requireWorkspace(userId,workspaceId,'owner');const db=getDatabase(),permission=flags(input),id=randomUUID(),token='gi_'+randomBytes(32).toString('base64url');
 db.prepare('INSERT INTO workspace_invites(id,token_hash,workspace_id,created_by,can_comment,can_edit,can_manage_files,created_at) VALUES(?,?,?,?,?,?,?,?)').run(id,digest(token),workspaceId,userId,+permission.canComment,+permission.canEdit,+permission.canManageFiles,stamp());
 return {id,token,...permission};
}
export function acceptInvite(userId,token) {
 if(typeof token!=='string'||!/^gi_[A-Za-z0-9_-]{43}$/.test(token))fail(400,'分享链接无效');
 const db=getDatabase();db.exec('BEGIN IMMEDIATE');
 try {
  const row=db.prepare('SELECT * FROM workspace_invites WHERE token_hash=? AND revoked_at IS NULL').get(digest(token));
  if(!row)fail(404,'分享链接无效或已撤销');
  if((db.prepare('SELECT user_id FROM workspace_owners WHERE workspace_id=?').get(row.workspace_id)?.user_id||'1')===userId)fail(400,'不能使用自己的分享链接');
  if(row.bound_user_id&&row.bound_user_id!==userId)fail(409,'该分享链接已绑定其他用户');
  if(!row.bound_user_id){
   db.prepare('UPDATE workspace_invites SET bound_user_id=? WHERE id=? AND bound_user_id IS NULL').run(userId,row.id);
   db.prepare('INSERT INTO workspace_members(workspace_id,user_id,can_comment,can_edit,can_manage_files,created_at) VALUES(?,?,?,?,?,?) ON CONFLICT(workspace_id,user_id) DO UPDATE SET can_comment=excluded.can_comment,can_edit=excluded.can_edit,can_manage_files=excluded.can_manage_files,revoked_at=NULL').run(row.workspace_id,userId,row.can_comment,row.can_edit,row.can_manage_files,stamp());
  }else if(!workspaceAccess(userId,row.workspace_id))fail(403,'该工作区的访问权限已撤销');
  db.exec('COMMIT');return {workspaceId:row.workspace_id};
 }catch(error){db.exec('ROLLBACK');throw error;}
}
export function listShares(userId,workspaceId){
 requireWorkspace(userId,workspaceId,'owner');const db=getDatabase();
 const invites=db.prepare('SELECT id,bound_user_id AS boundUserId,can_comment,can_edit,can_manage_files,created_at AS createdAt,revoked_at AS revokedAt FROM workspace_invites WHERE workspace_id=? ORDER BY created_at DESC').all(workspaceId).map(row=>({...row,...asFlags(row)}));
 const members=db.prepare('SELECT user_id AS id,can_comment,can_edit,can_manage_files,revoked_at AS revokedAt,created_at AS createdAt FROM workspace_members WHERE workspace_id=? ORDER BY created_at').all(workspaceId).map(row=>({...row,...asFlags(row)}));
 return {invites,members,participants:participants(userId,workspaceId)};
}
export function updateMember(userId,workspaceId,memberId,input){
 requireWorkspace(userId,workspaceId,'owner');const db=getDatabase(),permission=flags(input);
 const result=db.prepare('UPDATE workspace_members SET can_comment=?,can_edit=?,can_manage_files=?,revoked_at=? WHERE workspace_id=? AND user_id=?').run(+permission.canComment,+permission.canEdit,+permission.canManageFiles,input.revoked?stamp():null,workspaceId,memberId);
 if(!result.changes)fail(404,'协作者不存在');
}
export function revokeInvite(userId,workspaceId,id){
 requireWorkspace(userId,workspaceId,'owner');getDatabase().prepare('UPDATE workspace_invites SET revoked_at=? WHERE workspace_id=? AND id=?').run(stamp(),workspaceId,id);
}
