import {randomBytes,randomUUID} from 'node:crypto';
import {getDatabase} from './database.mjs';
import {digest} from './auth.mjs';
import {seal,unseal} from './agent-store.mjs';

/** @returns {never} */
function fail(status,message){throw Object.assign(new Error(message),{status});}
const stamp=()=>new Date().toISOString();
const isInviteToken=token=>typeof token==='string'&&/^gi_[A-Za-z0-9_-]{43}$/.test(token);
const permissionColumns = {
 canComment: 'can_comment',
 canEdit: 'can_edit',
 canManageFiles: 'can_manage_files',
 canViewEarlierAnnotations: 'can_view_earlier_annotations',
 canUseAgent: 'can_use_agent',
 canViewAiContributions: 'can_view_ai_contributions',
};
const permissionFields = Object.entries(permissionColumns);
const columns = Object.values(permissionColumns).join(',');
function asFlags(row) {
 return {
  canComment: Boolean(row.can_comment),
  canEdit: Boolean(row.can_edit),
  canManageFiles: Boolean(row.can_manage_files),
  canViewEarlierAnnotations: Boolean(row.can_view_earlier_annotations),
  canUseAgent: Boolean(row.can_use_agent),
  canViewAiContributions: Boolean(row.can_view_ai_contributions),
 };
}
function flags(input, partial = false) {
 if (!input || typeof input !== 'object' || Array.isArray(input)) fail(400,'权限参数无效');
 return permissionFields.map(([key]) => {
  const value = input[key];
  if (value !== undefined && typeof value !== 'boolean') fail(400,'权限参数无效');
  if (value !== undefined) return Number(value);
  return partial ? null : Number(key === 'canComment');
 });
}
export function workspaceAccess(userId,workspaceId) {
 const db=getDatabase(),workspace=db.prepare('SELECT id FROM workspaces WHERE id=?').get(workspaceId);
 if(!workspace)return null;
 const ownerId=db.prepare('SELECT user_id FROM workspace_owners WHERE workspace_id=?').get(workspaceId)?.user_id||'1';
 if(userId===ownerId)return {owner:true,ownerId,canRead:true,canComment:true,canEdit:true,canManageFiles:true,
  canViewEarlierAnnotations:true,canUseAgent:true,canViewAiContributions:true,canViewMemory:true,joinedAt:null};
 const member=db.prepare('SELECT * FROM workspace_members WHERE workspace_id=? AND user_id=? AND revoked_at IS NULL').get(workspaceId,userId);
 if(!member)return null;
 const permission = asFlags(member);
 // Shared memory may summarize or quote annotations from any version.
 const canViewMemory = permission.canUseAgent && permission.canViewEarlierAnnotations && permission.canViewAiContributions;
 return {owner:false,ownerId,canRead:true,...permission,canViewMemory,joinedAt:member.created_at};
}
export function requireWorkspace(userId,workspaceId,permission='read') {
 const access=workspaceAccess(userId,workspaceId);
 if(!access)fail(403,'没有访问此工作区的权限');
 const allowed={read:access.canRead,comment:access.canComment,edit:access.canEdit,files:access.canManageFiles,owner:access.owner,
  agent:access.canUseAgent,memory:access.canViewMemory};
 if(!Object.hasOwn(allowed,permission)||!allowed[permission])fail(403,'当前工作区权限不允许此操作');
 return access;
}
export function agentAnnotationView(access) {
 return Number(access.canViewEarlierAnnotations) * 2 + Number(access.canViewAiContributions);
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
 requireWorkspace(userId,workspaceId,'owner');const db=getDatabase(),values=flags(input),id=randomUUID(),token='gi_'+randomBytes(32).toString('base64url');
 const createdAt=stamp();
 db.prepare(`INSERT INTO workspace_invites(id,token_hash,workspace_id,created_by,${columns},created_at,token_payload) VALUES(?,?,?,?,?,?,?,?,?,?,?,?)`)
  .run(id,digest(token),workspaceId,userId,...values,createdAt,seal(token));
 return {id,token,createdAt,...asFlags(Object.fromEntries(permissionFields.map(([,column],index)=>[column,values[index]])))};
}
export function inviteLinkToken(userId,workspaceId,id,originalToken) {
 requireWorkspace(userId,workspaceId,'owner');
 if(typeof id!=='string'||!id)fail(400,'请选择分享链接');
 const db=getDatabase();
 const row=db.prepare('SELECT token_hash,token_payload FROM workspace_invites WHERE workspace_id=? AND id=? AND revoked_at IS NULL').get(workspaceId,id);
 if(!row)fail(404,'分享链接无效或已撤销');
 if(originalToken!==undefined){
  if(!isInviteToken(originalToken)||digest(originalToken)!==row.token_hash)fail(400,'原分享链接与这条邀请不匹配');
  const result=db.prepare('UPDATE workspace_invites SET token_payload=? WHERE workspace_id=? AND id=? AND revoked_at IS NULL')
   .run(seal(originalToken),workspaceId,id);
  if(!result.changes)fail(404,'分享链接无效或已撤销');
  return originalToken;
 }
 if(!row.token_payload)return null;
 try {
  const token=unseal(row.token_payload);
  return isInviteToken(token)&&digest(token)===row.token_hash?token:null;
 }catch{
  // The original link can still be validated by hash if its encrypted copy is unavailable.
  return null;
 }
}
export function acceptInvite(userId,token) {
 if(!isInviteToken(token))fail(400,'分享链接无效');
 const db=getDatabase();db.exec('BEGIN IMMEDIATE');
 try {
  const row=db.prepare('SELECT * FROM workspace_invites WHERE token_hash=? AND revoked_at IS NULL').get(digest(token));
  if(!row)fail(404,'分享链接无效或已撤销');
  if((db.prepare('SELECT user_id FROM workspace_owners WHERE workspace_id=?').get(row.workspace_id)?.user_id||'1')===userId)fail(400,'不能使用自己的分享链接');
  if(row.bound_user_id&&row.bound_user_id!==userId)fail(409,'该分享链接已绑定其他用户');
  if(!row.bound_user_id){
   db.prepare('UPDATE workspace_invites SET bound_user_id=? WHERE id=? AND bound_user_id IS NULL').run(userId,row.id);
   const updates = permissionFields.map(([,column])=>`${column}=excluded.${column}`).join(',');
   db.prepare(`INSERT INTO workspace_members(workspace_id,user_id,${columns},created_at) VALUES(?,?,?,?,?,?,?,?,?)
      ON CONFLICT(workspace_id,user_id) DO UPDATE SET ${updates},revoked_at=NULL`)
     .run(row.workspace_id,userId,...permissionFields.map(([,column])=>row[column]),stamp());
  }else if(!workspaceAccess(userId,row.workspace_id))fail(403,'该工作区的访问权限已撤销');
  db.exec('COMMIT');return {workspaceId:row.workspace_id};
 }catch(error){db.exec('ROLLBACK');throw error;}
}
export function listShares(userId,workspaceId){
 requireWorkspace(userId,workspaceId,'owner');const db=getDatabase();
 const invites=db.prepare(`SELECT id,bound_user_id AS boundUserId,${columns},created_at AS createdAt,revoked_at AS revokedAt FROM workspace_invites WHERE workspace_id=? ORDER BY created_at DESC`).all(workspaceId).map(row=>({...row,...asFlags(row)}));
 const members=db.prepare(`SELECT user_id AS id,${columns},revoked_at AS revokedAt,created_at AS createdAt FROM workspace_members WHERE workspace_id=? ORDER BY created_at`).all(workspaceId).map(row=>({...row,...asFlags(row)}));
 return {invites,members,participants:participants(userId,workspaceId)};
}
export function updateMember(userId,workspaceId,memberId,input){
 requireWorkspace(userId,workspaceId,'owner');const db=getDatabase(),values=flags(input,true);
 if(input.revoked!==undefined&&typeof input.revoked!=='boolean')fail(400,'权限参数无效');
 const updates = permissionFields.map(([,column])=>`${column}=COALESCE(?,${column})`).join(',');
 const result=db.prepare(`UPDATE workspace_members SET ${updates},
  revoked_at=CASE ? WHEN 1 THEN COALESCE(revoked_at,?) WHEN 0 THEN NULL ELSE revoked_at END
  WHERE workspace_id=? AND user_id=?`).run(...values,input.revoked===undefined?null:Number(input.revoked),stamp(),workspaceId,memberId);
 if(!result.changes)fail(404,'协作者不存在');
}
export function revokeInvite(userId,workspaceId,id){
 requireWorkspace(userId,workspaceId,'owner');getDatabase().prepare('UPDATE workspace_invites SET revoked_at=? WHERE workspace_id=? AND id=?').run(stamp(),workspaceId,id);
}
