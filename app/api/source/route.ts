import {workspaceFromRequest} from '../../../lib/workspaces';
import {AppError,getDocument,buildSource,getSeed,previewSourceMerge} from '../../../lib/repository';
import {chapterSource} from '../../../lib/manuscript';
import {checkOrigin,errorResponse,json} from '../../../lib/http';
import {sessionFromRequest} from '../../../server/auth.mjs';
import {requireWorkspace} from '../../../server/collaboration.mjs';
export async function GET(req:Request) {
  try {
    const url = new URL(req.url);
    const {state} = await getDocument(workspaceFromRequest(req));
    const paper = getSeed(state);
    const text = url.searchParams.has('chapter') ? chapterSource(paper,state,url.searchParams.get('chapter')!) : url.searchParams.get('file')?.endsWith('.bib') ? paper.bib : buildSource(state);
    return new Response(text,{headers:{'Content-Type':'text/plain; charset=utf-8','Cache-Control':'no-store'}});
  } catch(error) { return errorResponse(error); }
}

export async function POST(req: Request) {
  try {
    checkOrigin(req);
    const session = sessionFromRequest(req);
    if (!session) throw new AppError(401, "请先登录");
    const workspace = workspaceFromRequest(req);
    requireWorkspace(session.userId, workspace, "edit");
    const input = await req.json().catch(() => { throw new AppError(400, "LaTeX 粘贴内容格式无效"); });
    return json(previewSourceMerge(await getDocument(workspace), input?.value));
  } catch (error) {
    return errorResponse(error);
  }
}
