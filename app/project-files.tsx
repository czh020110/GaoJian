"use client";
import { useEffect, useRef, useState, type DragEvent } from "react";
import { createPortal } from "react-dom";
import { ChevronRight, Code2, Download, File, FileImage, FileText, Folder, FolderOpen, LoaderCircle, MoreHorizontal, Pencil, RotateCcw, Search, Trash2, Upload, X } from "lucide-react";
import CopyButton from "./copy-button";
import type { useDocument } from "./use-document";
import type { ProjectFileInfo } from "../lib/types";
import { workspacePath } from "../lib/workspaces";
import { isFileDrag, fileDropTarget, readDroppedFiles, planFileUploads, checkFileUploads, type DroppedFile, type FileDropTarget, type FileUpload } from "../lib/file-drop";

type FileDialog = { operation: "rename"; file: ProjectFileInfo }
  | { operation: "delete"; file: ProjectFileInfo }
  | { operation: "put"; uploads: FileUpload[]; folder: string; replacements: string[] };

type UploadProgress = { label: string; path?: string; percent?: number };

function postProjectFile(url: string, form: FormData, path: string, updateProgress: (fraction: number | undefined, sent?: boolean) => void) {
  return new Promise<number>((resolve, reject) => {
    const request = new XMLHttpRequest();
    request.upload.addEventListener("progress", event => {
      updateProgress(event.lengthComputable && event.total > 0 ? event.loaded / event.total : undefined);
    });
    request.upload.addEventListener("load", () => updateProgress(1, true));
    request.open("POST", url);
    request.responseType = "json";
    request.addEventListener("loadend", () => {
      const result = request.response as { revision: number; error?: string } | null;
      if (request.status >= 200 && request.status < 300 && result && Number.isInteger(result.revision)) {
        resolve(result.revision);
      } else {
        reject(new Error(result?.error || "上传失败：" + path));
      }
    });
    request.send(form);
  });
}

type Tree = { folders: Record<string, Tree>; files: ProjectFileInfo[] };
function treeOf(files: ProjectFileInfo[]) {
  const tree: Tree = { folders: {}, files: [] };
  for (const file of files) {
    let node = tree;
    for (const part of file.path.split("/").slice(0, -1)) node = node.folders[part] ||= { folders: {}, files: [] };
    node.files.push(file);
  }
  return tree;
}
const sizeLabel = (size: number) => size < 1024 ? size + " B" : size < 1024 * 1024 ? (size / 1024).toFixed(1) + " KB" : (size / 1024 / 1024).toFixed(1) + " MB";
export default function ProjectFiles({ doc, workspaceId, active = true, onSource, onToast, canManage = true }: {
  doc: ReturnType<typeof useDocument>; workspaceId: string; active?: boolean; onSource: () => void; onToast: (text: string) => void; canManage?: boolean;
}) {
  const [files, setFiles] = useState<ProjectFileInfo[]>([]), [query, setQuery] = useState(""), [loading, setLoading] = useState(true);
  const [error, setError] = useState(""), [busy, setBusy] = useState(false), [deleted, setDeleted] = useState(false);
  const [collapsed, setCollapsed] = useState<string[]>([]), [menu, setMenu] = useState("");
  const [preview, setPreview] = useState<{ file: ProjectFileInfo; text?: string; loading: boolean } | null>(null);
  const [dialog, setDialog] = useState<FileDialog | null>(null);
  const [name, setName] = useState("");
  const [dropTarget, setDropTarget] = useState<FileDropTarget | null>(null);
  const [progress, setProgress] = useState<UploadProgress | null>(null);
  const input = useRef<HTMLInputElement>(null), dialogInput = useRef<HTMLInputElement>(null);
  const dragDepth = useRef(0), mounted = useRef(true), uploadBusy = useRef(false);
  const canDrop = canManage && !busy && !loading && !deleted && !dialog && !preview && Boolean(doc.seed?.filename);
  const api = (query = "") => workspacePath("/api/files" + query, workspaceId);
  const fileUrl = (file: ProjectFileInfo, download = false) => api("?path=" + encodeURIComponent(file.path) + (download ? "&download=1" : "") + "&v=" + encodeURIComponent(doc.data?.state.filesVersion || "initial"));
  async function load(signal?: AbortSignal) {
    const response = await fetch(api("?deleted=1"), { signal });
    const data = await response.json();
    if (!response.ok) throw new Error(data.error || "无法读取工程文件");
    setFiles(data.files); setLoading(false);
  }
  // The panel stays mounted across tab switches; refresh only while visible so
  // the cached tree shows instantly and loading never clears displayed data.
  useEffect(() => {
    if (!active) return;
    const controller = new AbortController();
    const timer = setTimeout(() => { load(controller.signal).catch(cause => { if (!controller.signal.aborted) { setError(cause.message); setLoading(false); } }); }, 150);
    return () => { clearTimeout(timer); controller.abort(); };
  }, [active, workspaceId, doc.data?.revision]);
  useEffect(() => {
    try { setCollapsed(JSON.parse(localStorage.getItem("gaojian-file-folders-" + workspaceId) || "[]")); } catch {}
  }, [workspaceId]);
  useEffect(() => { mounted.current = true; return () => { mounted.current = false; }; }, []);
  useEffect(() => { if (!canDrop) { dragDepth.current = 0; setDropTarget(null); } }, [canDrop]);
  useEffect(() => {
    if (!dropTarget?.path || query || !collapsed.includes(dropTarget.path)) return;
    const timer = setTimeout(() => toggleFolder(dropTarget.path), 650);
    return () => clearTimeout(timer);
  }, [dropTarget, collapsed, query]);
  useEffect(() => {
    if (dialog?.operation !== "delete") dialogInput.current?.focus();
  }, [dialog]);
  useEffect(() => {
    const key = (event: KeyboardEvent) => { if (event.key === "Escape" && !busy) { setDialog(null); setPreview(null); setMenu(""); } };
    document.addEventListener("keydown", key);
    return () => document.removeEventListener("keydown", key);
  }, [busy]);
  async function openPreview(file: ProjectFileInfo) {
    setMenu(""); setError("");
    if (file.deleted) return;
    setPreview({ file, loading: file.preview === "text" && file.size <= 2 * 1024 * 1024 });
    if (file.preview !== "text" || file.size > 2 * 1024 * 1024) return;
    try {
      if (!await doc.settle()) throw new Error("请先同步当前修改");
      const response = await fetch(fileUrl(file));
      if (!response.ok) throw new Error((await response.json()).error || "文件读取失败");
      const text = await response.text();
      setPreview(current => current?.file.path === file.path ? { file, text, loading: false } : current);
    } catch (cause) { setPreview(null); setError((cause as Error).message); }
  }
  async function downloadFile(file: ProjectFileInfo) {
    setMenu("");
    try {
      if (!await doc.settle()) throw new Error("请先同步当前修改");
      const response = await fetch(fileUrl(file, true));
      if (!response.ok) throw new Error((await response.json()).error || "下载失败");
      const url = URL.createObjectURL(await response.blob()), link = document.createElement("a");
      link.href = url; link.download = file.path.split("/").at(-1)!; link.click();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
    } catch (cause) { setError((cause as Error).message); }
  }
  function openDialog(operation: "rename" | "delete", file: ProjectFileInfo) {
    setMenu(""); setError(""); setName(file.path); setDialog({ operation, file });
  }
  async function startUpload(pending: DroppedFile[] | Promise<DroppedFile[]>, target: FileDropTarget) {
    if (uploadBusy.current || busy || !canManage) return;
    uploadBusy.current = true; setBusy(true); setError(""); setMenu("");
    let planned: FileUpload[] | undefined;
    try {
      planned = planFileUploads(await pending, target);
      checkFileUploads(planned, files);
    } catch (cause) { planned = undefined; if (mounted.current) setError((cause as Error).message); }
    finally { uploadBusy.current = false; }
    if (!mounted.current) return;
    if (planned) await uploadFiles(planned, target.path);
    else setBusy(false);
  }
  function dragOver(event: DragEvent<HTMLDivElement>) {
    if (!isFileDrag(event.dataTransfer)) return;
    event.preventDefault(); event.stopPropagation();
    event.dataTransfer.dropEffect = canDrop ? "copy" : "none";
    if (!canDrop || uploadBusy.current) return;
    const target = fileDropTarget(event.target instanceof Element ? event.target : null, event.currentTarget);
    setDropTarget(previous => previous?.path === target.path ? previous : target);
  }
  function dropFiles(event: DragEvent<HTMLDivElement>) {
    if (!isFileDrag(event.dataTransfer)) return;
    event.preventDefault(); event.stopPropagation();
    dragDepth.current = 0; setDropTarget(null);
    if (!canDrop || uploadBusy.current) return;
    const target = fileDropTarget(event.target instanceof Element ? event.target : null, event.currentTarget);
    void startUpload(readDroppedFiles(event.dataTransfer), target);
  }
  async function uploadFiles(uploads: FileUpload[], folder: string, confirmed: string[] = []) {
    if (uploadBusy.current || !canManage) return;
    uploadBusy.current = true; setBusy(true); setError("");
    setProgress({ label: "Preparing upload…" });
    const completed = new Set<string>();
    let existing: string[] = [];
    try {
      if (!await doc.settle()) throw new Error("请先完成文稿同步");
      const listing = await fetch(api());
      const current = await listing.json();
      if (!listing.ok) throw new Error(current.error || "无法读取最新工程状态");
      if (!Number.isInteger(current.revision)) throw new Error("无法读取最新工程状态");
      existing = checkFileUploads(uploads, current.files);
      if (existing.some(path => !confirmed.includes(path))) {
        setFiles(current.files); setDialog({ operation: "put", uploads, folder, replacements: existing });
        if (confirmed.length) setError("目录中的同名文件有更新，请确认新的覆盖列表。");
        return;
      }
      let revision = current.revision;
      // Resources are available before a replacement main .tex is parsed.
      const ordered = [...uploads].sort((a, b) => Number(a.path === current.main) - Number(b.path === current.main));
      const totalBytes = ordered.reduce((sum, upload) => sum + upload.file.size, 0);
      let sentBytes = 0;
      for (const upload of ordered) {
        const index = completed.size + 1;
        function updateProgress(fraction: number | undefined, sent = false) {
          const percent = fraction === undefined ? undefined : Math.floor(100 * (totalBytes
            ? (sentBytes + upload.file.size * fraction) / totalBytes
            : (index - 1 + fraction) / ordered.length));
          const label = `${sent ? "Saving" : "Uploading"} ${index} / ${ordered.length}`;
          setProgress(previous => previous?.path === upload.path && previous.label === label && previous.percent === percent
            ? previous : { label, percent, path: upload.path });
        }
        updateProgress(0);
        const form = new FormData();
        form.set("file", upload.file); form.set("path", upload.path); form.set("revision", String(revision));
        form.set("replace", String(existing.includes(upload.path))); form.set("id", crypto.randomUUID());
        form.set("manuscriptId", doc.data!.state.manuscriptId || "initial");
        revision = await postProjectFile(api(), form, upload.path, updateProgress);
        sentBytes += upload.file.size;
        completed.add(upload.path);
      }
      setProgress({ label: "Refreshing files…", percent: 100 });
      await doc.refresh();
      await load();
      onToast(completed.size === 1 ? "文件已上传" : completed.size + " 个文件已上传");
      setDialog(null); setPreview(null);
    } catch (cause) {
      setProgress(null);
      setError((completed.size ? completed.size === uploads.length ? "文件已上传，但刷新失败：" : "已上传 " + completed.size + " 个文件，其余文件未完成。" : "") + (cause as Error).message);
      const remaining = uploads.filter(item => !completed.has(item.path));
      setDialog(remaining.length ? { operation: "put", uploads: remaining, folder, replacements: existing.filter(path => !completed.has(path)) } : null);
      await doc.refresh().catch(() => {}); await load().catch(() => {});
    }
    finally { uploadBusy.current = false; setBusy(false); setProgress(null); }
  }
  async function operate() {
    if (!dialog || busy || !canManage) return;
    if (dialog.operation === "put") return uploadFiles(dialog.uploads, dialog.folder, dialog.replacements);
    setBusy(true); setError("");
    try {
      await doc.immediate({ kind: "file", fileOperation: dialog.operation, filePath: dialog.file.path, ...(dialog.operation === "rename" ? { newPath: name } : {}) });
      onToast(dialog.operation === "rename" ? "文件已重命名，相关主稿引用已同步" : "文件已删除，可在 Files 中恢复");
      setDialog(null); await load();
    } catch (cause) { setError((cause as Error).message); }
    finally { setBusy(false); }
  }
  async function restore(file: ProjectFileInfo) {
    setBusy(true); setError("");
    try { await doc.immediate({ kind: "file", fileOperation: "restore", filePath: file.path }); await load(); onToast("文件已恢复"); }
    catch (cause) { setError((cause as Error).message); }
    finally { setBusy(false); }
  }
  function toggleFolder(folder: string) {
    const next = collapsed.includes(folder) ? collapsed.filter(key => key !== folder) : [...collapsed, folder];
    setCollapsed(next); localStorage.setItem("gaojian-file-folders-" + workspaceId, JSON.stringify(next));
  }
  const shown = files.filter(file => Boolean(file.deleted) === deleted && file.path.toLowerCase().includes(query.toLowerCase()));
  function renderTree(tree: Tree, prefix = "", level = 0): React.ReactNode {
    return <>
      {Object.entries(tree.folders).sort(([a], [b]) => a.localeCompare(b)).map(([folder, node]) => {
        const key = prefix + folder, closed = !query && collapsed.includes(key);
        return <div className={"resource-folder-group" + (dropTarget?.path === key ? " drop-target" : "")} key={key} data-drop-folder={key}>
          <button className="resource-folder" onClick={() => toggleFolder(key)} style={{ paddingLeft: 9 + level * 13 }} aria-expanded={!closed}>
            <ChevronRight size={12} strokeWidth={1.8} className={closed ? "" : "open"}/>{closed ? <Folder size={14} strokeWidth={1.7}/> : <FolderOpen size={14} strokeWidth={1.7}/>}
            <span>{folder}</span>
          </button>
          {!closed && renderTree(node, key + "/", level + 1)}
        </div>;
      })}
      {tree.files.map(file => <div className={"resource-row" + (menu === file.path ? " menu-open" : "")} key={file.path} style={{ paddingLeft: 10 + level * 13 }}>
        <button className="resource-name" onClick={() => void openPreview(file)} title={file.path + " · " + sizeLabel(file.size)} disabled={Boolean(file.deleted)}>
          {file.preview === "image" ? <FileImage size={14} strokeWidth={1.65}/> : file.path.endsWith(".tex") ? <Code2 size={14} strokeWidth={1.65}/> : <FileText size={14} strokeWidth={1.65}/>}
          <span>{file.path.split("/").at(-1)}</span>{file.main && <small>main</small>}
        </button>
        {file.deleted ? <button className="resource-more" title="恢复文件" aria-label={"恢复 " + file.path} disabled={busy || !canManage} onClick={() => void restore(file)}><RotateCcw size={13} strokeWidth={1.75}/></button>
          : <button className="resource-more" title="文件操作" aria-label={"操作 " + file.path} aria-expanded={menu === file.path} onClick={() => setMenu(menu === file.path ? "" : file.path)}><MoreHorizontal size={14} strokeWidth={1.75}/></button>}
        {menu === file.path && <div className="resource-menu" role="menu">
          <button role="menuitem" onClick={() => void openPreview(file)}><File size={13} strokeWidth={1.75}/>Preview</button>
          <button role="menuitem" onClick={() => void downloadFile(file)}><Download size={13} strokeWidth={1.75}/>Download</button>
          {canManage && <button role="menuitem" onClick={() => openDialog("rename", file)}><Pencil size={13} strokeWidth={1.75}/>Rename</button>}
          {canManage && !file.main && <button role="menuitem" onClick={() => openDialog("delete", file)}><Trash2 size={13} strokeWidth={1.75}/>Delete</button>}
        </div>}
      </div>)}
    </>;
  }
  const modal = (children: React.ReactNode, label: string, close: () => void, wide = false) => createPortal(
    <div className="modal-backdrop resource-backdrop" onMouseDown={event => { if (event.target === event.currentTarget && !busy) close(); }}>
      <section className={"resource-dialog" + (wide ? " wide" : "")} role="dialog" aria-modal="true" aria-label={label}>{children}</section>
    </div>, document.body);
  const uploadDialog = dialog?.operation === "put" ? dialog : null;
  const uploadLabel = uploadDialog?.replacements.length ? "Replace existing files?" : "Retry upload";
  const uploadProgress = progress && <div className="resource-upload-progress">
    <div className="resource-upload-status">
      <span role="status">{progress.label}</span>
      {progress.percent !== undefined && <span className="resource-upload-percent" aria-hidden="true">{progress.percent}%</span>}
    </div>
    <div className="resource-upload-track" role="progressbar" aria-label="Upload progress" aria-valuemin={0} aria-valuemax={100} aria-valuenow={progress.percent}>
      <span style={progress.percent === undefined ? undefined : { width: `${progress.percent}%` }}/>
    </div>
    {progress.path && <small title={progress.path}>{progress.path}</small>}
  </div>;
  return <div className="resource-panel" onDragEnter={event => { if (isFileDrag(event.dataTransfer)) { dragDepth.current++; dragOver(event); } }} onDragOver={dragOver}
    onDragLeave={() => { dragDepth.current = Math.max(0, dragDepth.current - 1); if (!dragDepth.current) setDropTarget(null); }} onDrop={event => void dropFiles(event)}>
    <div className="resource-toolbar">
      <label><Search size={13} strokeWidth={1.75}/><input value={query} onChange={event => setQuery(event.target.value)} placeholder="Find file…" aria-label="Find project file"/></label>
      <button className="icon-btn" title="上传文件" aria-label="Upload file" disabled={!canManage || busy || !doc.seed?.filename} onClick={() => input.current?.click()}><Upload size={14} strokeWidth={1.75}/></button>
      <button className={"icon-btn" + (deleted ? " active" : "")} title={deleted ? "当前文件" : "已删除文件"} aria-label="Show deleted files" aria-pressed={deleted} onClick={() => { setDeleted(!deleted); setMenu(""); }}><Trash2 size={14} strokeWidth={1.75}/></button>
      <input ref={input} type="file" multiple hidden onChange={event => {
        const entries = Array.from(event.target.files || []).map(file => ({ file, relativePath: file.webkitRelativePath || file.name }));
        event.target.value = "";
        if (entries.length) void startUpload(entries, { path: "" });
      }}/>
    </div>
    {deleted && <div className="resource-list-caption">Deleted files</div>}
    {error && !dialog && <p className="resource-error" role="alert">{error}</p>}
    <div className={"resource-tree" + (dropTarget ? " is-dragging" : "") + (dropTarget?.path === "" ? " root-drop-target" : "")} aria-busy={busy || loading} data-drop-folder="" onMouseLeave={() => setMenu("")}>
      {!deleted && !loading && <div className={"resource-root-target" + (dropTarget?.path === "" ? " drop-target" : "")} data-drop-folder=""><Folder size={13} strokeWidth={1.75}/><span>Project root</span></div>}
      {loading ? <div className="resource-empty"><LoaderCircle size={15} className="spin"/></div> : shown.length ? renderTree(treeOf(shown)) : <p className="resource-empty">{deleted ? "No deleted files" : query ? "No matching files" : "No project files"}</p>}
    </div>
    {dropTarget ? <div className="resource-drop-status" role="status"><Upload size={13}/><span>Upload to {dropTarget.path ? dropTarget.path + "/" : "Project root"}</span></div>
      : progress && !dialog ? uploadProgress
      : canManage && !deleted && <div className="resource-drop-hint">{busy && !dialog ? "Preparing upload…" : "Drop files into a folder or the blank area for Project root."}</div>}
    <div className="resource-summary">{shown.length} {shown.length === 1 ? "file" : "files"}<span>{sizeLabel(shown.reduce((sum, file) => sum + file.size, 0))}</span></div>
    {preview && modal(<>
      <header><div><FileText size={15} strokeWidth={1.75}/><strong>{preview.file.path}</strong><small>{sizeLabel(preview.file.size)}</small></div><div>
        {preview.text !== undefined && <CopyButton text={preview.text}/>}
        {preview.file.main && <button className="icon-btn" title="编辑主稿源码" onClick={() => { setPreview(null); onSource(); }}><Pencil size={15} strokeWidth={1.75}/></button>}
        <button className="icon-btn" onClick={() => void downloadFile(preview.file)} title="下载文件"><Download size={15} strokeWidth={1.75}/></button>
        <button className="icon-btn" title="关闭预览" onClick={() => setPreview(null)}><X size={16} strokeWidth={1.75}/></button>
      </div></header>
      <div className="resource-preview">
        {preview.loading ? <LoaderCircle className="spin" size={20}/> : preview.text !== undefined ? <pre>{preview.text}</pre>
          : preview.file.preview === "image" ? <img src={fileUrl(preview.file)} alt={preview.file.path}/>
          : preview.file.preview === "pdf" ? <object data={fileUrl(preview.file)} type="application/pdf"><a href={fileUrl(preview.file, true)}>Download PDF</a></object>
          : <div className="resource-binary"><File size={32} strokeWidth={1.35}/><p>{preview.file.preview === "text" ? "文件较大，请下载查看" : "此文件支持下载查看"}</p><button className="btn" onClick={() => void downloadFile(preview.file)}><Download size={14} strokeWidth={1.75}/>Download</button></div>}
      </div>
    </>, preview.file.path, () => setPreview(null), true)}
    {dialog && modal(<>
      <header><strong>{dialog.operation === "put" ? uploadLabel : dialog.operation === "rename" ? "Rename file" : "Delete file"}</strong><button className="icon-btn" disabled={busy} onClick={() => setDialog(null)} aria-label="Close file dialog"><X size={16} strokeWidth={1.75}/></button></header>
      <div className="resource-dialog-body">
        {dialog.operation === "delete" ? <><p>删除 <strong>{dialog.file.path}</strong>？</p><p className="resource-hint">可在 Deleted files 中恢复。源码中的引用会保留。</p></>
          : dialog.operation === "rename" ? <label className="field-label">Path<input ref={dialogInput} value={name} disabled={busy} onChange={event => setName(event.target.value)} onKeyDown={event => { if (event.key === "Enter" && !busy) void operate(); }} placeholder="figures/example.png"/></label>
          : <>
            <p className="resource-upload-folder"><Folder size={14}/><span>{dialog.folder ? dialog.folder + "/" : "Project root"}</span></p>
            <p>{dialog.replacements.length ? "以下同名文件已存在，是否覆盖？其他新文件将一并上传。" : "重试尚未完成的文件，已上传的文件不会重复提交。"}</p>
            <ul className="resource-upload-list" aria-label="Upload destinations">{dialog.uploads.map(upload => <li key={upload.path}>
              <span title={upload.path}>{upload.path}</span><small>{sizeLabel(upload.file.size)}</small><b className={dialog.replacements.includes(upload.path) ? "replace" : ""}>{dialog.replacements.includes(upload.path) ? "Replace" : "New"}</b>
            </li>)}</ul>
          </>}
        {error && <p className="resource-error" role="alert">{error}</p>}
      </div>
      {dialog.operation === "put" && uploadProgress}
      <footer><button className="btn quiet" disabled={busy} onClick={() => setDialog(null)}>Cancel</button><button className="btn primary" disabled={busy || (dialog.operation === "rename" && !name.trim())} onClick={() => void operate()}>{busy ? <LoaderCircle size={13} className="spin"/> : null}{dialog.operation === "put" ? (dialog.replacements.length ? "Replace and upload" : "Retry upload") : dialog.operation === "rename" ? "Rename" : "Delete"}</button></footer>
    </>, dialog.operation === "put" ? uploadLabel : dialog.operation === "rename" ? "Rename file" : "Delete file", () => setDialog(null))}
  </div>;
}
