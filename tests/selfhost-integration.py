import urllib.request,urllib.error,http.cookiejar,json,uuid,time,subprocess
from urllib.parse import urlencode
BASE='http://127.0.0.1:17831'
jar=http.cookiejar.CookieJar();opener=urllib.request.build_opener(urllib.request.HTTPCookieProcessor(jar));checks=[]
def request(path,data=None,method=None,headers=None,authenticated=True):
 r=urllib.request.Request(BASE+path,data=None if data is None else json.dumps(data).encode(),method=method,headers={'Accept':'application/json, text/event-stream','Content-Type':'application/json',**(headers or {})})
 try:
  with (opener if authenticated else urllib.request.build_opener()).open(r,timeout=30) as f:return f.status,f.read(),f.headers
 except urllib.error.HTTPError as e:return e.code,e.read(),e.headers
def read(path='/api/state?init=1'):
 c,b,h=request(path);assert c==200,(path,c,b[:120]);return json.loads(b)
def poll(doc, **overrides):
 params={'since':doc['revision'],'format':3,'structure':doc['state'].get('structureId',''),'manuscript':doc['state']['manuscriptId']}
 return read('/api/state?'+urlencode({**params,**overrides}))
def action(kind,**kw):
 c,b,h=request('/api/action',{'id':str(uuid.uuid4()),'kind':kind,**kw});assert c==200,(c,b[:200]);return json.loads(b)
def call(name,args,token):
 c,b,h=request('/mcp',{'jsonrpc':'2.0','id':1,'method':'tools/call','params':{'name':name,'arguments':args}},headers={'Authorization':'Bearer '+token},authenticated=False);assert c==200,c
 d=json.loads(b);assert not d.get('result',{}).get('isError'),d.get('result',{}).get('content');return json.loads(d['result']['content'][0]['text'])
for _ in range(60):
 try:
  if request('/healthz',authenticated=False)[0]==200:break
 except Exception:pass
 time.sleep(.5)
else:raise RuntimeError('Application did not start')
for p in ['/api/state?init=1','/api/source','/api/versions','/mcp']:
 assert request(p,authenticated=False)[0]==401,p
c,b,h=request('/paper/manifest.json',authenticated=False);assert c==200 and b'login-form' in b
checks.append('unauthenticated paper, APIs and collaboration endpoint protected')
assert request('/api/auth/login',{'username':'admin','password':'wrong'},authenticated=False)[0]==401
c,b,h=request('/api/auth/login',{'username':'admin','password':'admin123'});assert c==200
assert 'HttpOnly' in h['Set-Cookie'] and 'SameSite=Lax' in h['Set-Cookie']
checks.append('default login and protected session cookie')
d=read();original=d['seed']['original'];assert len(d['state']['blocks'])==len(d['seed']['blocks'])
assert request('/api/source')[1].decode()==original
checks.append('complete original manuscript with byte-exact source')
assert poll(d)=={'unchanged':True,'revision':d['revision']}
assert poll(d,structure='outdated')['seed']['formatVersion']==3
prior=d
base=d['state']['blocks']['b003']['zh'];d=action('edit',blockId='b003',lang='zh',base=base,value=base+' QA')
changed=poll(prior)
assert changed['revision']==d['revision'] and changed['state']['blocks']['b003']['zh']==base+' QA' and 'seed' not in changed
assert poll(changed)=={'unchanged':True,'revision':d['revision']}
checks.append('unchanged polls respect structure identity and observe revisions committed after the cached head')
assert read()['state']['blocks']['b003']['zh']==base+' QA' and request('/api/source')[1].decode()==original
assert request('/api/action',{'id':str(uuid.uuid4()),'kind':'edit','blockId':'b003','lang':'zh','base':base,'value':'conflicting'})[0]==409
assert request('/api/action',{'id':str(uuid.uuid4()),'kind':'checkpoint'},headers={'Origin':'https://foreign.example'})[0]==403
checks.append('durable Chinese edits, English isolation, conflict and origin protection')
cid=str(uuid.uuid4());d=action('comment',comment={'id':cid,'blockId':'b003','lang':'zh','quote':'QA','body':'QA annotation'})
c,b,h=request('/api/auth/tokens',{'name':'QA collaborator','currentPassword':'admin123','workspaceId':'main'});assert c==201
credential=json.loads(b);token=credential['token']
m=call('read_manuscript',{'block_ids':['b003']},token);assert m['blocks'][0]['zh']==base+' QA' and any(x['id']==cid for x in m['comments'])
en=d['state']['blocks']['b003']['en'];m=call('update_paragraph',{'block_id':'b003','language':'en','base_text':en,'new_text':en+' QA','expected_revision':m['revision']},token)
assert en+' QA' in request('/api/source')[1].decode()
m=call('resolve_annotation',{'comment_id':cid,'resolution':'QA complete','model_provider':'ChatGPT','expected_revision':m['revision']},token)
assert next(x for x in read()['state']['comments'] if x['id']==cid)['resolvedAt']
checks.append('AI reads live annotations, updates exact LaTeX and resolves comments')
d=action('checkpoint',label='QA checkpoint',expectedRevision=read()['revision']);vid=d['state']['checkpoint']['id'];assert d['state']['baseline']==d['state']['blocks']
d=action('edit',blockId='b003',lang='zh',base=base+' QA',value=base+' later')
d=action('restore',versionId=vid,expectedRevision=d['revision']);assert d['state']['blocks']['b003']['zh']==base+' QA'
assert any('恢复前' in x['label'] for x in read('/api/versions'))
checks.append('checkpoint baseline and restore with automatic backup')
old_cookie='; '.join(c.name+'='+c.value for c in jar)
assert request('/api/auth/account',{'username':'qaadmin','currentPassword':'wrong','newPassword':'QA-Only-456789'})[0]==403
assert request('/api/auth/account',{'username':'qaadmin','currentPassword':'admin123','newPassword':'QA-Only-456789'})[0]==200
assert request('/api/state',headers={'Cookie':old_cookie},authenticated=False)[0]==401
assert request('/api/auth/login',{'username':'admin','password':'admin123'},authenticated=False)[0]==401
assert request('/api/auth/login',{'username':'qaadmin','password':'QA-Only-456789'})[0]==200
checks.append('username and password change invalidates older sessions')
c,b,h=request('/api/auth/login',{'username':'qaadmin','password':'QA-Only-456789'},headers={'X-Forwarded-Proto':'https','X-Forwarded-Host':'paper.example','Origin':'https://paper.example'},authenticated=False)
assert c==200 and '; Secure' in h['Set-Cookie']
cookie=h['Set-Cookie'].split(';')[0]
c,b,h=request('/api/action',{'id':str(uuid.uuid4()),'kind':'align','blockId':'b003'},headers={'Cookie':cookie,'X-Forwarded-Proto':'https','X-Forwarded-Host':'paper.example','Origin':'https://paper.example'},authenticated=False)
assert c==200,(c,b[:160])
checks.append('HTTPS reverse-proxy cookies and write-origin handling')
appearance={'theme':'dark','lightBackground':'white','darkBackground':'slate','foreground':'cool'}
assert request('/api/preferences',appearance)[0]==200
before=read();subprocess.run(['docker','restart','gaojian-qa'],check=True,capture_output=True)
for _ in range(60):
 try:
  if request('/healthz',authenticated=False)[0]==200:break
 except Exception:pass
 time.sleep(.5)
after=read();assert after['state']==before['state'] and after['revision']==before['revision']
assert read('/api/auth/session')['username']=='qaadmin'
assert read('/api/preferences')['appearance']==appearance
checks.append('container restart preserves manuscript, versions, account, session and appearance settings')
r=subprocess.run(['docker','exec','gaojian-qa','node','server/agent-cli.mjs','read_manuscript','{"workspace_id":"main"}'],capture_output=True,text=True);assert r.returncode==0,r.stderr
assert not json.loads(r.stdout)['result'].get('isError')
r=subprocess.run(['docker','exec','gaojian-qa','node','server/backup.mjs'],capture_output=True,text=True);assert r.returncode==0,r.stderr
checks.append('SSH collaboration CLI and consistent SQLite backup')
assert request('/api/auth/tokens',{'id':credential['id']},method='DELETE')[0]==200
assert request('/mcp',{'jsonrpc':'2.0','id':1,'method':'tools/list'},headers={'Authorization':'Bearer '+token},authenticated=False)[0]==401
assert request('/api/auth/logout',{},method='POST')[0]==200
assert request('/api/state')[0]==401
checks.append('token revocation and logout take effect immediately')
for _ in range(12):code,_,_=request('/api/auth/login',{'username':'qaadmin','password':'bad'},authenticated=False)
assert code==429
checks.append('repeated failed login throttling')
print(json.dumps({'passed':len(checks),'checks':checks},ensure_ascii=False,indent=2))
