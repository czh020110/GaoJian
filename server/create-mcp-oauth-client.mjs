// Run inside the app container. Prints new credentials once; stores only the secret hash.
import { createOAuthClient } from './mcp-oauth-store.mjs';
const args = process.argv.slice(2), redirects = [];
let name = 'Gemini', google = false;
for (let i = 0; i < args.length; i++) {
  if (args[i] === '--google') google = true;
  else if (args[i] === '--name' && args[i + 1]) name = args[++i];
  else if (args[i] === '--redirect-uri' && args[i + 1]) redirects.push(args[++i]);
  else throw new Error('Usage: node server/create-mcp-oauth-client.mjs --name Gemini --google | --redirect-uri https://client.example/callback');
}
console.log(JSON.stringify(createOAuthClient({ name, google, redirectUris: redirects }), null, 2));
