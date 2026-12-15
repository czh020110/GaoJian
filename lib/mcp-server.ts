import { Server } from '@modelcontextprotocol/sdk/server/index.js';
import { WebStandardStreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js';
import { CallToolRequestSchema, ListToolsRequestSchema, ListPromptsRequestSchema, GetPromptRequestSchema } from '@modelcontextprotocol/sdk/types.js';
import { bearerFromRequest, sessionFromRequest } from '../server/auth.mjs';
import { manuscriptTools, invokeManuscriptTool } from './manuscript-tools';
import { getDocument, getWorkspace, AppError } from './repository';
import { agentSystemPrompt } from './agent-prompt';
import { ProjectFileError } from './project-files';
import { resolveWorkspaceIdentifier } from '../server/database.mjs';
import { mcpAuthChallenge } from '../server/mcp-oauth-store.mjs';
import { agentAnnotationView, requireWorkspace } from '../server/collaboration.mjs';

export async function handleMcpRequest(req: Request) {
  const authorization = req.headers.get('authorization');
  const principal: any = bearerFromRequest(req);
  const browserSession: any = sessionFromRequest(req);
  // A bad explicit token must never fall back to a browser cookie.
  if ((authorization && !principal) || (!principal && !browserSession))
    return Response.json({ error: '请使用 OAuth 登录授权或提供有效的 MCP API Key' }, { status: 401, headers: { 'WWW-Authenticate': mcpAuthChallenge(req) } });
  const rawTarget = new URL(req.url).searchParams.get('workspace') || undefined;
  const target = rawTarget ? resolveWorkspaceIdentifier(rawTarget) || rawTarget : undefined;
  const allowedWorkspaceIds = principal?.workspaceIds?.length ? principal.workspaceIds : principal?.workspaceId ? [principal.workspaceId] : undefined;
  if (allowedWorkspaceIds && target && !allowedWorkspaceIds.includes(target))
    return Response.json({ error: '此密钥不能访问该工作区' }, { status: 403 });
  const workspaceId = principal?.workspaceId || target;
  function checkAgentView() {
    if (!principal?.internal) return;
    const access = requireWorkspace(principal.userId, workspaceId, 'agent');
    if (agentAnnotationView(access) !== principal.annotationView)
      throw new AppError(403, '工作区可见权限已更新，请新建 Agent 会话');
    return access;
  }
  let agentAccess;
  try {
    if (workspaceId) getWorkspace(workspaceId);
    agentAccess = checkAgentView();
  } catch (error) {
    return Response.json({ error: (error as Error).message }, { status: (error as AppError).status || 404 });
  }
  if (req.method !== 'POST') return new Response(null, { status: 405, headers: { Allow: 'POST' } });
  const identity = principal || browserSession;
  const actor = 'AI · ' + identity.username;
  const tools = manuscriptTools.filter(tool => !principal?.internal ||
    (!['update_paragraph', 'list_workspaces'].includes(tool.name) &&
      (agentAccess?.canViewMemory || !tool.name.endsWith('_workspace_memory'))));
  const server = new Server({ name: 'gaojian', version: '3.6.1' }, {
    capabilities: { tools: {}, prompts: {} },
    instructions: agentSystemPrompt + (workspaceId ? '\n此 MCP 连接绑定工作区 ' + workspaceId + '。' : '\n外部连接先用 list_workspaces 选择工作区，之后每次调用显式指定 workspace_id。'),
  });
  server.setRequestHandler(ListToolsRequestSchema, async () => ({ tools: tools as any }));
  server.setRequestHandler(ListPromptsRequestSchema, async () => ({ prompts: [{ name: 'collaborate', title: '论文协作', description: '英文主稿、精确补丁、批注与历史版本的协作规则' }] }));
  server.setRequestHandler(GetPromptRequestSchema, async request => {
    if (request.params.name !== 'collaborate') throw new Error('提示词不存在');
    return { messages: [{ role: 'user' as const, content: { type: 'text' as const, text: agentSystemPrompt } }] };
  });
  server.setRequestHandler(CallToolRequestSchema, async request => {
    try {
      if (!tools.some(tool => tool.name === request.params.name)) throw new AppError(400, '未提供此工具');
      if (principal?.internal && (await getDocument(workspaceId)).state.manuscriptId !== principal.manuscriptId)
        throw new AppError(409, '工作区已切换论文，请为新论文新建会话');
      checkAgentView();
      const args = { ...request.params.arguments };
      const needsAnnotationProvider = request.params.name === 'add_annotation_reply' || request.params.name === 'resolve_annotation' || (request.params.name === 'update_annotation' && args.status === 'completed');
      if (needsAnnotationProvider && principal?.internal && identity.provider && args.model_provider === undefined)
        args.model_provider = identity.provider;
      const value = await invokeManuscriptTool(request.params.name, args, actor, workspaceId, { userId: identity.userId, username: identity.username, origin: 'ai', ...(identity.provider ? { provider: identity.provider } : {}), ...(allowedWorkspaceIds ? { allowedWorkspaceIds } : {}) });
      checkAgentView();
      const text = request.params.name === 'read_workspace_memory' ? ((value as any).content ?? (value as any).index) || '当前工作区暂无主题记忆。' : JSON.stringify(value);
      return { content: [{ type: 'text' as const, text }], structuredContent: { data: value } };
    } catch (error) {
      const status = (error as {status?:number}).status;
      const value = { error: (error as Error).message, ...(status ? { status, ...(error instanceof AppError ? error.extra as object : {}) } : {}) };
      return { isError: true, content: [{ type: 'text' as const, text: JSON.stringify(value) }], structuredContent: { data: value } };
    }
  });
  const transport = new WebStandardStreamableHTTPServerTransport({ sessionIdGenerator: undefined, enableJsonResponse: true });
  try {
    await server.connect(transport);
    const response = await transport.handleRequest(req);
    response.headers.set('Cache-Control', 'no-store');
    return response;
  } finally { await server.close(); }
}
