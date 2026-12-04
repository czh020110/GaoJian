import { defaultAppearance, validAppearance } from "../../../lib/appearance";
import { workspaceFromRequest, DEFAULT_WORKSPACE } from "../../../lib/workspaces";
import { getWorkspace, AppError } from "../../../lib/repository";
import { checkOrigin, errorResponse, json } from "../../../lib/http";
import { readPrivateSetting, writePrivateSetting } from "../../../server/agent-store.mjs";
import { sessionFromRequest } from "../../../server/auth.mjs";

export const dynamic = "force-dynamic";

export async function GET(req: Request) {
  try {
    const workspaceId = workspaceFromRequest(req);
    const userId = sessionFromRequest(req)?.userId;
    if (!userId) throw new AppError(401, "请先登录");
    getWorkspace(workspaceId);
    const key = userId === "1" ? "appearance:" + workspaceId : "appearance:" + userId + ":" + workspaceId;
    const saved = readPrivateSetting(key) ||
      (userId === "1" && workspaceId === DEFAULT_WORKSPACE ? readPrivateSetting("appearance") : null);
    return json({ appearance: validAppearance(saved) ? { ...defaultAppearance, ...saved } : defaultAppearance, configured: validAppearance(saved) });
  } catch (error) {
    return errorResponse(error);
  }
}

export async function POST(req: Request) {
  try {
    checkOrigin(req);
    const workspaceId = workspaceFromRequest(req);
    const userId = sessionFromRequest(req)?.userId;
    if (!userId) throw new AppError(401, "请先登录");
    getWorkspace(workspaceId);
    const input = await req.json();
    if (!validAppearance(input)) throw new AppError(400, "外观设置无效");
    const { theme, lightBackground, darkBackground, foreground = "auto" } = input;
    const appearance = { theme, lightBackground, darkBackground, foreground };
    writePrivateSetting(userId === "1" ? "appearance:" + workspaceId : "appearance:" + userId + ":" + workspaceId, appearance);
    return json({ appearance, configured: true });
  } catch (error) {
    return errorResponse(error);
  }
}
