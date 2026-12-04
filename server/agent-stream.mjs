import { session, messages } from './agent-store.mjs';
import { agentActivity, publicAgentMessage, subscribeAgentEvents } from './agent-events.mjs';
import { sessionFromRequest } from './auth.mjs';
import { workspaceAccess } from './collaboration.mjs';

export function openAgentStream(req, res) {
  const url = new URL(req.url, 'http://localhost');
  const id = url.searchParams.get('id'), workspace = url.searchParams.get('workspace') || 'main';
  const principal=sessionFromRequest(req);
  if(!principal||!workspaceAccess(principal.userId,workspace)){res.writeHead(403);res.end();return;}
  const current = session(id, workspace, false, principal.userId);
  res.writeHead(200, {
    'Content-Type': 'text/event-stream; charset=utf-8',
    'Cache-Control': 'no-cache, no-transform',
    'X-Accel-Buffering': 'no',
    Connection: 'keep-alive',
  });
  res.flushHeaders();
  let closed = false;
  const send = event => {
    if (closed) return;
    const principal=sessionFromRequest(req);
    if(!principal||principal.userId!==current.user_id||!workspaceAccess(principal.userId,workspace)){res.end();return;}
    // A slow viewer reconnects to a persisted snapshot instead of growing memory.
    if (res.writableLength > 1024 * 1024) { res.destroy(); return; }
    res.write('data: ' + JSON.stringify(event) + '\n\n');
  };
  const unsubscribe = subscribeAgentEvents(id, event => {
    if (event.type === 'session' && event.session.deleted_at) { res.end(); return; }
    send(event);
  });
  // Subscribe and snapshot synchronously so no persisted update can fall between them.
  send({ type: 'snapshot', session: current, messages: messages(id).map(publicAgentMessage), activity: agentActivity(id) });
  const heartbeat = setInterval(() => {
    const principal=sessionFromRequest(req);
    if (!principal || principal.userId!==current.user_id || !workspaceAccess(principal.userId,workspace)) { res.end(); return; }
    if (res.writableLength > 1024 * 1024) { res.destroy(); return; }
    res.write(': keepalive\n\n');
  }, 15000);
  heartbeat.unref();
  res.on('close', () => { closed = true; clearInterval(heartbeat); unsubscribe(); });
}
