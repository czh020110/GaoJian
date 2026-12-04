"use client";
import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { Check, ChevronsUpDown, Folder, FolderPlus, LoaderCircle, Pencil, X } from "lucide-react";
import type { Workspace } from "../lib/workspaces";

type Props = {
  workspace: Workspace;
  workspaces: Workspace[];
  disabled: boolean;
  beforeChange: () => Promise<boolean>;
  onChange: (id: string) => void;
  onUpdate: (workspaces: Workspace[]) => void;
};

export default function WorkspacePicker(props: Props) {
  const [open, setOpen] = useState(false);
  const [mode, setMode] = useState<"create" | "rename" | null>(null);
  const [name, setName] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const root = useRef<HTMLDivElement>(null);
  const operation = useRef("");
  const originalName = useRef("");
  const listRead = useRef(0);
  const switching = useRef(false);

  useEffect(() => {
    const close = (event: PointerEvent) => {
      if (!root.current?.contains(event.target as Node)) setOpen(false);
    };
    const escape = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        setOpen(false);
        if (!switching.current) setMode(null);
      }
    };
    document.addEventListener("pointerdown", close);
    window.addEventListener("keydown", escape);
    return () => {
      document.removeEventListener("pointerdown", close);
      window.removeEventListener("keydown", escape);
    };
  }, []);

  async function openMenu() {
    setOpen(!open);
    setError("");
    if (open) return;
    const read = ++listRead.current;
    try {
      const response = await fetch("/api/workspaces", { cache: "no-store" });
      if (!response.ok) throw new Error("工作区列表刷新失败");
      const value = await response.json();
      if (read === listRead.current) props.onUpdate(value.workspaces);
    } catch (cause) {
      setError((cause as Error).message);
    }
  }

  async function change(id: string) {
    if (id === props.workspace.id) { setOpen(false); return; }
    if (switching.current) return;
    switching.current = true;
    setBusy(true);
    setError("");
    try {
      if (!(await props.beforeChange())) throw new Error("请先同步当前修改或处理冲突");
      props.onChange(id);
    } catch (cause) {
      setError((cause as Error).message);
    } finally {
      switching.current = false;
      setBusy(false);
    }
  }

  async function saveName() {
    if (switching.current || !mode || !name.trim()) return;
    listRead.current++;
    switching.current = true;
    setBusy(true);
    setError("");
    try {
      if (mode === "create" && !(await props.beforeChange()))
        throw new Error("请先同步当前修改或处理冲突");
      const response = await fetch("/api/workspaces", {
        method: mode === "rename" ? "PATCH" : "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(mode === "rename"
          ? { id: props.workspace.id, name, baseName: originalName.current }
          : { id: operation.current, name }),
      });
      const value = await response.json();
      if (!response.ok) {
        if (response.status === 409 && value.workspace) {
          originalName.current = value.workspace.name;
          props.onUpdate(props.workspaces.map((item) => item.id === value.workspace.id
            ? { ...item, name: value.workspace.name } : item));
        }
        throw new Error(value.error || "工作区名称保存失败");
      }
      props.onUpdate(value.workspaces);
      setMode(null);
      if (mode === "create") props.onChange(value.workspace.id);
    } catch (cause) {
      setError((cause as Error).message);
    } finally {
      switching.current = false;
      setBusy(false);
    }
  }

  return <div className="workspace-picker" ref={root}>
    <button className="workspace-picker-trigger" aria-label={"切换工作区 " + props.workspace.name}
      aria-expanded={open} aria-haspopup="menu" disabled={props.disabled || busy}
      onClick={() => void openMenu()}>
      <Folder size={15} strokeWidth={1.75} /><span>{props.workspace.name}</span><ChevronsUpDown size={13} strokeWidth={1.75} />
    </button>
    {open && <div className="workspace-menu" role="menu" aria-label="工作区">
      <div className="workspace-menu-heading">工作区</div>
      {props.workspaces.map((workspace) => <button key={workspace.id} role="menuitemradio"
        aria-checked={workspace.id === props.workspace.id} disabled={busy}
        onClick={() => void change(workspace.id)}>
        <Folder size={15} strokeWidth={1.75} /><span><strong>{workspace.name}</strong>
          <small>{workspace.paperTitle || "未导入论文"}</small></span>
        {workspace.id === props.workspace.id && <Check size={14} strokeWidth={1.85} />}
      </button>)}
      {error && <p className="workspace-error" role="alert">{error}</p>}
      {props.workspace.access?.owner && <button role="menuitem" disabled={busy} onClick={() => {
        originalName.current = props.workspace.name;
        setName(props.workspace.name);
        setError(""); setOpen(false); setMode("rename");
      }}><Pencil size={14} strokeWidth={1.75} />重命名工作区</button>}
      <button className="workspace-create" role="menuitem" onClick={() => {
        operation.current = crypto.randomUUID();
        setName("工作区 " + (props.workspaces.length + 1));
        setError(""); setOpen(false); setMode("create");
      }}><FolderPlus size={14} strokeWidth={1.75} />新建工作区</button>
    </div>}
    {mode && createPortal(<div className="modal-backdrop" onClick={() => { if (!busy) setMode(null); }}>
      <form className="modal workspace-create-modal" role="dialog" aria-modal="true"
        aria-labelledby="workspace-name-title" onClick={(event) => event.stopPropagation()}
        onSubmit={(event) => { event.preventDefault(); void saveName(); }}>
        <header><h2 id="workspace-name-title">{mode === "rename" ? "重命名工作区" : "新建工作区"}</h2>
          <button type="button" className="icon-btn" aria-label="关闭工作区名称设置" disabled={busy} onClick={() => setMode(null)}><X size={17} strokeWidth={1.75} /></button></header>
        <label className="field-label">工作区名称
          <input autoFocus value={name} maxLength={80} required disabled={busy}
            onChange={(event) => setName(event.target.value)} />
        </label>
        {error && <p className="workspace-error" role="alert">{error}</p>}
        <div className="modal-actions">
          <button type="button" className="btn" disabled={busy} onClick={() => setMode(null)}>取消</button>
          <button className="btn primary" type="submit" disabled={busy || !name.trim()}>
            {busy ? <LoaderCircle size={14} strokeWidth={1.75} className="spin" /> : mode === "rename" ? <Check size={14} strokeWidth={1.85} /> : <FolderPlus size={14} strokeWidth={1.75} />}
            {mode === "rename" ? "保存名称" : "创建工作区"}
          </button>
        </div>
      </form>
    </div>, document.body)}
  </div>;
}
