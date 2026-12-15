import { workspaceVisibilityKey } from "../../../lib/workspaces";
import { getDocument, getDocumentRevision, getSeed } from "../../../lib/repository";
import { json, errorResponse, workspaceRequest } from "../../../lib/http";
import { visibleDocument } from "../../../lib/workspace-visibility";
import { requireWorkspace } from "../../../server/collaboration.mjs";
export const dynamic = "force-dynamic";

type DocumentHead = { revision: number; structureId?: string; manuscriptId?: string };
const documentHeads = new Map<string, DocumentHead>();

function needsSeed(query: URLSearchParams, head: DocumentHead) {
  return query.has("init") || query.get("format") !== "3" ||
    (query.get("structure") || "") !== (head.structureId || "") ||
    query.get("manuscript") !== head.manuscriptId;
}

export async function GET(req: Request) {
  try {
    const { session, workspaceId, access } = workspaceRequest(req);
    const query = new URL(req.url).searchParams;
    const since = query.get("since");
    const sameView = (current: typeof access) =>
      query.get("visibilityKey") === workspaceVisibilityKey(current) || (current.owner && !query.has("visibilityKey"));
    const cached = documentHeads.get(workspaceId);
    if (sameView(access) && cached && since === String(cached.revision) && !needsSeed(query, cached) &&
        getDocumentRevision(workspaceId) === cached.revision)
      return json({ unchanged: true, revision: cached.revision });

    const doc = await getDocument(workspaceId);
    // Use the same normalized structure identity the client receives, including legacy documents.
    const head = { revision: doc.revision, structureId: doc.state.structureId, manuscriptId: doc.state.manuscriptId };
    documentHeads.delete(workspaceId);
    if (documentHeads.size >= 128) documentHeads.delete(documentHeads.keys().next().value!);
    documentHeads.set(workspaceId, head);
    const includeSeed = needsSeed(query, head);
    const currentAccess = requireWorkspace(session.userId, workspaceId);
    if (sameView(currentAccess) && since === String(doc.revision) && !includeSeed)
      return json({ unchanged: true, revision: doc.revision });
    return json({
      ...visibleDocument(doc, workspaceId, currentAccess),
      ...(includeSeed
        ? { seed: { ...getSeed(doc.state), formatVersion: 3 } }
        : {}),
    });
  } catch (error) {
    return errorResponse(error);
  }
}
