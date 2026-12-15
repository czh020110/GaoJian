import { sessionFromRequest } from '../../../server/auth.mjs';
import { requireWorkspace } from '../../../server/collaboration.mjs';
import { memoryStatus, memoryOverview, readMemory, readMemoryReference, saveMemorySettings, queueMemorySummary, updateMemory, saveMemoryFile } from '../../../server/memory-store.mjs';
import { memoryConnection } from '../../../server/memory-runtime.mjs';
import { workspaceFromRequest } from '../../../lib/workspaces';
import { json, errorResponse, checkOrigin } from '../../../lib/http';
import { AppError } from '../../../lib/repository';
export const dynamic = 'force-dynamic';
function principal(req: Request) {
  const session = sessionFromRequest(req);
  if (!session) throw new AppError(401, '请先登录');
  const workspace = workspaceFromRequest(req);
  const access = requireWorkspace(session.userId, workspace, 'memory');
  return { session, workspace, access };
}
export async function GET(req: Request) {
  try {
    const { session, workspace, access } = principal(req);
    const query = new URL(req.url).searchParams, filename = query.get('filename'), reference = query.get('reference_id');
    if (filename !== null && reference !== null) throw new AppError(400, '文件名与引用编号不能同时传入');
    if (reference !== null) return json(readMemoryReference(workspace, session.userId, reference));
    if (filename !== null) return json(readMemory(workspace, session.userId, filename));
    if (new URL(req.url).searchParams.get('status') === '1') return json(memoryOverview(workspace, session.userId));
    return json({ ...memoryStatus(workspace, session.userId), can_configure: Boolean(access?.owner), connection: memoryConnection(session.userId) });
  } catch (error) { return errorResponse(error); }
}
export async function POST(req: Request) {
  try {
    checkOrigin(req);
    const { session, workspace } = principal(req), input = await req.json();
    if (input.operation === 'settings') return json(saveMemorySettings(workspace, session.userId, input));
    if (input.operation === 'summarize') {
      if (!memoryConnection(session.userId).ready) throw new AppError(400, '请先配置内置模型，或使用 MCP / skill 由外部 Agent 总结');
      return json(queueMemorySummary(workspace, session.userId, input));
    }
    if (input.operation === 'save') return json(saveMemoryFile(workspace, session.userId, input));
    if (input.operation === 'update') return json(updateMemory(workspace, session.userId, input));
    throw new AppError(400, '未知记忆操作');
  } catch (error) { return errorResponse(error); }
}
