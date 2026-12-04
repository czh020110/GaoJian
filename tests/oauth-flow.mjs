import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {generateKeyPairSync,sign} from 'node:crypto';
import {MockAgent,getGlobalDispatcher,setGlobalDispatcher} from 'undici';

const originalDispatcher=getGlobalDispatcher();
const proxyVariables=['AGENT_PROXY_URL','HTTP_PROXY','HTTPS_PROXY','http_proxy','https_proxy','NO_PROXY','no_proxy'];
const originalProxyVariables=Object.fromEntries(proxyVariables.map(key=>[key,process.env[key]]));
for(const key of proxyVariables)delete process.env[key];
const mockAgent=new MockAgent();mockAgent.disableNetConnect();setGlobalDispatcher(mockAgent);

process.env.DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(),'manuscript-oauth-'));
const store = await import('../server/agent-store.mjs');
const oauth = await import('../server/oauth.mjs');
const {getDatabase} = await import('../server/database.mjs');
const {privateKey,publicKey} = generateKeyPairSync('rsa',{modulusLength:2048});
const jwk = {...publicKey.export({format:'jwk'}),kid:'qa-key',alg:'RS256',use:'sig'};
let nonce = '';
let grantScope = 'openid profile email offline_access resource.invoke chatgpt.tokens.use.direct';
let refreshes = 0;

function idToken(extra={}) {
  const head = Buffer.from(JSON.stringify({alg:'RS256',kid:'qa-key'})).toString('base64url');
  const body = Buffer.from(JSON.stringify({iss:'https://auth.openai.com',aud:'oaiapp_qa',sub:'qa-subject',email:'qa@example.test',exp:Math.floor(Date.now()/1000)+3600,nonce,...extra})).toString('base64url');
  return head + '.' + body + '.' + sign('sha256',Buffer.from(head + '.' + body),privateKey).toString('base64url');
}

const authPool=mockAgent.get('https://auth.openai.com');
authPool.intercept({path:'/.well-known/openid-configuration'}).reply(200,{issuer:'https://auth.openai.com',jwks_uri:'https://auth.openai.com/qa-jwks'}).persist();
authPool.intercept({path:'/qa-jwks'}).reply(200,{keys:[jwk]}).persist();
authPool.intercept({path:'/api/accounts/oauth/token',method:'POST'}).reply(200,({body})=>{
  const form = new URLSearchParams(body);
  assert.equal(form.get('client_id'),'oaiapp_qa');
  assert.equal(form.get('resource'),'https://api.openai.com/v1');
  if (form.get('grant_type') === 'refresh_token') refreshes++;
  return {id_token:idToken(),access_token:'qa-access-' + refreshes,refresh_token:'qa-refresh-' + refreshes,expires_in:3600,scope:grantScope};
}).persist();

try {
  store.saveAgentConfig({provider:'chatgpt',oauthMode:'opensource'});
  const attempt = oauth.startOAuth('https://paper.example');
  const authorize = new URL(attempt.url);
  assert.equal(authorize.origin,'https://auth.openai.com');
  assert.equal(authorize.searchParams.get('client_id'),'dynamic_agent_client');
  assert.equal(authorize.searchParams.get('redirect_uri'),'http://127.0.0.1:1455/auth/callback');
  assert.equal(authorize.searchParams.get('code_challenge_method'),'S256');
  assert(authorize.searchParams.get('ext_agent_host_id').startsWith('urn:uuid:'));
  nonce = authorize.searchParams.get('nonce');
  const callback = new URL(attempt.redirectUri);
  callback.searchParams.set('state',authorize.searchParams.get('state'));
  callback.searchParams.set('client_id','oaiapp_qa');
  callback.searchParams.set('code','qa-code');
  await oauth.completeOAuth(callback.toString());
  assert.equal(store.publicConfig().account.email,'qa@example.test');
  assert.equal(store.publicConfig().account.planEnabled,true);
  assert.equal(await oauth.chatGPTAccessToken(),'qa-access-0');
  const encrypted = getDatabase().prepare('SELECT payload FROM agent_settings WHERE id=?').get('chatgpt-account').payload;
  assert(!encrypted.includes('qa-access') && !encrypted.includes('qa-refresh'));
  await assert.rejects(() => oauth.completeOAuth(callback.toString()),/state/);

  const credential = store.readPrivateSetting('chatgpt-account');
  const host = store.readPrivateSetting('host-id');
  store.writePrivateSetting('chatgpt-account',{...credential,expires_at:0});
  const peer = await import('../server/oauth.mjs?second-instance');
  const tokens = await Promise.all([oauth.chatGPTAccessToken(),peer.chatGPTAccessToken()]);
  assert.deepEqual(tokens,['qa-access-1','qa-access-1']);
  assert.equal(refreshes,1);
  assert.equal(store.readPrivateSetting('chatgpt-account').refresh_token,'qa-refresh-1');
  const again = new URL(oauth.startOAuth('https://paper.example').url);
  assert.equal(again.searchParams.get('client_id'),'oaiapp_qa');
  assert.equal(again.searchParams.get('ext_agent_host_id'),host);

  await assert.rejects(() => oauth.importOAuthCredential({...credential,id_token:idToken({aud:'wrong-client'})}),/校验/);
  await assert.rejects(() => oauth.importOAuthCredential({...credential,id_token:idToken({exp:1})}),/校验/);
  await assert.rejects(() => oauth.importOAuthCredential({...credential,scopes:['openid'],id_token:idToken()}),/权限/);
  store.saveAgentConfig({provider:'chatgpt',oauthMode:'opensource'},'u_alice');
  assert.equal(store.publicConfig('u_alice').account,null);
  const aliceAttempt=oauth.startOAuth('https://paper.example','u_alice');
  const aliceAuthorize=new URL(aliceAttempt.url);
  nonce=aliceAuthorize.searchParams.get('nonce');
  const aliceCallback=new URL(aliceAttempt.redirectUri);
  aliceCallback.searchParams.set('state',aliceAuthorize.searchParams.get('state'));
  aliceCallback.searchParams.set('client_id','oaiapp_qa');
  aliceCallback.searchParams.set('code','qa-alice-code');
  await oauth.completeOAuth(aliceCallback.toString());
  assert.equal(store.publicConfig('u_alice').account.email,'qa@example.test');
  assert.equal(store.publicConfig('1').account.email,'qa@example.test');
  assert.notEqual(store.readPrivateSetting('host-id','u_alice'),host);
  oauth.disconnectOAuth();
  assert.equal(store.publicConfig().account,null);
  store.saveAgentConfig({oauthMode:'registered',clientId:'oaiapp_qa',clientSecret:'qa-client-secret',redirectUri:'https://paper.example/api/agent/oauth/callback'});
  const registered = oauth.startOAuth('https://paper.example');
  const registration = new URL(registered.url);
  nonce = registration.searchParams.get('nonce');
  const returned = new URL(registered.redirectUri);
  returned.searchParams.set('state',registration.searchParams.get('state'));
  returned.searchParams.set('code','qa-registered-code');
  await oauth.completeOAuth(returned.toString());
  assert.equal(store.publicConfig().hasClientSecret,true);
  assert(!JSON.stringify(store.publicConfig()).includes('qa-client-secret'));
  console.log(JSON.stringify({oauth:'passed',checks:['PKCE/state/nonce','issued-client registration','signature/audience/expiry','plan scopes','encrypted storage','single-use callback','atomic single-flight refresh','stable VM host','registered website callback']}));
} finally {
  setGlobalDispatcher(originalDispatcher);
  await mockAgent.close();
  for(const [key,value] of Object.entries(originalProxyVariables))if(value===undefined)delete process.env[key];else process.env[key]=value;
  getDatabase().close();
  fs.rmSync(process.env.DATA_DIR,{recursive:true,force:true});
}
