import fs from "node:fs";
import path from "node:path";
import { createHash, randomUUID } from "node:crypto";
import { dataDir, getDatabase, legacyPaperDir } from "../server/database.mjs";
import { applySource, liveSource } from "./source-edit";
import { maskComments, type Manuscript } from "./manuscript";
import type { Action, DocState, ProjectFileEntry, ProjectFileInfo } from "./types";
import { ProjectFileError, projectPath, projectPathConflict, maxProjectFileSize, maxProjectFiles, maxProjectSize } from "./project-file-path";
export { ProjectFileError, projectPath, maxProjectFileSize } from "./project-file-path";

export function projectFileText(bytes: Uint8Array) {
  try { return new TextDecoder("utf-8", { fatal: true }).decode(bytes); }
  catch { throw new ProjectFileError(400, "文本文件不是有效的 UTF-8 编码，请转换后重新上传"); }
}
const textExtensions = new Set("tex bib sty cls bst bbl bbx cbx def cfg clo fd ist dtx ins txt md csv tsv json yaml yml toml xml svg html css js ts py r sh lua log aux out toc lof lot".split(" "));
export function projectFileType(name: string) {
  const ext = path.posix.extname(name).toLowerCase().slice(1);
  const images: Record<string, string> = { png: "image/png", jpg: "image/jpeg", jpeg: "image/jpeg", gif: "image/gif", webp: "image/webp", avif: "image/avif" };
  return images[ext] ? { mime: images[ext], preview: "image" as const }
    : ext === "pdf" ? { mime: "application/pdf", preview: "pdf" as const }
    : textExtensions.has(ext) ? { mime: "text/plain; charset=utf-8", preview: "text" as const }
    : { mime: "application/octet-stream", preview: "binary" as const };
}
function blobFolder(workspace: string) {
  if (workspace !== "main" && !/^[a-f0-9-]{36}$/.test(workspace)) throw new ProjectFileError(400, "工作区编号无效");
  return path.join(dataDir, "project-files", workspace);
}
function blobPath(workspace: string, blob: string) {
  if (!/^[a-f0-9]{64}$/.test(blob)) throw new ProjectFileError(400, "文件记录无效");
  return path.join(blobFolder(workspace), blob);
}
export function storeProjectFile(workspace: string, bytes: Uint8Array): ProjectFileEntry {
  if (bytes.byteLength > maxProjectFileSize) throw new ProjectFileError(413, "单个文件不能超过 40 MB");
  const blob = createHash("sha256").update(bytes).digest("hex"), folder = blobFolder(workspace);
  fs.mkdirSync(folder, { recursive: true, mode: 0o700 });
  const target = blobPath(workspace, blob);
  if (!fs.existsSync(target)) {
    const temporary = path.join(folder, ".upload-" + randomUUID());
    const fd = fs.openSync(temporary, "wx", 0o600);
    try { fs.writeFileSync(fd, bytes); fs.fsyncSync(fd); } finally { fs.closeSync(fd); }
    fs.renameSync(temporary, target);
    const directory = fs.openSync(folder, "r");
    try { fs.fsyncSync(directory); } finally { fs.closeSync(directory); }
  }
  return { blob, size: bytes.byteLength, updatedAt: new Date().toISOString() };
}

/**
 * Remove a blob created by a request that never committed its document action.
 * A content-addressed blob may already be referenced by a live or retained
 * state, so only delete it after checking every state that can retain a file.
 */
export function discardProjectFile(workspace: string, entry: ProjectFileEntry) {
  const blob = entry?.blob;
  if (typeof blob !== "string" || !/^[a-f0-9]{64}$/.test(blob)) return;
  const db = getDatabase();
  const payloads = [
    ...db.prepare("SELECT payload FROM documents WHERE id=?").all(workspace),
    ...db.prepare("SELECT payload FROM checkpoints WHERE workspace_id=?").all(workspace),
  ];
  const references = (state: any) => {
    for (const value of Object.values(state?.projectFiles || {})) if ((value as any)?.blob === blob) return true;
    for (const item of Object.values(state?.projectTrash || {})) if ((item as any)?.file?.blob === blob) return true;
    return false;
  };
  for (const row of payloads) {
    try { if (references(JSON.parse((row as any).payload))) return; } catch { return; }
  }
  fs.rmSync(blobPath(workspace, blob), { force: true });
}
type ResolvedFile = { size: number; disk?: string; text?: string };
const baseCache = new Map<string, Record<string, ResolvedFile>>();
function baseFiles(paper: Manuscript) {
  const key = paper.assetId || "bundled";
  if (!baseCache.has(key)) {
    if (paper.assetId && !/^[a-f0-9-]{36}$/.test(paper.assetId)) throw new ProjectFileError(400, "工程资源编号无效");
    const folder = paper.assetId ? path.join(dataDir, "papers", paper.assetId) : path.join(legacyPaperDir, "paper");
    const external = paper.assetId && path.join(dataDir, "paper-manifests", paper.assetId + ".json");
    const manifest = external && fs.existsSync(external) ? external : path.join(folder, "manifest.json");
    const result: Record<string, ResolvedFile> = {};
    if (fs.existsSync(manifest)) for (const name of JSON.parse(fs.readFileSync(manifest, "utf8"))) {
      projectPath(name);
      const disk = path.join(folder, name);
      if (!fs.existsSync(disk)) continue;
      const stat = fs.lstatSync(disk);
      if (stat.isFile()) result[name] = { disk, size: stat.size };
    }
    baseCache.set(key, result);
  }
  return { ...baseCache.get(key)! };
}
function bibTargets(tex: string, names: string[]) {
  const included = [...maskComments(tex).matchAll(/\\(?:bibliography|addbibresource)(?:\[[^\]]*\])?\{([^}]+)\}/g)]
    .flatMap(match => match[1].split(",").map(name => name.trim().replace(/\.bib$/, "") + ".bib"));
  return [...new Set(included.length ? included.map(projectPath) : names.filter(name => name.endsWith(".bib")))];
}
export function resolveProjectFiles(state: DocState, paper: Manuscript) {
  if (!paper.filename) return {} as Record<string, ResolvedFile>;
  const files = baseFiles(paper), workspace = state.workspaceId || "main";
  for (const [name, entry] of Object.entries(state.projectFiles || {})) {
    projectPath(name);
    if (entry === null) delete files[name];
    else {
      const disk = blobPath(workspace, entry.blob), stat = fs.lstatSync(disk);
      if (!stat.isFile() || stat.size !== entry.size || stat.size > maxProjectFileSize) throw new ProjectFileError(409, "文件内容不完整，请重新上传：" + name);
      files[name] = { disk, size: stat.size };
    }
  }
  const tex = liveSource(paper, state).text;
  files[paper.filename] = { text: tex, size: Buffer.byteLength(tex) };
  if (paper.bibEdited) {
    const targets = bibTargets(tex, Object.keys(files));
    const first = targets[0] || "references.bib";
    files[first] = { text: paper.bib, size: Buffer.byteLength(paper.bib) };
    for (const name of targets.slice(1)) {
      const text = "% Entries are included in " + first + "\n";
      files[name] = { text, size: Buffer.byteLength(text) };
    }
  }
  return files;
}
export const projectFileBytes = (file: ResolvedFile) => file.text !== undefined ? Buffer.from(file.text) : fs.readFileSync(file.disk!);
const bytesOf = projectFileBytes;
function expandInputs(text: string, files: Record<string, ResolvedFile>, directory = ".", seen = new Set<string>(), depth = 0): string {
  if (depth > 12) throw new ProjectFileError(400, "LaTeX 子文件嵌套层数过多");
  const changes = [...maskComments(text).matchAll(/\\(?:input|include)\{([^}]+)\}/g)].map(match => {
    const key = path.posix.normalize(path.posix.join(directory, match[1].endsWith(".tex") ? match[1] : match[1] + ".tex"));
    if (key.startsWith("../") || !files[key]) return undefined;
    if (seen.has(key)) throw new ProjectFileError(400, "LaTeX 子文件存在循环或重复引用：" + key);
    seen.add(key);
    return { start: match.index!, end: match.index! + match[0].length,
      value: "\n% Imported from " + key + "\n" + expandInputs(projectFileText(bytesOf(files[key])), files, path.posix.dirname(key), seen, depth + 1) + "\n" };
  }).filter(item => item !== undefined);
  for (const change of changes.reverse()) text = text.slice(0, change.start) + change.value + text.slice(change.end);
  return text;
}
export function listProjectFiles(state: DocState, paper: Manuscript, includeDeleted = false): ProjectFileInfo[] {
  const files = Object.entries(resolveProjectFiles(state, paper)).map(([name, file]) => ({ path: name, size: file.size, main: name === paper.filename, ...projectFileType(name) }));
  if (includeDeleted) for (const [name, item] of Object.entries(state.projectTrash || {}))
    files.push({ path: name, size: item.file.size, main: false, ...projectFileType(name), deleted: true } as ProjectFileInfo);
  return files.sort((a, b) => Number(b.main) - Number(a.main) || a.path.localeCompare(b.path, "en", { numeric: true }));
}
export function readProjectFile(state: DocState, paper: Manuscript, name: string, figure = false) {
  name = projectPath(name.replace(/^\.\//, ""));
  const files = resolveProjectFiles(state, paper);
  if (!files[name] && !path.posix.extname(name)) name = [".pdf", ".png", ".jpg", ".jpeg", ".webp", ".eps"].map(ext => name + ext).find(key => files[key]) || name;
  if (!files[name] && figure) {
    const dirs = [...liveSource(paper, state).text.matchAll(/\\graphicspath\s*\{((?:\s*\{[^}]+\}\s*)+)\}/g)].flatMap(match => [...match[1].matchAll(/\{([^}]+)\}/g)].map(item => item[1]));
    for (const dir of dirs) {
      const candidate = path.posix.join(dir, name);
      const found = files[candidate] ? candidate : !path.posix.extname(candidate) ? [".pdf", ".png", ".jpg", ".jpeg", ".webp", ".eps"].map(ext => candidate + ext).find(key => files[key]) : undefined;
      if (found) { name = found; break; }
    }
  }
  const file = files[name];
  if (!file) throw new ProjectFileError(404, "工程中不存在此文件：" + name);
  return { name, bytes: bytesOf(file), ...projectFileType(name) };
}
function updateReferences(tex: string, from: string, to: string, context = tex) {
  const masked = maskComments(tex), changes: { start: number; end: number; value: string }[] = [];
  const graphicDirs = [...maskComments(context).matchAll(/\\graphicspath\s*\{((?:\s*\{[^}]+\}\s*)+)\}/g)].flatMap(match => [...match[1].matchAll(/\{([^}]+)\}/g)].map(item => item[1]));
  const commands = /\\(includegraphics\*?|bibliography|addbibresource|input|include|usepackage|documentclass|bibliographystyle|lstinputlisting)(?:\[[^\]]*\])?\{([^{}]*)\}/g;
  for (const match of masked.matchAll(commands)) {
    const ext = ["bibliography", "addbibresource"].includes(match[1]) ? ".bib" : ["input", "include"].includes(match[1]) ? ".tex" : match[1] === "usepackage" ? ".sty" : match[1] === "documentclass" ? ".cls" : match[1] === "bibliographystyle" ? ".bst" : path.posix.extname(from);
    const values = ["bibliography", "usepackage"].includes(match[1]) ? match[2].split(",") : [match[2]];
    const value = values.map(raw => {
      const name = raw.trim().replace(/^\.\//, "");
      const exact = name === from, implicit = !path.posix.extname(name) && name + ext === from;
      const prefix = match[1].startsWith("includegraphics") ? graphicDirs.find(dir => path.posix.join(dir, name) === from || (!path.posix.extname(name) && path.posix.join(dir, name + ext) === from)) : undefined;
      const target = prefix && to.startsWith(prefix) ? to.slice(prefix.length) : to;
      return exact || implicit || prefix ? raw.replace(raw.trim(), ext && !path.posix.extname(name) && target.endsWith(ext) ? target.slice(0, -ext.length) : target) : raw;
    }).join(",");
    if (value !== match[2]) {
      const start = match.index! + match[0].lastIndexOf("{") + 1;
      changes.push({ start, end: start + match[2].length, value });
    }
  }
  for (const change of changes.reverse()) tex = tex.slice(0, change.start) + change.value + tex.slice(change.end);
  return tex;
}
export function applyProjectFileAction(state: DocState, paper: Manuscript, action: Action, actor: string) {
  if (!Number.isInteger(action.expectedRevision)) throw new ProjectFileError(400, "文件操作需要最新修订号");
  if (!paper.filename) throw new ProjectFileError(409, "请先导入 LaTeX 工程");
  const name = projectPath(action.filePath), operation = action.fileOperation;
  if (!["put", "rename", "delete", "restore"].includes(operation!)) throw new ProjectFileError(400, "文件操作无效");
  let files = resolveProjectFiles(state, paper), currentPaper = paper;
  state.projectFiles ||= {};
  state.projectTrash ||= {};
  // Materialize the existing bibliography export before changing individual
  // files, so an edited merged library never overwrites a resource operation.
  if (paper.bibEdited) {
    for (const [key, value] of Object.entries(files)) if (key.endsWith(".bib")) state.projectFiles[key] = storeProjectFile(state.workspaceId || "main", bytesOf(value));
    currentPaper = { ...paper, bibEdited: false };
    state.sourceManuscript = currentPaper;
  }
  const before = liveSource(currentPaper, state).text;
  const ensureNoDrafts = () => { if (Object.keys(state.sourceDrafts || {}).length) throw new ProjectFileError(409, "请先应用或放弃现有源码草稿，再替换源码或修改引用路径"); };
  if (operation === "put") {
    if (files[name] && action.replace !== true) throw new ProjectFileError(409, "同名文件已存在，请确认替换");
    if (!action.fileEntry) throw new ProjectFileError(400, "缺少上传内容");
    const disk = blobPath(state.workspaceId || "main", action.fileEntry.blob), stat = fs.lstatSync(disk);
    if (!stat.isFile() || stat.size !== action.fileEntry.size || stat.size > maxProjectFileSize) throw new ProjectFileError(400, "上传文件无效");
    if (name === currentPaper.filename) {
      ensureNoDrafts();
      const text = projectFileText(fs.readFileSync(disk));
      applySource(state, currentPaper, "full", expandInputs(text, files, ".", new Set([name])), actor);
      currentPaper = state.sourceManuscript!;
    }
    state.projectFiles[name] = action.fileEntry;
    delete state.projectTrash[name];
    if (name !== currentPaper.filename && name.endsWith(".tex") && /\\(?:input|include)\{/.test(maskComments(before))) {
      const expanded = expandInputs(before, resolveProjectFiles(state, currentPaper), ".", new Set([currentPaper.filename]));
      if (expanded !== before) { ensureNoDrafts(); applySource(state, currentPaper, "full", expanded, actor); currentPaper = state.sourceManuscript!; }
    }
  } else if (operation === "rename") {
    if (!files[name]) throw new ProjectFileError(404, "文件不存在");
    const target = projectPath(action.newPath);
    if (target === name) return;
    if (files[target]) throw new ProjectFileError(409, "目标名称已存在");
    if (name === currentPaper.filename && !target.endsWith(".tex")) throw new ProjectFileError(400, "LaTeX 主文件须保留 .tex 扩展名");
    if (name.endsWith(".bib") && !target.endsWith(".bib")) throw new ProjectFileError(400, "文献库重命名须保留 .bib 扩展名");
    state.projectFiles[target] = storeProjectFile(state.workspaceId || "main", bytesOf(files[name]));
    state.projectFiles[name] = null;
    if (name === currentPaper.filename) {
      currentPaper = { ...currentPaper, filename: target };
      state.sourceManuscript = currentPaper;
    } else {
      const tex = updateReferences(before, name, target);
      if (tex !== before) { ensureNoDrafts(); applySource(state, currentPaper, "full", tex, actor); currentPaper = state.sourceManuscript!; }
      for (const content of Object.values(state.blocks)) {
        content.zh = updateReferences(content.zh, name, target, before);
        if (content.alignment) content.alignment = { en: updateReferences(content.alignment.en, name, target, before), zh: updateReferences(content.alignment.zh, name, target, before) };
      }
    }
    delete state.projectTrash[target];
  } else if (operation === "delete") {
    if (name === currentPaper.filename) throw new ProjectFileError(409, "主文件可重命名或替换，不能直接删除");
    if (!files[name]) throw new ProjectFileError(404, "文件不存在");
    state.projectTrash[name] = { file: storeProjectFile(state.workspaceId || "main", bytesOf(files[name])), deletedAt: new Date().toISOString(), actor };
    state.projectFiles[name] = null;
  } else {
    if (!state.projectTrash[name]) throw new ProjectFileError(404, "没有可恢复的文件");
    if (files[name]) throw new ProjectFileError(409, "此路径已有文件，请先重命名后再恢复");
    state.projectFiles[name] = state.projectTrash[name].file;
    delete state.projectTrash[name];
  }
  const affectsBib = name.endsWith(".bib") || action.newPath?.endsWith(".bib");
  if (affectsBib) {
    ensureNoDrafts();
    files = resolveProjectFiles(state, currentPaper);
    const bib = Object.entries(files).filter(([key]) => key.endsWith(".bib")).map(([, file]) => projectFileText(bytesOf(file))).join("\n\n");
    applySource(state, currentPaper, "bib", bib, actor);
    state.sourceManuscript!.bibEdited = false;
  }
  files = resolveProjectFiles(state, state.sourceManuscript || currentPaper);
  const names = Object.keys(files);
  if (names.length > maxProjectFiles || Object.values(files).reduce((total, file) => total + file.size, 0) > maxProjectSize) throw new ProjectFileError(413, "工程最多包含 600 个文件、总计 160 MB");
  if (projectPathConflict(names)) throw new ProjectFileError(409, "文件名与现有目录冲突");
  state.filesVersion = randomUUID();
  state.structureId = randomUUID();
}
