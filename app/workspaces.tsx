"use client";
import { useEffect, useRef, useState } from "react";
import Studio from "./studio";
import { type Workspace, type WorkspaceUser } from "../lib/workspaces";

export default function Workspaces() {
  const [workspaces, setWorkspaces] = useState<Workspace[]>([]);
  const [active, setActive] = useState("");
  const [error, setError] = useState("");
  const [loaded, setLoaded] = useState(false);
  const [name, setName] = useState("");
  const [user, setUser] = useState<WorkspaceUser | null>(null);
  const userRef = useRef<WorkspaceUser | null>(null);

  function select(id: string, available = workspaces) {
    const selected = available.find(item => item.id === id);
    const url = new URL(location.href);
    // Keep the browser URL readable and independent of the legacy `main` id.
    url.searchParams.set("workspace", selected?.name || id);
    history.replaceState(null, "", url);
    try { localStorage.setItem(userRef.current?.id === "1" ? "gaojian-active-workspace" : "gaojian-active-workspace-" + userRef.current?.id, id); } catch {}
    setActive(id);
  }

  async function load() {
    setError("");
    try {
      const response = await fetch("/api/workspaces", { cache: "no-store" });
      if (response.status === 401) {
        location.assign("/login?next=" + encodeURIComponent(location.pathname + location.search));
        return;
      }
      const value = await response.json();
      if (!response.ok) throw new Error(value.error || "工作区加载失败");
      userRef.current = value.user;
      setUser(value.user);
      setWorkspaces(value.workspaces);
      setLoaded(true);
      if (!value.workspaces.length) { setActive(""); return; }
      let saved = "";
      try { saved = localStorage.getItem(value.user.id === "1" ? "gaojian-active-workspace" : "gaojian-active-workspace-" + value.user.id) || ""; } catch {}
      const requested = new URLSearchParams(location.search).get("workspace");
      const requestedWorkspace = requested && value.workspaces.find((workspace: Workspace) => workspace.id === requested || workspace.name === requested);
      const savedWorkspace = value.workspaces.find((workspace: Workspace) => workspace.id === saved || workspace.name === saved);
      if (requested && !requestedWorkspace) throw new Error("工作区不存在");
      select((requestedWorkspace || savedWorkspace || value.workspaces[0]).id, value.workspaces);
    } catch (cause) {
      setError((cause as Error).message);
    }
  }

  useEffect(() => { void load(); }, []);
  const workspace = workspaces.find((item) => item.id === active);
  useEffect(() => {
    if (!workspace) return;
    const url = new URL(location.href);
    if (url.searchParams.get("workspace") === workspace.name) return;
    url.searchParams.set("workspace", workspace.name);
    history.replaceState(null, "", url);
  }, [workspace?.id, workspace?.name]);
  async function create() {
    try {
      const response=await fetch("/api/workspaces",{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({id:crypto.randomUUID(),name:name.trim()})});
      const value=await response.json();if(!response.ok)throw new Error(value.error||"创建失败");
      setWorkspaces(value.workspaces);select(value.workspace.id, value.workspaces);
    } catch(cause) { setError((cause as Error).message); }
  }
  if (loaded && user && !workspaces.length) return <main className="workspace-loading"><h1>稿间</h1><p>暂无工作区，可创建工作区或打开收到的分享链接。</p><form onSubmit={event=>{event.preventDefault();void create();}}><input aria-label="工作区名称" placeholder="工作区名称" value={name} onChange={event=>setName(event.target.value)} maxLength={80} required/><button className="btn primary">创建工作区</button></form>{error&&<p role="alert">{error}</p>}</main>;
  if (!workspace) return (
    <main className="workspace-loading">
      <h1>稿间</h1>
      <p>{error || "正在加载工作区…"}</p>
      {error && <button className="btn" onClick={() => {
        const url = new URL(location.href);
        url.searchParams.delete("workspace");
        history.replaceState(null, "", url);
        void load();
      }}>重新加载</button>}
    </main>
  );
  if (!user) return null;
  return <Studio key={user.id + ":" + workspace.id} user={user} workspace={workspace} workspaces={workspaces}
    onWorkspaceChange={select} onWorkspacesUpdate={setWorkspaces} />;
}
