import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { issueInternalMcpToken } from './auth.mjs';

export async function connectManuscriptMcp(workspaceId, manuscriptId, signal, userId = '1', provider = '', annotationView = 3) {
  const credential = issueInternalMcpToken(workspaceId, manuscriptId, userId, provider, annotationView);
  const client = new Client({ name: 'gaojian-agent', version: '3.0.0' });
  const transport = new StreamableHTTPClientTransport(new URL('http://127.0.0.1:' + (process.env.PORT || 3000) + '/mcp?workspace=' + encodeURIComponent(workspaceId)), {
    requestInit: { headers: { Authorization: 'Bearer ' + credential.token } },
    // This is a server-local connection; never pass a manuscript credential to an outbound proxy.
    fetch: (url, init) => fetch(url, { ...init, signal: AbortSignal.any([signal, ...(init?.signal ? [init.signal] : [])]) }),
  });
  try {
    await client.connect(transport, { signal, timeout: 15000 });
    const tools = [];
    let cursor;
    do {
      const page = await client.listTools(cursor ? { cursor } : {}, { signal, timeout: 15000 });
      tools.push(...page.tools); cursor = page.nextCursor;
    } while (cursor);
    return {
      tools,
      instructions: client.getInstructions() || '',
      async call(name, args = {}) {
        signal.throwIfAborted();
        const result = await client.callTool({ name, arguments: args }, undefined, { signal, timeout: 60000 });
        let value = result.structuredContent?.data;
        if (value === undefined) {
          const text = (result.content || []).filter(item => item.type === 'text').map(item => item.text).join('\n');
          try { value = JSON.parse(text); } catch { value = { text }; }
        }
        if (result.isError) throw Object.assign(new Error(value?.error || 'MCP 工具执行失败'), { status: value?.status, extra: value });
        return value;
      },
      async close() { credential.revoke(); await client.close(); },
    };
  } catch (error) { credential.revoke(); await client.close().catch(() => {}); throw error; }
}
