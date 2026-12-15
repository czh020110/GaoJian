import { workspaceFromRequest } from "../../../lib/workspaces";
import fs from "node:fs/promises";
import path from "node:path";
import { unzipSync, strFromU8 } from "fflate";
import { dataDir } from "../../../server/database.mjs";
import { parseManuscript } from "../../../lib/manuscript";
import { projectPath } from "../../../lib/project-files";
import { getSeed, getWorkspace, importManuscript, AppError } from "../../../lib/repository";
import { json, errorResponse, checkOrigin } from "../../../lib/http";
import { sessionFromRequest } from "../../../server/auth.mjs";
import { requireAction, requireWorkspace } from "../../../server/collaboration.mjs";
import { visibleDocument } from "../../../lib/workspace-visibility";
export const dynamic = "force-dynamic";

export async function POST(req: Request) {
  let folder = "";
  try {
    checkOrigin(req);
    const workspaceId = workspaceFromRequest(req);
    const session = sessionFromRequest(req);
    if (!session) throw new AppError(401, "请先登录");
    requireAction(session.userId, workspaceId, {kind:"file"});
    requireWorkspace(session.userId, workspaceId, "edit");
    getWorkspace(workspaceId);
    const form = await req.formData();
    if (form.get("workspaceId") && form.get("workspaceId") !== workspaceId)
      throw new AppError(409, "导入目标工作区不匹配");
    const file = form.get("file");
    if (!(file instanceof File) || file.size > 80 * 1024 * 1024)
      throw new AppError(400, "请选择不超过 80 MB 的 LaTeX ZIP 或 .tex 文件");
    const revisionValue = form.get("revision");
    const revision = Number(revisionValue);
    if (typeof revisionValue !== "string" || !revisionValue.trim() || !Number.isInteger(revision)) throw new AppError(400, "缺少当前修订号");
    const bytes = new Uint8Array(await file.arrayBuffer());
    let expandedSize = 0;
    let count = 0;
    const files: Record<string, Uint8Array> = file.name.endsWith(".tex")
      ? { [path.basename(file.name)]: bytes }
      : unzipSync(bytes, {
          filter: (item) => {
            if (item.name.endsWith("/") || item.name.includes("__MACOSX/") || item.name.split("/").some(part => [".DS_Store", ".git"].includes(part))) return false;
            projectPath(item.name);
            expandedSize += item.originalSize;
            if (
              ++count > 600 ||
              expandedSize > 160 * 1024 * 1024 ||
              item.originalSize > 40 * 1024 * 1024
            )
              throw new AppError(400, "压缩包展开后过大");
            return true;
          },
        });
    const candidates = Object.keys(files).filter(
      (name) =>
        name.endsWith(".tex") &&
        /\\begin\{document\}/.test(strFromU8(files[name])),
    );
    const requested = String(form.get("mainFile") || "");
    const main =
      requested ||
      (candidates.length === 1
        ? candidates[0]
        : candidates.find((name) =>
            /(^|\/)(main|manuscript[^/]*)\.tex$/i.test(name),
          ));
    if (!main || !candidates.includes(main))
      throw new AppError(400, "请选择包含 \\begin{document} 的主文件", {
        candidates,
      });
    const root = path.posix.dirname(main);
    const normalized: Record<string, Uint8Array> = {};
    for (const [name, value] of Object.entries(files)) {
      const relative = path.posix.relative(root, name);
      if (!relative.startsWith("..")) normalized[relative] = value;
    }
    let source = strFromU8(files[main]);
    const seen = new Set([path.posix.basename(main)]);
    // Expand local inputs into the imported English source; never execute TeX.
    function expand(text: string, directory: string, depth = 0): string {
      if (depth > 12) throw new AppError(400, "LaTeX 子文件嵌套层数过多");
      return text.replace(
        /(?<!%)\\(?:input|include)\{([^}]+)\}/g,
        (match, name) => {
          const key = path.posix.normalize(
            path.posix.join(
              directory,
              name.endsWith(".tex") ? name : name + ".tex",
            ),
          );
          if (key.startsWith("..") || !normalized[key]) return match;
          if (seen.has(key))
            throw new AppError(400, "LaTeX 子文件存在循环或重复引用 " + key);
          seen.add(key);
          return (
            "\n% Imported from " +
            key +
            "\n" +
            expand(
              strFromU8(normalized[key]),
              path.posix.dirname(key),
              depth + 1,
            ) +
            "\n"
          );
        },
      );
    }
    source = expand(source, ".");
    const bib = Object.entries(normalized)
      .filter(([name]) => name.endsWith(".bib"))
      .map(([, value]) => strFromU8(value))
      .join("\n\n");
    const paper = parseManuscript(source, path.posix.basename(main), bib);
    paper.assetId = crypto.randomUUID();
    folder = path.join(dataDir, "papers", paper.assetId);
    await fs.mkdir(folder, { recursive: true, mode: 0o700 });
    for (const [name, value] of Object.entries(normalized)) {
      const target = path.join(folder, name);
      await fs.mkdir(path.dirname(target), { recursive: true, mode: 0o700 });
      await fs.writeFile(target, value, { mode: 0o600 });
    }
    await fs.mkdir(path.join(dataDir, "paper-manifests"), { recursive: true, mode: 0o700 });
    await fs.writeFile(
      path.join(dataDir, "paper-manifests", paper.assetId + ".json"),
      JSON.stringify(Object.keys(normalized)),
      { mode: 0o600 },
    );
    const doc = await importManuscript(paper, revision, workspaceId, { userId: session.userId, username: session.username, origin: "human" });
    folder = "";
    return json({ ...visibleDocument(doc, workspaceId, requireWorkspace(session.userId, workspaceId)), seed: getSeed(doc.state) });
  } catch (error) {
    if (folder) {
      await fs.rm(folder, { recursive: true, force: true });
      await fs.rm(path.join(dataDir, "paper-manifests", path.basename(folder) + ".json"), { force: true });
    }
    return errorResponse(error);
  }
}
