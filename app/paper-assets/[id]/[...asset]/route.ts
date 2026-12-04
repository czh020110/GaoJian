import fs from "node:fs/promises";
import path from "node:path";
import { dataDir } from "../../../../server/database.mjs";
export async function GET(
  req: Request,
  { params }: { params: Promise<{ id: string; asset: string[] }> },
) {
  const { id, asset } = await params;
  if (
    !/^[a-f0-9-]{36}$/.test(id) ||
    asset.some(
      (item) => item === ".." || item.includes("\\") || item.includes("/"),
    )
  )
    return new Response("Not found", { status: 404 });
  try {
    const content = await fs.readFile(
      asset.length === 1 && asset[0] === "manifest.json"
        ? await fs.stat(path.join(dataDir, "paper-manifests", id + ".json")).then(() => path.join(dataDir, "paper-manifests", id + ".json")).catch(() => path.join(dataDir, "papers", id, ...asset))
        : path.join(dataDir, "papers", id, ...asset),
    );
    const ext = path.extname(asset.at(-1) || "").toLowerCase();
    const types: Record<string, string> = {
      ".png": "image/png",
      ".jpg": "image/jpeg",
      ".jpeg": "image/jpeg",
      ".webp": "image/webp",
      ".gif": "image/gif",
      ".pdf": "application/pdf",
      ".json": "application/json",
    };
    return new Response(content, {
      headers: {
        "Content-Type": types[ext] || "text/plain; charset=utf-8",
        "Cache-Control": "private, max-age=3600",
      },
    });
  } catch {
    return new Response("Not found", { status: 404 });
  }
}
