"""Run only against an isolated test instance; creates accounts and edits fixtures."""
import concurrent.futures, http.cookiejar, json, os, urllib.error, urllib.parse, urllib.request, uuid

ROOT=os.environ.get('GAOJIAN_TEST_URL','http://127.0.0.1:17836')
class Client:
 def __init__(self): self.opener=urllib.request.build_opener(urllib.request.HTTPCookieProcessor(http.cookiejar.CookieJar()))
 def request(self,path,method='GET',body=None,token=None):
  headers={'Accept':'application/json, text/event-stream'}
  if body is not None: headers['Content-Type']='application/json';body=json.dumps(body).encode()
  if token: headers['Authorization']='Bearer '+token
  request=urllib.request.Request(ROOT+path,data=body,method=method,headers=headers)
  try:
   with self.opener.open(request,timeout=90) as response: return response.status,json.loads(response.read() or b'{}')
  except urllib.error.HTTPError as error:
   try:value=json.loads(error.read())
   except Exception:value={}
   return error.code,value
 def text(self,path):
  with self.opener.open(ROOT+path,timeout=90) as response:return response.read().decode()
def must(result,status=200):
 code,value=result
 assert code==status,(code,value,status)
 return value
def rpc(client,token,name,args):
 value=must(client.request('/mcp','POST',{'jsonrpc':'2.0','id':1,'method':'tools/call','params':{'name':name,'arguments':args}},token))
 return value.get('result',{})
owner,alice,bob=Client(),Client(),Client()
must(owner.request('/api/auth/login','POST',{'username':'admin','password':'admin123'}))
for client,name in [(alice,'alice_qa'),(bob,'bob_qa')]:must(client.request('/api/auth/register','POST',{'username':name,'password':'collab-test-password'}),201)
assert must(alice.request('/api/workspaces'))['workspaces']==[]
inv=must(owner.request('/api/shares?workspace=main','POST',{'canUseAgent':True,'canViewAiContributions':True}),201)
assert (inv['canComment'],inv['canEdit'],inv['canManageFiles'])==(True,False,False)
must(alice.request('/api/shares/accept','POST',{'token':inv['token']}))
must(alice.request('/api/shares/accept','POST',{'token':inv['token']}))
must(bob.request('/api/shares/accept','POST',{'token':inv['token']}),409)
alice_agent=must(alice.request('/api/agent/settings?workspace=main'))
assert not alice_agent['hasApiKey'] and alice_agent['account'] is None
alice_agent=must(alice.request('/api/agent/settings?workspace=main','POST',{'baseUrl':'https://example.invalid/v1','apiKey':'alice-private-agent-key','model':'alice-model','models':['alice-model']}))
assert alice_agent['hasApiKey'] and 'alice-private-agent-key' not in json.dumps(alice_agent)
alice_session=must(alice.request('/api/agent/chat?workspace=main','POST',{'operation':'new','model':'alice-model'}))['id']
assert must(alice.request('/api/agent/chat?id='+alice_session+'&workspace=main'))['session']['user_id']!='1'
owner_agent=must(owner.request('/api/agent/settings?workspace=main'))
assert not owner_agent['hasApiKey'] and owner_agent['model']==''
must(owner.request('/api/agent/settings?workspace=main','POST',{'baseUrl':'https://example.invalid/v1','apiKey':'owner-private-agent-key','model':'owner-model','models':['owner-model']}))
owner_session=must(owner.request('/api/agent/chat?workspace=main','POST',{'operation':'new','model':'owner-model'}))['id']
assert alice_session not in [item['id'] for item in must(owner.request('/api/agent/chat?workspace=main'))['sessions']]
must(owner.request('/api/agent/chat?id='+alice_session+'&workspace=main'),404)
assert owner_session not in [item['id'] for item in must(alice.request('/api/agent/chat?workspace=main'))['sessions']]
must(alice.request('/api/agent/chat?id='+owner_session+'&workspace=main'),404)
assert must(alice.request('/api/agent/settings?workspace=main'))['hasApiKey']
must(bob.request('/paper/example.tex'),403)
must(bob.request('/figures/example.png'),403)
avatar='data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRfoAAAAASUVORK5CYII='
uploaded_avatar=must(alice.request('/api/auth/avatar','POST',{'data':avatar,'userId':'1'}))
assert uploaded_avatar['id']!='1' and uploaded_avatar['avatarVersion']
assert not must(owner.request('/api/auth/session'))['avatarVersion']
participants=must(owner.request('/api/participants?workspace=main'))['participants']
assert next(item for item in participants if item['id']==uploaded_avatar['id'])['avatarVersion']
with owner.opener.open(ROOT+'/api/avatar?workspace=main&id='+uploaded_avatar['id'],timeout=10) as response:
 assert response.headers['Content-Type']=='image/png' and response.read().startswith(b'\x89PNG\r\n\x1a\n')
must(bob.request('/api/avatar?workspace=main&id='+uploaded_avatar['id']),403)
must(alice.request('/api/agent/settings?workspace=main'))
must(alice.request('/api/files?workspace=main','POST',{}),403)
paper=must(owner.request('/api/state?init=1&workspace=main'))
block=next(key for key,value in paper['state']['blocks'].items() if len(value['en'])>40)
base=paper['state']['blocks'][block]['en']
edit={'id':str(uuid.uuid4()),'kind':'edit','blockId':block,'lang':'en','base':base,'value':base+' Owner QA.'}
must(alice.request('/api/action?workspace=main','POST',edit),403)
note={'id':str(uuid.uuid4()),'kind':'comment','comment':{'id':str(uuid.uuid4()),'blockId':block,'lang':'en','quote':'','body':'Test comment','actor':'Forged','origin':'ai','authorUserId':'1','createdAt':'2000-01-01'}}
result=must(alice.request('/api/action?workspace=main','POST',note))
created=next(item for item in result['state']['comments'] if item['id']==note['comment']['id'])
assert created['actor']=='alice_qa' and created['origin']=='human' and created['authorUserId']!='1'
alice_id=created['authorUserId']
token=must(alice.request('/api/auth/tokens','POST',{'name':'QA','currentPassword':'collab-test-password','workspaceId':'main'}),201)['token']
assert not must(owner.request('/api/auth/tokens'))['tokens']
bad=rpc(alice,token,'add_annotation',{'block_id':block,'language':'en','quote':'','body':'AI note','expected_revision':result['revision']})
assert bad.get('isError'),bad
bad=rpc(alice,token,'add_annotation',{'block_id':block,'language':'en','quote':'','body':'AI note','model_provider':'invented','expected_revision':result['revision']})
assert bad.get('isError'),bad
ai=rpc(alice,token,'add_annotation',{'block_id':block,'language':'en','quote':'','body':'AI note','model_provider':'Claude','expected_revision':result['revision']})
assert not ai.get('isError'),ai
result=must(owner.request('/api/state?workspace=main'))
ai_note=next(item for item in result['state']['comments'] if item['body']=='AI note')
assert ai_note['origin']=='ai' and ai_note['authorUserId']==alice_id and ai_note['modelProvider']=='Claude'
corrected=must(alice.request('/api/action?workspace=main','POST',{'id':str(uuid.uuid4()),'kind':'annotation_model','commentId':ai_note['id'],'modelProvider':'ChatGPT','expectedRevision':result['revision']}))
assert next(item for item in corrected['state']['comments'] if item['id']==ai_note['id'])['modelProvider']=='ChatGPT'
must(owner.request('/api/shares?workspace=main','PATCH',{'userId':alice_id,'canComment':True,'canEdit':True,'canManageFiles':False}))
first=must(owner.request('/api/action?workspace=main','POST',edit))
new=base+' Owner QA.'
second=must(alice.request('/api/action?workspace=main','POST',{'id':str(uuid.uuid4()),'kind':'edit','blockId':block,'lang':'en','base':new,'value':new+' Alice QA.'}))
tracking=second['state']['blocks'][block]['changeTracking']['en']
names={run['by']['username'] for run in tracking['runs'] if run.get('by')}
assert {'admin','alice_qa'}.issubset(names),names
saved=must(owner.request('/api/action?workspace=main','POST',{'id':str(uuid.uuid4()),'kind':'checkpoint','label':'QA','expectedRevision':second['revision']}))
version_id=saved['state']['checkpoint']['id']
version=must(owner.request('/api/versions?workspace=main&id='+version_id))
names={run['by']['username'] for run in version['blocks'][block]['changeTracking']['en']['runs'] if run.get('by')}
assert {'admin','alice_qa'}.issubset(names),names
source=owner.text('/api/source?workspace=main')
assert 'Owner QA.' in source and 'Alice QA.' in source
draft_a=source.replace('Owner QA.','Owner source revision.',1)
draft_b=draft_a.replace('Alice QA.','Alice source revision.',1)
must(owner.request('/api/action?workspace=main','POST',{'id':str(uuid.uuid4()),'kind':'source_draft','sourceScope':'full','base':source,'draftBase':source,'value':draft_a}))
drafted=must(alice.request('/api/action?workspace=main','POST',{'id':str(uuid.uuid4()),'kind':'source_draft','sourceScope':'full','base':source,'draftBase':draft_a,'value':draft_b}))
applied=must(owner.request('/api/action?workspace=main','POST',{'id':str(uuid.uuid4()),'kind':'source_apply','sourceScope':'full','value':draft_b,'expectedRevision':drafted['revision']}))
changed_id,changed=next((key,item) for key,item in applied['state']['blocks'].items() if 'Owner source revision.' in item['en'] and 'Alice source revision.' in item['en'])
def author_at(text,tracking,fragment,occurrence=0):
 offset=-1
 for _ in range(occurrence+1):offset=text.index(fragment,offset+1)
 position=0
 for run in tracking['runs']:
  if position<=offset<position+run['length']:return (run.get('by') or {}).get('username')
  position+=run['length']
assert author_at(changed['en'],changed['changeTracking']['en'],'source revision.',0)=='admin'
assert author_at(changed['en'],changed['changeTracking']['en'],'source revision.',1)=='alice_qa'
old=applied['state']['baseline'][changed_id]
def deleted_author(fragment):
 offset=old['en'].index(fragment)+len(fragment)-3;position=0
 for run in old['changeTracking']['en']['runs']:
  if position<=offset<position+run['length']:
   coordinate=run['from']+offset-position
   return next(((item.get('by') or {}).get('username') for item in changed['changeTracking']['en']['deleted'] if item['id']==run['id'] and item['from']<=coordinate<item['from']+item['length']),None)
  position+=run['length']
assert deleted_author('Owner QA.')=='admin'
assert deleted_author('Alice QA.')=='alice_qa'
restored=must(owner.request('/api/action?workspace=main','POST',{'id':str(uuid.uuid4()),'kind':'restore','versionId':'original','expectedRevision':applied['revision']}))
historical=must(alice.request('/api/annotation-model?workspace=main','POST',{'versionId':version_id,'commentId':ai_note['id'],'modelProvider':'Gemini','expectedRevision':restored['revision']}))
assert historical['comment']['modelProvider']=='Gemini'
version=must(owner.request('/api/versions?workspace=main&id='+version_id))
historical_note=next(item for item in version['comments'] if item['id']==ai_note['id'])
assert historical_note['modelProvider']=='Gemini' and historical_note['originalModelProvider']=='Claude'
bob_workspace=str(uuid.uuid4())
must(bob.request('/api/workspaces','POST',{'name':'Bob private','id':bob_workspace}))
must(alice.request('/api/state?workspace='+bob_workspace),403)
assert all(item['id']!=bob_workspace for item in must(owner.request('/api/workspaces'))['workspaces'])
must(owner.request('/api/shares?workspace=main','PATCH',{'userId':alice_id,'canComment':False,'canEdit':False,'canManageFiles':True}))
state=must(owner.request('/api/state?workspace=main'))
uploaded=rpc(alice,token,'write_project_file',{'path':'notes-qa.txt','content':'A harmless asset','expected_revision':state['revision']})
assert not uploaded.get('isError'),uploaded
files=must(alice.request('/api/files?workspace=main'))
attempt=rpc(alice,token,'write_project_file',{'path':files['main'],'content':paper['seed']['original']+'\n%forged','replace':True,'expected_revision':uploaded['structuredContent']['data']['revision']})
assert attempt.get('isError') and attempt['structuredContent']['data']['status']==403,attempt
must(owner.request('/api/shares?workspace=main','PATCH',{'userId':alice_id,'canComment':False,'canEdit':False,'canManageFiles':False}))
must(alice.request('/api/action?workspace=main','POST',note),403)
denied=rpc(alice,token,'add_annotation',{'block_id':block,'language':'en','quote':'','body':'Denied','model_provider':'Kimi','expected_revision':uploaded['structuredContent']['data']['revision']})
assert denied.get('isError') and denied['structuredContent']['data']['status']==403,denied
must(owner.request('/api/shares?workspace=main','PATCH',{'userId':alice_id,'canComment':True,'canEdit':True,'canManageFiles':True,'revoked':True}))
must(alice.request('/api/state?workspace=main'),403)
denied=rpc(alice,token,'read_manuscript',{})
assert denied.get('isError') and denied['structuredContent']['data']['status']==403,denied
race=must(owner.request('/api/shares?workspace=main','POST',{}),201)['token']
c,d=Client(),Client()
for client,name in [(c,'race_c'),(d,'race_d')]:must(client.request('/api/auth/register','POST',{'username':name,'password':'collab-test-password'}),201)
with concurrent.futures.ThreadPoolExecutor(max_workers=2) as pool:
 codes=sorted(pool.map(lambda client:client.request('/api/shares/accept','POST',{'token':race})[0],[c,d]))
assert codes==[200,409],codes
print('PASS: registration, private workspace, one-user invitations, concurrent binding, per-user MCP, identity, per-edit authors, version history, permissions and revocation')
