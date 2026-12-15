"use client";
import {useEffect,useRef,useState} from "react";
import { createPortal } from "react-dom";
import {UserRound,LogOut,KeyRound,Check,LoaderCircle,Upload} from "lucide-react";
import McpSettings from "./mcp-settings";
import Modal from "./modal";
import {UserAvatar, type Participant} from "./identity";
export default function Account({flush,workspaceId,user,canUseAgent,onProfileChange}:{flush:()=>Promise<boolean>;workspaceId:string;user:Participant;canUseAgent:boolean;onProfileChange?:()=>void}){
 const [open,setOpen]=useState(false),[profile,setProfile]=useState<Participant>(user),[username,setUsername]=useState(user.username),[currentPassword,setCurrent]=useState(""),[newPassword,setNew]=useState(""),[again,setAgain]=useState(""),[error,setError]=useState(""),[message,setMessage]=useState(""),[busy,setBusy]=useState(false);
 const input=useRef<HTMLInputElement>(null);
 async function refresh(){const response=await fetch("/api/auth/session"),account=await response.json();if(!response.ok)throw new Error(account.error||"账户信息读取失败");setProfile(account);setUsername(account.username||"");}
 useEffect(()=>{if(open){refresh().catch(()=>setError("账户信息读取失败"));setCurrent("");setNew("");setAgain("");setError("");setMessage("");}},[open]);
 async function request(path:string,method:string,data?:unknown){const response=await fetch(path,{method,headers:{"Content-Type":"application/json"},body:data?JSON.stringify(data):undefined});const value=await response.json();if(!response.ok)throw new Error(value.error||"操作失败");return value;}
 async function save(event:React.FormEvent){event.preventDefault();setError("");setMessage("");if(newPassword!==again){setError("两次输入的新密码不一致");return;}setBusy(true);try{if(!await flush())throw new Error("请先等待文稿同步完成");await request("/api/auth/account","POST",{username,currentPassword,newPassword});localStorage.setItem("pm-username",username);setCurrent("");setNew("");setAgain("");setMessage("登录信息已更新，其他设备需重新登录。");await refresh();onProfileChange?.();}catch(cause){setError((cause as Error).message);}finally{setBusy(false);}}
 async function logout(){setBusy(true);setError("");try{if(!await flush())throw new Error("尚有草稿未同步，请同步完成后退出");await request("/api/auth/logout","POST");location.assign("/login");}catch(cause){setError((cause as Error).message);setBusy(false);}}
 async function upload(file?:File){if(!file)return;setError("");setMessage("");if(file.size>1024*1024||!["image/png","image/jpeg","image/webp"].includes(file.type)){setError("请选择不超过 1 MB 的 PNG、JPEG 或 WebP 图片");return;}setBusy(true);try{const value=await new Promise<string>((resolve,reject)=>{const reader=new FileReader();reader.onload=()=>resolve(String(reader.result));reader.onerror=()=>reject(new Error("图片读取失败"));reader.readAsDataURL(file);});const account=await request("/api/auth/avatar","POST",{data:value});setProfile(account);setMessage("头像已更新");onProfileChange?.();}catch(cause){setError((cause as Error).message);}finally{setBusy(false);}}
 return (
  <>
   <button className="icon-btn account-button" title="账户设置" aria-label="账户设置" onClick={() => setOpen(true)}>
    <UserRound size={16} strokeWidth={1.75} />
   </button>
   {open && createPortal(
    <Modal title="账户设置" className="account-modal" onClose={() => setOpen(false)} closeOnBackdrop={!busy}>
     <div className="account-avatar-row">
      <UserAvatar user={profile} workspaceId={workspaceId} size={44} />
      <div><strong>头像</strong><small>PNG、JPEG 或 WebP，最大 1 MB</small></div>
      <button className="btn quiet" disabled={busy} onClick={() => input.current?.click()}>
       <Upload size={14} strokeWidth={1.75} />上传
      </button>
      <input ref={input} type="file" accept="image/png,image/jpeg,image/webp" hidden onChange={event => {
       const file = event.target.files?.[0];
       event.target.value = "";
       void upload(file);
      }} />
     </div>
     <form onSubmit={save}>
      <label className="field-label">用户名
       <input autoComplete="username" value={username} onChange={event => setUsername(event.target.value)} required minLength={3} maxLength={64} />
      </label>
      <label className="field-label">当前密码
       <input type="password" autoComplete="current-password" value={currentPassword} onChange={event => setCurrent(event.target.value)} required maxLength={128} />
      </label>
      <div className="account-grid">
       <label className="field-label">新密码
        <input type="password" autoComplete="new-password" placeholder="不修改密码可留空" value={newPassword} onChange={event => setNew(event.target.value)} minLength={8} maxLength={128} />
       </label>
       <label className="field-label">确认新密码
        <input type="password" autoComplete="new-password" value={again} onChange={event => setAgain(event.target.value)} minLength={8} maxLength={128} />
       </label>
      </div>
      <div className="modal-actions">
       <button className="btn primary" disabled={busy}>
        {busy ? <LoaderCircle className="spin" size={14} strokeWidth={1.75} /> : <Check size={14} strokeWidth={1.8} />}
        更新登录信息
       </button>
      </div>
     </form>
     {canUseAgent && <details className="account-tokens">
      <summary><KeyRound size={14} strokeWidth={1.75} /> MCP 服务</summary>
      <McpSettings workspaceId={workspaceId} />
     </details>}
     {error && <p role="alert" className="account-error">{error}</p>}
     {message && <p role="status" className="account-success">{message}</p>}
     <footer className="account-footer">
      <span>{profile.username}</span>
      <button className="btn quiet" onClick={logout} disabled={busy}>
       <LogOut size={14} strokeWidth={1.75} />退出登录
      </button>
     </footer>
    </Modal>, document.body,
   )}
  </>
 );
}
