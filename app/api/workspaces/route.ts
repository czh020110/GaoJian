import { AppError, createWorkspace, listWorkspaces, renameWorkspace } from "../../../lib/repository";
import { checkOrigin, errorResponse, json } from "../../../lib/http";
import { sessionFromRequest } from "../../../server/auth.mjs";
import { requireWorkspace } from "../../../server/collaboration.mjs";

export const dynamic = "force-dynamic";

export async function GET(req: Request) {
  try {
    const session = sessionFromRequest(req);
    if (!session) throw new AppError(401, "请先登录");
    return json({ workspaces: listWorkspaces(session.userId).map(workspace=>({...workspace,access:requireWorkspace(session.userId,workspace.id)})), user: { id: session.userId, username: session.username, isSystemOwner: session.userId === "1" } });
  } catch (error) {
    return errorResponse(error);
  }
}

export async function POST(req: Request) {
  try {
    checkOrigin(req);
    const session = sessionFromRequest(req);
    if (!session) throw new AppError(401, "请先登录");
    const input = await req.json();
    if (!input || typeof input !== "object" || Array.isArray(input))
      throw new AppError(400, "工作区参数格式无效");
    const workspace = createWorkspace(input.name, input.id, session.userId);
    return json({ workspace, workspaces: listWorkspaces(session.userId).map(item=>({...item,access:requireWorkspace(session.userId,item.id)})) });
  } catch (error) {
    return errorResponse(error);
  }
}

export async function PATCH(req: Request) {
  try {
    checkOrigin(req);
    const session = sessionFromRequest(req);
    if (!session) throw new AppError(401, "请先登录");
    const input = await req.json();
    if (!input || typeof input !== "object" || Array.isArray(input))
      throw new AppError(400, "工作区参数格式无效");
    requireWorkspace(session.userId, input.id, "owner");
    const workspace = renameWorkspace(input.id, input.name, input.baseName);
    return json({ workspace, workspaces: listWorkspaces(session.userId).map(item=>({...item,access:requireWorkspace(session.userId,item.id)})) });
  } catch (error) {
    return errorResponse(error);
  }
}
