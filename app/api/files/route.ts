import { zipSync, strToU8 } from "fflate";
import { getDocument, getSeed, getWorkspace, mutate, readVersion, AppError } from "../../../lib/repository";
import { listProjectFiles, readProjectFile, resolveProjectFiles, projectFileBytes, storeProjectFile, discardProjectFile, projectPath, maxProjectFileSize } from "../../../lib/project-files";
import { workspaceFromRequest } from "../../../lib/workspaces";
import { json, errorResponse, checkOrigin, workspaceRequest } from "../../../lib/http";
import { sessionFromRequest } from "../../../server/auth.mjs";
import { requireAction, requireWorkspace } from "../../../server/collaboration.mjs";
import { renderPdfFigure } from "../../../lib/pdf-figure";
import { visibleAnnotations, visibleDocument } from "../../../lib/workspace-visibility";
export const dynamic = "force-dynamic";

export async function GET(req: Request) {
  try {
    const url = new URL(req.url), { workspaceId: workspace, access } = workspaceRequest(req);
    const version = url.searchParams.get("version");
    const name = url.searchParams.get("path");
    const doc = !version || !name ? await getDocument(workspace) : undefined;
    const state = version ? await readVersion(version, workspace, url.searchParams.has("export") ? access : undefined) : doc!.state;
    const paper = getSeed(state);
    const disposition = (filename: string) => "attachment; filename*=UTF-8''" + encodeURIComponent(filename.replaceAll("/", "_")).replace(/['()*]/g, value => "%" + value.charCodeAt(0).toString(16).toUpperCase());
    if (url.searchParams.has("export")) {
      const files: Record<string, Uint8Array> = {};
      for (const [key, file] of Object.entries(resolveProjectFiles(state, paper))) files[key] = projectFileBytes(file);
      let commentsName = "workspace-comments.json", suffix = 1;
      while (files[commentsName]) commentsName = "workspace-comments-" + (++suffix) + ".json";
      const comments = version ? state.comments : visibleAnnotations(state.comments, workspace, access);
      files[commentsName] = strToU8(JSON.stringify(comments, null, 2));
      return new Response(zipSync(files, { level: 3 }), { headers: {
        "Content-Type": "application/zip", "Content-Disposition": disposition((paper.metadata?.shortTitle || "manuscript") + "-source.zip"), "Cache-Control": "no-store",
      } });
    }
    if (!name) return json({ revision: doc!.revision, main: paper.filename, files: listProjectFiles(state, paper, url.searchParams.has("deleted")) });
    const file = readProjectFile(state, paper, name, url.searchParams.has("figure"));
    if (url.searchParams.get("render") === "vector" && file.preview === "pdf") {
      const svg = await renderPdfFigure(file.bytes, Number(url.searchParams.get("page") || "1"));
      return new Response(svg, { headers: {
        "Content-Type": "image/svg+xml; charset=utf-8", "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff",
        "Content-Security-Policy": "default-src 'none'; img-src data:; style-src 'unsafe-inline'; sandbox; frame-ancestors 'none'",
      } });
    }
    return new Response(file.bytes, { headers: {
      "Content-Type": file.mime, "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff",
      "Content-Disposition": url.searchParams.has("download") || file.preview === "binary" ? disposition(file.name.split("/").at(-1)!) : "inline",
      "X-Frame-Options": "SAMEORIGIN", "Content-Security-Policy": "default-src 'none'; frame-ancestors 'self'" + (["text", "binary"].includes(file.preview) ? "; sandbox" : ""),
    } });
  } catch (error) { return errorResponse(error); }
}
export async function POST(req: Request) {
  let staged: { workspace: string; entry: ReturnType<typeof storeProjectFile> } | undefined;
  try {
    checkOrigin(req);
    const workspace = workspaceFromRequest(req);
    const session = sessionFromRequest(req);
    if (!session) throw new AppError(401, "请先登录");
    requireAction(session.userId, workspace, { kind: "file" });
    getWorkspace(workspace);
    const form = await req.formData(), file = form.get("file");
    if (!(file instanceof File) || file.size > maxProjectFileSize) throw new AppError(400, "请选择不超过 40 MB 的文件");
    const name = projectPath(form.get("path") || file.name);
    const revision = Number(form.get("revision"));
    if (!form.get("revision") || !Number.isInteger(revision)) throw new AppError(400, "缺少修订号");
    const doc = await getDocument(workspace);
    if (doc.revision !== revision) throw new AppError(409, "工程已更新，请刷新文件列表后重试");
    const entry = storeProjectFile(workspace, new Uint8Array(await file.arrayBuffer()));
    staged = { workspace, entry };
    const result = await mutate({ id: String(form.get("id") || crypto.randomUUID()), kind: "file", fileOperation: "put", filePath: name,
      fileEntry: entry, replace: form.get("replace") === "true", expectedRevision: revision, manuscriptId: String(form.get("manuscriptId") || "") || undefined }, session.username, workspace, { userId: session.userId, username: session.username, origin: "human" });
    staged = undefined;
    return json(visibleDocument(result, workspace, requireWorkspace(session.userId, workspace)));
  } catch (error) {
    if (staged) discardProjectFile(staged.workspace, staged.entry);
    return errorResponse(error);
  }
}
