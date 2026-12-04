import { projectPath, projectPathConflict, maxProjectFileSize, maxProjectFiles, maxProjectSize } from "./project-file-path";
import type { ProjectFileInfo } from "./types";

export type DroppedFile = { file: File; relativePath: string };
export type FileDropTarget = { path: string };
export type FileUpload = { file: File; path: string };

export function isFileDrag(transfer: Pick<DataTransfer, "types">) {
  return Array.from(transfer.types).includes("Files");
}

export function fileDropTarget(element: Element | null, root: HTMLElement): FileDropTarget {
  const target = element?.closest<HTMLElement>("[data-drop-folder]");
  return { path: target && root.contains(target) ? target.dataset.dropFolder! : "" };
}

export async function readDroppedFiles(transfer: DataTransfer): Promise<DroppedFile[]> {
  // Capture entries and File objects while the drop event still owns the data
  // store. Accessing DataTransfer again after awaiting can return an empty list.
  const items = Array.from(transfer.items || []).filter(item => item.kind === "file")
    .map(item => ({ entry: item.webkitGetAsEntry?.(), file: item.getAsFile() }));
  const fallback = Array.from(transfer.files);
  const result: DroppedFile[] = [];
  let total = 0;
  function add(file: File, relativePath: string) {
    if (file.size > maxProjectFileSize) throw new Error(file.name + " 超过单文件 40 MB 限制");
    total += file.size;
    result.push({ file, relativePath: projectPath(relativePath) });
    if (result.length > maxProjectFiles || total > maxProjectSize) throw new Error("工程最多包含 600 个文件、总计 160 MB");
  }
  async function walk(entry: FileSystemEntry, prefix = "") {
    const path = projectPath(prefix + entry.name);
    if (entry.isFile) {
      const file = await new Promise<File>((resolve, reject) => (entry as FileSystemFileEntry).file(resolve, reject));
      add(file, path);
    } else if (entry.isDirectory) {
      const reader = (entry as FileSystemDirectoryEntry).createReader();
      while (true) {
        const entries = await new Promise<FileSystemEntry[]>((resolve, reject) => reader.readEntries(resolve, reject));
        if (!entries.length) break;
        for (const child of entries) await walk(child, path + "/");
      }
    }
  }
  if (items.length) {
    for (const item of items) {
      if (item.entry) await walk(item.entry);
      else if (item.file) add(item.file, item.file.webkitRelativePath || item.file.name);
    }
  } else for (const file of fallback) add(file, file.webkitRelativePath || file.name);
  if (!result.length) throw new Error("没有可上传的文件。空文件夹不会创建工程资源。");
  return result;
}

export function planFileUploads(entries: DroppedFile[], target: FileDropTarget): FileUpload[] {
  const uploads = entries.map(({ file, relativePath }) => {
    if (file.size > maxProjectFileSize) throw new Error(file.name + " 超过单文件 40 MB 限制");
    projectPath(relativePath);
    return { file, path: projectPath((target.path ? projectPath(target.path) + "/" : "") + relativePath) };
  });
  const paths = uploads.map(item => item.path);
  if (new Set(paths).size !== paths.length) throw new Error("待上传文件的目标路径重复，请分开上传或调整文件名。");
  return uploads;
}

export function checkFileUploads(uploads: FileUpload[], files: ProjectFileInfo[]) {
  const active = new Map(files.filter(file => !file.deleted).map(file => [file.path, file.size]));
  const replacements = uploads.filter(item => active.has(item.path)).map(item => item.path);
  for (const item of uploads) active.set(item.path, item.file.size);
  if (projectPathConflict(active.keys()))
    throw new Error("目标文件路径与工程目录冲突，请调整上传路径。");
  if (active.size > maxProjectFiles || [...active.values()].reduce((sum, size) => sum + size, 0) > maxProjectSize)
    throw new Error("工程最多包含 600 个文件、总计 160 MB");
  return replacements;
}
