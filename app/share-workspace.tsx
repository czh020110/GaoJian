"use client";

import { useEffect, useState, type FormEvent } from "react";
import { createPortal } from "react-dom";
import { Link2, Share2 } from "lucide-react";
import CopyButton from "./copy-button";
import Modal from "./modal";
import { workspacePath, type SharePermissions } from "../lib/workspaces";
import { UserAvatar, type Participant } from "./identity";

type ShareMember = SharePermissions & { id: string; revokedAt?: string | null };
type Invite = SharePermissions & {
  id: string;
  boundUserId?: string | null;
  revokedAt?: string | null;
  createdAt: string;
};
type Shares = { invites: Invite[]; members: ShareMember[]; participants: Participant[] };

const defaults: SharePermissions = {
  canComment: true, canEdit: false, canManageFiles: false,
  canViewEarlierAnnotations: false, canUseAgent: false, canViewAiContributions: false,
};
const fields = [
  ["canComment", "允许添加批注"],
  ["canEdit", "允许修改文本"],
  ["canManageFiles", "允许覆盖 / 删除文件"],
  ["canViewEarlierAnnotations", "显示加入前各版本的批注"],
  ["canUseAgent", "显示 AI Agent 与设置"],
  ["canViewAiContributions", "显示 AI 批注、追评与修订署名"],
] as const;

async function shareRequest<T>(endpoint: string, options?: RequestInit): Promise<T> {
  const response = await fetch(endpoint, { cache: "no-store", ...options });
  const data = await response.json();
  if (!response.ok) throw new Error(data.error || "共享操作失败");
  return data;
}

function tokenRequest(endpoint: string, id: string, token?: string, signal?: AbortSignal) {
  return shareRequest<{ token: string | null }>(endpoint, {
    method: "POST", headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ id, token }), signal,
  });
}

const inviteUrl = (token: string) => location.origin + "/join#invite=" + encodeURIComponent(token);

function InviteDetails({ invite, endpoint, initialToken }: { invite: Invite; endpoint: string; initialToken?: string }) {
  const [token, setToken] = useState<string | null | undefined>(initialToken);
  const [original, setOriginal] = useState("");
  const [error, setError] = useState("");
  const [attempt, setAttempt] = useState(0);
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    if (initialToken) return;
    const controller = new AbortController();
    void tokenRequest(endpoint, invite.id, undefined, controller.signal)
      .then(result => { if (!controller.signal.aborted) setToken(result.token); })
      .catch(cause => { if (!controller.signal.aborted) setError(cause.message); });
    return () => controller.abort();
  }, [endpoint, invite.id, initialToken, attempt]);

  async function restore(event: FormEvent) {
    event.preventDefault();
    setError("");
    let pastedToken: string | null = null;
    try {
      const url = new URL(original.trim());
      if (["http:", "https:"].includes(url.protocol) && url.pathname === "/join")
        pastedToken = new URLSearchParams(url.hash.slice(1)).get("invite");
    } catch {}
    if (!pastedToken) { setError("请粘贴完整的原分享链接"); return; }
    setSaving(true);
    try {
      const result = await tokenRequest(endpoint, invite.id, pastedToken);
      setToken(result.token);
      setOriginal("");
    } catch (cause) { setError((cause as Error).message); }
    finally { setSaving(false); }
  }

  return <div className="share-invite-details" id={"share-invite-" + invite.id}>
    <dl className="share-invite-permissions" aria-label="此链接的权限">
      {fields.map(([key, label]) => <div key={key}><dt>{label}</dt><dd>{invite[key] ? "开启" : "关闭"}</dd></div>)}
    </dl>
    {token ? <div className="share-link">
      <input aria-label="分享链接" readOnly value={inviteUrl(token)} onFocus={event => event.currentTarget.select()} />
      <CopyButton text={inviteUrl(token)} label="复制链接" />
    </div> : token === null ? <form className="share-link-restore" onSubmit={event => void restore(event)}>
      <p className="share-hint">如已复制原链接，可粘贴到这里，之后就能再次查看和复制。</p>
      <div className="share-link">
        <input type="url" aria-label="原分享链接" placeholder="粘贴原分享链接" required value={original}
          disabled={saving} onChange={event => setOriginal(event.target.value)} />
        <button type="submit" className="btn quiet" disabled={saving}>保存原链接</button>
      </div>
    </form> : error ? <button type="button" className="btn quiet" onClick={() => { setError(""); setAttempt(attempt + 1); }}>重新读取链接</button>
      : <p role="status" className="share-hint">正在读取链接…</p>}
    {error && <p className="account-error" role="alert">{error}</p>}
  </div>;
}

function ShareDialog({ workspaceId, onClose }: { workspaceId: string; onClose: () => void }) {
  const [flags, setFlags] = useState(defaults);
  const [shares, setShares] = useState<Shares>({ invites: [], members: [], participants: [] });
  const [expanded, setExpanded] = useState("");
  const [created, setCreated] = useState<{ id: string; token: string }>();
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const endpoint = workspacePath("/api/shares", workspaceId);
  const linkEndpoint = workspacePath("/api/shares/link", workspaceId);

  useEffect(() => {
    const controller = new AbortController();
    void shareRequest<Shares>(endpoint, { signal: controller.signal })
      .then(data => { if (!controller.signal.aborted) setShares(data); })
      .catch(cause => { if (!controller.signal.aborted) setError(cause.message); })
      .finally(() => { if (!controller.signal.aborted) setLoading(false); });
    return () => controller.abort();
  }, [endpoint]);

  async function change<T>(method: string, body: unknown, apply: (result: T) => void | Promise<void>) {
    setBusy(true);
    setError("");
    try {
      const result = await shareRequest<T>(endpoint, { method, headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
      await apply(result);
    } catch (cause) { setError((cause as Error).message); }
    finally { setBusy(false); }
  }

  function create() {
    return change<Invite & { token: string }>("POST", flags, ({ token, ...invite }) => {
      setCreated({ id: invite.id, token });
      setExpanded(invite.id);
      setFlags(defaults);
      setShares(value => ({ ...value, invites: [invite, ...value.invites] }));
    });
  }

  function update(member: ShareMember, patch: Partial<SharePermissions> & { revoked?: boolean }) {
    return change("PATCH", { ...patch, userId: member.id }, async () => setShares(await shareRequest<Shares>(endpoint)));
  }

  function revoke(id: string) {
    return change("DELETE", { id }, () => {
      setShares(value => ({ ...value, invites: value.invites.filter(item => item.id !== id) }));
      setCreated(value => value?.id === id ? undefined : value);
      setExpanded(value => value === id ? "" : value);
    });
  }

  const activeInvites = shares.invites.filter(item => !item.revokedAt);
  return <Modal title="分享工作区" className="share-modal" onClose={onClose} closeOnBackdrop={!busy}>
    <p className="share-intro">每个链接只能绑定一个账号，登录或注册后即可加入。</p>
    <div className="share-permissions">
      <strong>链接权限</strong>
      {fields.map(([key, label]) => <label key={key}>
        <span>{label}</span><input type="checkbox" checked={flags[key]} disabled={busy} onChange={event => setFlags({ ...flags, [key]: event.target.checked })} />
      </label>)}
    </div>
    <p className="share-hint">关闭批注、编辑和文件操作权限即可设为只读。改动主稿的文件操作需要正文编辑权限。</p>
    <button type="button" className="btn primary share-create" disabled={busy || loading} onClick={() => void create()}>
      <Link2 size={14} strokeWidth={1.75} />创建分享链接
    </button>
    {loading && <p className="share-hint" role="status">正在读取共享设置…</p>}
    {activeInvites.length > 0 && <section aria-label="已创建的链接">
      <h3>已创建的链接</h3>
      {activeInvites.map(invite => <article className="share-invite" key={invite.id}>
        <div className="share-invite-heading">
          <span><Link2 size={13} strokeWidth={1.75} aria-hidden="true" /> {invite.boundUserId ? "已使用" : "待使用"} · <time dateTime={invite.createdAt}>{new Date(invite.createdAt).toLocaleString()}</time></span>
          <div className="share-invite-actions">
            <button type="button" className="btn quiet" aria-expanded={expanded === invite.id} aria-controls={expanded === invite.id ? "share-invite-" + invite.id : undefined}
              onClick={() => setExpanded(value => value === invite.id ? "" : invite.id)}>{expanded === invite.id ? "收起链接详情" : "查看链接和权限"}</button>
            {!invite.boundUserId && <button type="button" className="btn quiet" disabled={busy} onClick={() => void revoke(invite.id)}>撤销链接</button>}
          </div>
        </div>
        {expanded === invite.id && <InviteDetails invite={invite} endpoint={linkEndpoint} initialToken={created?.id === invite.id ? created.token : undefined} />}
      </article>)}
    </section>}
    <h3>协作者</h3>
    {shares.members.length ? shares.members.map(member => {
      const person = shares.participants.find(item => item.id === member.id);
      return <div className="share-member" key={member.id}>
        <div className="share-member-heading">
          <UserAvatar user={person} workspaceId={workspaceId} /><strong>{person?.username || "Unknown"}</strong>
          <button type="button" disabled={busy} onClick={() => void update(member, { revoked: !member.revokedAt })}>{member.revokedAt ? "恢复访问" : "撤销访问"}</button>
        </div>
        {!member.revokedAt && fields.map(([key, label]) => <label key={key}>
          <span>{label}</span><input type="checkbox" checked={member[key]} disabled={busy} onChange={event => void update(member, { [key]: event.target.checked })} />
        </label>)}
      </div>;
    }) : !loading && <p className="share-hint">尚无协作者</p>}
    {error && <p className="account-error" role="alert">{error}</p>}
  </Modal>;
}

export default function ShareWorkspace({ workspaceId }: { workspaceId: string }) {
  const [open, setOpen] = useState(false);
  return <>
    <button type="button" className="icon-btn share-trigger" title="分享工作区" aria-label="分享工作区" onClick={() => setOpen(true)}>
      <Share2 size={15} strokeWidth={1.75} />
    </button>
    {open && createPortal(<ShareDialog workspaceId={workspaceId} onClose={() => setOpen(false)} />, document.body)}
  </>;
}
