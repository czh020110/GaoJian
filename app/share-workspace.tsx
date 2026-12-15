"use client";
import { useEffect, useState } from "react";
import { createPortal } from "react-dom";
import { Check, Copy, Link2, Share2 } from "lucide-react";
import Modal from "./modal";
import { workspacePath, type SharePermissions } from "../lib/workspaces";
import { UserAvatar, type Participant } from "./identity";

type ShareMember = SharePermissions & { id: string; revokedAt?: string | null };
type Invite = { id: string; boundUserId?: string | null; revokedAt?: string | null; createdAt: string };
const defaults: SharePermissions = {
 canComment: true, canEdit: false, canManageFiles: false,
 canViewEarlierAnnotations: false, canUseAgent: false, canViewAiContributions: false,
};
const fields = [
 ["canComment","允许添加批注"],
 ["canEdit","允许修改文本"],
 ["canManageFiles","允许覆盖 / 删除文件"],
 ["canViewEarlierAnnotations","显示加入前各版本的批注"],
 ["canUseAgent","显示 AI Agent 与设置"],
 ["canViewAiContributions","显示 AI 批注、追评与修订署名"],
] as const;
export default function ShareWorkspace({ workspaceId }: { workspaceId: string }) {
 const [open,setOpen]=useState(false),[flags,setFlags]=useState<SharePermissions>(defaults),[link,setLink]=useState(""),[busy,setBusy]=useState(false),[error,setError]=useState(""),[copied,setCopied]=useState(false);
 const [members,setMembers]=useState<ShareMember[]>([]),[people,setPeople]=useState<Participant[]>([]);
 const [invites,setInvites]=useState<Invite[]>([]);
 const endpoint=workspacePath("/api/shares",workspaceId);
 async function load(){const response=await fetch(endpoint,{cache:"no-store"}),data=await response.json();if(!response.ok)throw new Error(data.error||"无法读取共享设置");setMembers(data.members);setPeople(data.participants);setInvites(data.invites);}
 useEffect(()=>{if(open)void load().catch(cause=>setError(cause.message));},[open,workspaceId]);
 async function request(method:string,body:unknown){const response=await fetch(endpoint,{method,headers:{"Content-Type":"application/json"},body:JSON.stringify(body)}),data=await response.json();if(!response.ok)throw new Error(data.error||"操作失败");return data;}
 async function create(){setBusy(true);setError("");try{const result=await request("POST",flags);setLink(location.origin+"/join#invite="+encodeURIComponent(result.token));await load();}catch(cause){setError((cause as Error).message);}finally{setBusy(false);}}
 async function update(member:ShareMember,patch:Partial<SharePermissions>&{revoked?:boolean}){setBusy(true);setError("");try{await request("PATCH",{...patch,userId:member.id});await load();}catch(cause){setError((cause as Error).message);}finally{setBusy(false);}}
 async function revoke(id:string){setBusy(true);setError("");try{await request("DELETE",{id});if(link)setLink("");await load();}catch(cause){setError((cause as Error).message);}finally{setBusy(false);}}
 return <><button className="icon-btn share-trigger" title="分享工作区" aria-label="分享工作区" onClick={()=>{setOpen(true);setError("");setLink("");setFlags(defaults);setCopied(false);}}><Share2 size={15} strokeWidth={1.75}/></button>
 {open&&createPortal(<Modal title="分享工作区" className="share-modal" onClose={()=>setOpen(false)} closeOnBackdrop={!busy}>
  <p className="share-intro">每个链接只能绑定一个账号，登录或注册后即可加入。</p>
  <div className="share-permissions"><strong>链接权限</strong>{fields.map(([key,label])=><label key={key}><span>{label}</span><input type="checkbox" checked={flags[key]} disabled={busy || Boolean(link)} onChange={event=>setFlags({...flags,[key]:event.target.checked})}/></label>)}</div>
  <p className="share-hint">关闭批注、编辑和文件操作权限即可设为只读。改动主稿的文件操作需要正文编辑权限。</p>
  {link?<div className="share-link"><Link2 size={14} strokeWidth={1.75}/><input aria-label="分享链接" readOnly value={link}/><button className="icon-btn" title="复制链接" onClick={()=>void navigator.clipboard.writeText(link).then(()=>setCopied(true))}>{copied?<Check size={14} strokeWidth={1.8}/>:<Copy size={14} strokeWidth={1.75}/>}</button></div>:<button className="btn primary share-create" disabled={busy} onClick={()=>void create()}><Link2 size={14} strokeWidth={1.75}/>创建分享链接</button>}
  {invites.filter(item=>!item.boundUserId&&!item.revokedAt).map(item=><div className="share-pending" key={item.id}><Link2 size={13} strokeWidth={1.75}/><span>待使用 · {new Date(item.createdAt).toLocaleString()}</span><button disabled={busy} onClick={()=>void revoke(item.id)}>撤销链接</button></div>)}
  <h3>协作者</h3>
  {members.length?members.map(member=>{const person=people.find(item=>item.id===member.id);return <div className="share-member" key={member.id}><div className="share-member-heading"><UserAvatar user={person} workspaceId={workspaceId}/><strong>{person?.username || "Unknown"}</strong><button disabled={busy} onClick={()=>void update(member,{revoked:!member.revokedAt})}>{member.revokedAt?"恢复访问":"撤销访问"}</button></div>{!member.revokedAt&&fields.map(([key,label])=><label key={key}><span>{label}</span><input type="checkbox" checked={member[key]} disabled={busy} onChange={event=>void update(member,{[key]:event.target.checked})}/></label>)}</div>}):<p className="share-hint">尚无协作者</p>}
  {error&&<p className="account-error" role="alert">{error}</p>}
 </Modal>,document.body)}</>;
}
