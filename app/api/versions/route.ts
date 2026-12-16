import {workspaceFromRequest} from '../../../lib/workspaces';
import {listVersions,listVersionSummaries,listBlockHistory,readVersion,listActivity,getSeed,renameVersion,AppError} from '../../../lib/repository';
import {json,errorResponse,checkOrigin,workspaceRequest} from '../../../lib/http';
import {sessionFromRequest} from '../../../server/auth.mjs';
import {savedComparison,type VersionChoice} from '../../../lib/version-comparison';
export async function GET(req:Request) {
  try {
    const url = new URL(req.url);
    const {workspaceId,access} = workspaceRequest(req);
    if (url.searchParams.has('block') || url.searchParams.has('paragraph')) {
      const blockId = url.searchParams.get('block') ?? url.searchParams.get('paragraph');
      const manuscriptId = url.searchParams.get('manuscript');
      if (!blockId || !manuscriptId) throw new AppError(400, '请选择区块');
      const history = await listBlockHistory(workspaceId, manuscriptId, blockId, access, req.signal);
      if (workspaceRequest(req).access.canViewAiContributions !== access.canViewAiContributions)
        throw new AppError(409, '工作区可见权限已更新，请重试');
      return json(history);
    }
    if (url.searchParams.has('activity')) return json(await listActivity(workspaceId,access));
    if (url.searchParams.has('id')) {
      const id = url.searchParams.get('id')!;
      const state = await readVersion(id,workspaceId,access);
      if (url.searchParams.get('comparison') === '1') {
        const version = (await listVersions(workspaceId,access)).find((item:VersionChoice) => item.id === id);
        if (!version) throw new AppError(404, '版本不存在于此工作区');
        return json(savedComparison(version,getSeed(state),state));
      }
      const _manuscript = getSeed(state);
      if (url.searchParams.get('review') === '1') {
        const {sourceManuscript: _sm, recentOps: _ro, ...compact} = state;
        return json({...compact,_manuscript});
      }
      return json({...state,_manuscript});
    }
    if (url.searchParams.get('summary') === '1') return json(await listVersionSummaries(workspaceId,access));
    return json(await listVersions(workspaceId,access));
  } catch(error) { return errorResponse(error); }
}
export async function PATCH(req:Request) {
  try {
    checkOrigin(req);
    const session = sessionFromRequest(req);
    if (!session) throw new AppError(401,'请先登录');
    const url = new URL(req.url), id = url.searchParams.get('id') || '';
    if (!id) throw new AppError(400,'请选择要重命名的版本');
    const body = await req.json();
    return json(await renameVersion(id, body?.label, workspaceFromRequest(req), session.userId));
  } catch(error) { return errorResponse(error); }
}
