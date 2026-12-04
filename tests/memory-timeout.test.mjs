import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdtempSync, rmSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';

const directory = mkdtempSync(join(tmpdir(), 'gaojian-memory-timeout-'));
process.env.DATA_DIR = directory;
for (const key of ['AGENT_PROXY_URL', 'HTTPS_PROXY', 'HTTP_PROXY', 'https_proxy', 'http_proxy', 'ALL_PROXY']) delete process.env[key];
const { getDatabase } = await import('../server/database.mjs');
const { saveAgentConfig } = await import('../server/agent-store.mjs');
const { queueMemorySummary, memoryStatus } = await import('../server/memory-store.mjs');
const { startMemoryWorker } = await import('../server/memory-runtime.mjs');
const db = getDatabase();
const seen = [], committedAtRequest = [];
const model = createServer(async (req, res) => {
  let body = '';
  for await (const chunk of req) body += chunk;
  const { sources } = JSON.parse(JSON.parse(body).input);
  seen.push(sources.map(source => source.comment_id));
  committedAtRequest.push(db.prepare('SELECT count(*) AS n FROM workspace_memory_sources').get().n);
  if (seen.length === 1) {
    res.writeHead(200, { 'content-type': 'text/event-stream' });
    res.write(`data: ${JSON.stringify({ type: 'response.output_text.delta', delta: '{"files":' })}\n\n`);
    return;
  }
  const result = { files: [], ignored_sources: sources.map(source => source.source_id) };
  res.setHeader('content-type', 'application/json');
  res.end(JSON.stringify({ status: 'completed', output_text: JSON.stringify(result) }));
});
let stop;
try {
  model.listen(0, '127.0.0.1');
  await once(model, 'listening');
  saveAgentConfig({ provider: 'api', protocol: 'responses', baseUrl: `http://127.0.0.1:${model.address().port}`, apiKey: 'fixture', model: 'fixture' });
  const comments = [1, 2, 3, 4].map(index => ({ id: String(index), body: 'Comment ' + index, createdAt: `2024-01-0${index}T00:00:00Z` }));
  db.prepare('INSERT INTO checkpoints(id,workspace_id,label,payload,actor,created_at) VALUES(?,?,?,?,?,?)')
    .run('timeout-version', 'main', 'Timeout fixture', JSON.stringify({ comments: comments.reverse() }), 'Test author', '2024-02-01');
  queueMemorySummary('main', '1', { version_ids: ['timeout-version'] });
  stop = startMemoryWorker(20, 400);
  const status = () => memoryStatus('main', '1').jobs.find(job => job.versionId === 'timeout-version');
  const deadline = Date.now() + 4000;
  while (status().status !== 'done' && status().status !== 'failed' && Date.now() < deadline) await delay(20);
  assert.equal(status().status, 'done', status().error);
  assert.equal(status().error, null);
  assert.deepEqual(seen, [['1', '2', '3', '4'], ['1', '2'], ['3', '4']]);
  assert.deepEqual(committedAtRequest, [0, 0, 2]);
  assert.equal(memoryStatus('main', '1').versions.find(version => version.id === 'timeout-version').pending, 0);
  console.log('A timed-out batch is retried in smaller chronological batches and marks sources only after commit.');
} finally {
  stop?.();
  await new Promise(resolve => { model.close(resolve); model.closeAllConnections(); });
  db.close();
  delete globalThis.__piMafDatabase;
  rmSync(directory, { recursive: true, force: true });
}
