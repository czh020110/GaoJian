import { completeOAuth } from "../../../../../server/oauth.mjs";
import { errorResponse } from "../../../../../lib/http";
import { sessionFromRequest } from "../../../../../server/auth.mjs";
export const dynamic = "force-dynamic";
export async function GET(req: Request) {
  try {
    const url = new URL(req.url);
    const origin =
      req.headers.get("x-forwarded-proto") === "https"
        ? "https://" + req.headers.get("host")
        : process.env.APP_ORIGIN || url.origin;
    const account = await completeOAuth(origin + url.pathname + url.search, sessionFromRequest(req)?.userId || null);
    return Response.redirect(account.origin + "/?agent=connected", 303);
  } catch (error) {
    return errorResponse(error);
  }
}
