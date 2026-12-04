import assert from 'node:assert/strict';
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
process.env.DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(),'manuscript-proxy-'));
const {saveAgentConfig,publicConfig} = await import('../server/agent-store.mjs');
const {remoteFetch} = await import('../server/network.mjs');
const {getDatabase} = await import('../server/database.mjs');
let proxied = 0;
const proxy = http.createServer((req,res) => {
  if (req.url.startsWith('http:')) {proxied++; assert.equal(req.headers['proxy-authorization'],'Basic ' + Buffer.from('qa:secret').toString('base64'));}
  res.end('server-proxy');
});
proxy.on('connect',(req,socket) => {
  proxied++;
  socket.write('HTTP/1.1 200 Connection Established\r\n\r\n');
  socket.once('data',() => socket.end('HTTP/1.1 200 OK\r\nContent-Length: 12\r\nConnection: close\r\n\r\nserver-proxy'));
});
await new Promise(resolve => proxy.listen(0,'127.0.0.1',resolve));
try {
  const port = proxy.address().port;
  saveAgentConfig({proxyUrl:`http://qa:secret@127.0.0.1:${port}`});
  assert(publicConfig().hasProxy);
  assert(!JSON.stringify(publicConfig()).includes('secret@'));
  const result = await remoteFetch('http://unresolvable.invalid/test',{signal:AbortSignal.timeout(5000)});
  assert.equal(await result.text(),'server-proxy');
  assert.equal(proxied,1);
  saveAgentConfig({clearProxy:true});
  assert(!publicConfig().hasProxy);
  assert.equal(await (await remoteFetch(`http://127.0.0.1:${port}/direct`)).text(),'server-proxy');
  assert.equal(proxied,1);
  process.env.AGENT_PROXY_URL = `http://qa:secret@127.0.0.1:${port}`;
  assert.equal(publicConfig().proxySource, 'server');
  assert.equal(await (await remoteFetch('http://unresolvable.invalid/env')).text(), 'server-proxy');
  assert.equal(proxied, 2);
  delete process.env.AGENT_PROXY_URL;
  process.env.HTTP_PROXY = `http://qa:secret@127.0.0.1:${port}`;
  process.env.NO_PROXY = '127.0.0.1';
  assert.equal(await (await remoteFetch('http://unresolvable.invalid/standard-env')).text(), 'server-proxy');
  assert.equal(await (await remoteFetch(`http://127.0.0.1:${port}/bypass`)).text(), 'server-proxy');
  assert.equal(proxied, 3);
  delete process.env.HTTP_PROXY;
  delete process.env.NO_PROXY;
  await assert.rejects(remoteFetch('http://127.0.0.1:1'), error => error.message.includes('服务器无法连接') && !error.message.includes('secret'));
  console.log(JSON.stringify({proxy:'passed',checks:['authenticated HTTP proxy','protected configuration','clear and direct reconnect']}));
} finally {
  proxy.closeAllConnections();
  proxy.close();
  getDatabase().close();
  fs.rmSync(process.env.DATA_DIR,{recursive:true,force:true});
}
