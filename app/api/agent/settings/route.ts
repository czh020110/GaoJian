import {
  publicConfig,
  saveAgentConfig,
} from "../../../../server/agent-store.mjs";
import {
  startOAuth,
  disconnectOAuth,
  importOAuthCredential,
} from "../../../../server/oauth.mjs";
import { listAgentModels } from "../../../../lib/agent";
import { agentSystemPrompt } from "../../../../lib/agent-prompt";
import { json, errorResponse, checkOrigin } from "../../../../lib/http";
import { sessionFromRequest } from "../../../../server/auth.mjs";
export const dynamic = "force-dynamic";

export async function GET(req: Request) {
  try {
    const userId = sessionFromRequest(req)?.userId || "1";
    if (new URL(req.url).searchParams.has("models"))
      return json({ models: await listAgentModels(userId) });
    return json({ ...publicConfig(userId), systemPrompt: agentSystemPrompt });
  } catch (error) {
    return errorResponse(error);
  }
}

export async function POST(req: Request) {
  try {
    checkOrigin(req);
    const userId = sessionFromRequest(req)?.userId || "1";
    const input = await req.json();
    if (input.operation === "oauth-start") {
      const origin =
        req.headers.get("origin") ||
        process.env.APP_ORIGIN ||
        new URL(req.url).origin;
      return json(startOAuth(origin, userId));
    }
    if (input.operation === "oauth-disconnect") {
      disconnectOAuth(userId);
      return json(publicConfig(userId));
    }
    if (input.operation === "oauth-import")
      return json(await importOAuthCredential(input.credential, userId));
    return json(saveAgentConfig(input, userId));
  } catch (error) {
    return errorResponse(error);
  }
}
