import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import {createAccessToken,revokeAccessToken} from './auth.mjs';
import {getDatabase} from './database.mjs';
const [name,raw='{}']=process.argv.slice(2);
if(!name){console.error('Usage: node server/agent-cli.mjs TOOL_NAME JSON_ARGUMENTS');process.exit(2);}
let args;try{args=JSON.parse(raw);}catch{console.error('Arguments must be valid JSON');process.exit(2);}
const credential=createAccessToken('SSH temporary session',Date.now()+60000);
const client=new Client({name:'gaojian-cli',version:'3.0.0'});
try{
 await client.connect(new StreamableHTTPClientTransport(new URL('http://127.0.0.1:'+(process.env.PORT||3000)+'/mcp'),{requestInit:{headers:{Authorization:'Bearer '+credential.token}}}));
 const result=await client.callTool({name,arguments:args});
 if(result.isError)process.exitCode=1;
 console.log(JSON.stringify({jsonrpc:'2.0',id:1,result},null,2));
}finally{await client.close();revokeAccessToken(credential.id);getDatabase().close();}
