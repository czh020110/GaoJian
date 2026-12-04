import {
  sessions,
  session,
  messages,
  createAgentSession,
  renameAgentSession,
  deleteAgentSession,
  restoreAgentSession,
  setSessionModel,
} from "../../../../server/agent-store.mjs";
import { agentActivity, publicAgentMessage } from "../../../../server/agent-events.mjs";
import { draftAttachments } from "../../../../server/agent-attachments.mjs";
import { workspaceFromRequest } from "../../../../lib/workspaces";
import { getDocument, getWorkspace } from "../../../../lib/repository";
import { sendAgentMessage, stopAgent } from "../../../../lib/agent";
import { json, errorResponse, checkOrigin } from "../../../../lib/http";
import { sessionFromRequest } from "../../../../server/auth.mjs";
export const dynamic = "force-dynamic";

export async function GET(req: Request) {
  try {
    const userId = sessionFromRequest(req)?.userId || "1";
    const workspaceId = workspaceFromRequest(req);
    getWorkspace(workspaceId);
    const id = new URL(req.url).searchParams.get("id");
    if (id) session(id, workspaceId, false, userId);
    const visibleMessages = id ? messages(id).map(publicAgentMessage) : [];
    return json(
      id
        ? {
            session: session(id, workspaceId, false, userId),
            activity: agentActivity(id),
            messages: visibleMessages,
            attachments: draftAttachments(id, workspaceId, userId),
            sessions: sessions(workspaceId, userId),
          }
        : { sessions: sessions(workspaceId, userId) },
    );
  } catch (error) {
    return errorResponse(error);
  }
}

export async function POST(req: Request) {
  try {
    checkOrigin(req);
    const userId = sessionFromRequest(req)?.userId || "1";
    const workspaceId = workspaceFromRequest(req);
    getWorkspace(workspaceId);
    const input = await req.json();
    if (input.operation === "new")
      return json({
        id: createAgentSession(
          (await getDocument(workspaceId)).state.manuscriptId || "initial",
          workspaceId,
          input.model || "",
          userId,
        ),
      });
    if (input.operation === "rename") return json({ session: renameAgentSession(input.sessionId, input.title, input.baseTitle, workspaceId, userId) });
    if (input.operation === "delete") { deleteAgentSession(input.sessionId, workspaceId, userId); return json({ ok: true }); }
    if (input.operation === "restore") return json({ session: restoreAgentSession(input.sessionId, workspaceId, userId) });
    if (input.operation === "model") return json({ session: setSessionModel(input.sessionId, input.model, workspaceId, userId) });
    if (input.operation === "stop") {
      session(input.sessionId, workspaceId, false, userId);
      stopAgent(input.sessionId);
      return json({ ok: true });
    }
    return json(await sendAgentMessage(input.sessionId, input.text, workspaceId, { model: input.model, attachmentIds: input.attachmentIds, userId }));
  } catch (error) {
    return errorResponse(error);
  }
}
