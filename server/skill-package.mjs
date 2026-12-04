import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createHash } from 'node:crypto';
import { zipSync } from 'fflate';

const root=fileURLToPath(new URL('../skills/gaojian/',import.meta.url));
const standardFiles=['SKILL.md','agents/openai.yaml','references/workflows.md','references/tools.md','references/memory.md','references/memory-rules.md','scripts/gaojian.py'];
export const skillVersion='1.6.1';

// Only these standard, paper-independent files enter the package. Never include
// the source tree's local credential/state files, manuscript data or dotfiles.
export function buildSkillArchive(serverUrl,apiKey=''){
 const url=new URL(serverUrl);
 if(!['http:','https:'].includes(url.protocol)||url.username||url.password||url.search||url.hash)throw new Error('Invalid skill server URL');
 const options={mtime:new Date('2000-01-01T00:00:00Z'),level:6},archive={},files={};
 for(const name of standardFiles){
  const bytes=fs.readFileSync(path.join(root,name));
  archive['gaojian/'+name]=[bytes,options];
  files[name]=createHash('sha256').update(bytes).digest('hex');
 }
 const manifest={name:'gaojian',version:skillVersion,files};
 archive['gaojian/manifest.json']=[Buffer.from(JSON.stringify(manifest,null,2)+'\n'),options];
 archive['gaojian/config.json']=[Buffer.from(JSON.stringify({server_url:serverUrl,api_key:apiKey},null,2)+'\n'),options];
 return zipSync(archive);
}

export function sendSkillArchive(res,serverUrl,apiKey=''){
 const bytes=buildSkillArchive(serverUrl,apiKey);
 res.writeHead(200,{'Content-Type':'application/zip','Content-Disposition':'attachment; filename="GaoJian-skill.zip"','Content-Length':bytes.length,'Cache-Control':'no-store, private'});
 res.end(bytes);
}
