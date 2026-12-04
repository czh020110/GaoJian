import { createHash } from "node:crypto";
import { spawn } from "node:child_process";

const maxOutput = 48 * 1024 * 1024;
const cache = new Map<string, string>();
const pending = new Map<string, Promise<string>>();
let cacheBytes = 0, running = 0;
const waiting: (() => void)[] = [];
const fail = (status: number, message: string) => Object.assign(new Error(message), { status });

/** Render PDF drawing operators as SVG, without rasterizing the page. */
export async function renderPdfFigure(bytes: Uint8Array, page = 1): Promise<string> {
  if (!Number.isSafeInteger(page) || page < 1 || page > 10000) throw fail(400, "PDF 页码无效");
  if (!Buffer.from(bytes.subarray(0, 1024)).includes(Buffer.from("%PDF-"))) throw fail(422, "文件不是有效的 PDF");
  // File contents, rather than its name or document revision, identify a render.
  // Replacing an upload cannot reuse a previous PDF's page.
  const key = createHash("sha256").update(bytes).digest("hex") + ":" + page;
  const cached = cache.get(key);
  if (cached) { cache.delete(key); cache.set(key, cached); return cached; }
  const existing = pending.get(key);
  if (existing) return existing;
  if (waiting.length >= 32) throw fail(503, "PDF 正在加载，请稍后重试");
  const job = (async () => {
    if (running >= 2) await new Promise<void>(resolve => waiting.push(resolve));
    else running++;
    try {
      const svg = await new Promise<string>((resolve, reject) => {
        // No shell and no user-controlled paths or command options.
        const child = spawn("pdftocairo", ["-svg", "-f", String(page), "-l", String(page), "-", "-"], { stdio: ["pipe", "pipe", "ignore"] });
        const chunks: Buffer[] = [];
        let length = 0, failure: Error | undefined;
        const stop = (error: Error) => { failure = error; child.kill("SIGKILL"); };
        const timer = setTimeout(() => stop(fail(422, "PDF 页面渲染超时，请检查文件")), 25000);
        child.stdout.on("data", (chunk: Buffer) => {
          length += chunk.length;
          if (length > maxOutput) stop(fail(413, "PDF 页面过于复杂，无法在正文中加载"));
          else chunks.push(chunk);
        });
        child.on("error", () => { failure = fail(503, "PDF 渲染服务暂时不可用"); });
        child.stdin.on("error", () => {});
        child.on("close", code => {
          clearTimeout(timer);
          if (failure) return reject(failure);
          if (code !== 0) return reject(fail(422, "无法读取 PDF 页面，请检查页码、文件完整性或加密设置"));
          const svg = Buffer.concat(chunks).toString("utf8");
          if (!/<svg\s/.test(svg) || !svg.includes("</svg>")) return reject(fail(422, "PDF 未生成有效页面"));
          resolve(svg);
        });
        child.stdin.end(bytes);
      });
      const size = Buffer.byteLength(svg);
      while (cache.size && (cacheBytes + size > maxOutput || cache.size >= 24)) {
        const oldest = cache.keys().next().value!;
        cacheBytes -= Buffer.byteLength(cache.get(oldest)!);
        cache.delete(oldest);
      }
      cache.set(key, svg); cacheBytes += size;
      return svg;
    } finally {
      const next = waiting.shift();
      if (next) next(); else running--;
    }
  })();
  pending.set(key, job);
  try { return await job; } finally { pending.delete(key); }
}
