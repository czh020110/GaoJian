"""Run against disposable QA only. Exercises session/model/file wire behavior."""
import base64, http.cookiejar, io, json, os, threading, time, urllib.error, urllib.request, uuid, zipfile
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
BASE='http://127.0.0.1:17831'
client=urllib.request.build_opener(urllib.request.HTTPCookieProcessor(http.cookiejar.CookieJar()))
seen=[]
checks=[]
class Model(BaseHTTPRequestHandler):
    def log_message(self,*args): pass
    def send_json(self,value,status=200):
        self.send_response(status); self.send_header('Content-Type','application/json'); self.end_headers()
        try: self.wfile.write(json.dumps(value).encode())
        except (BrokenPipeError,ConnectionResetError): pass
    def do_GET(self): self.send_json({'data':[{'id':'qa-vision'},{'id':'qa-alternate'},{'id':'qa-title'}]})
    def do_POST(self):
        data=json.loads(self.rfile.read(int(self.headers['Content-Length']))); seen.append(data)
        if 'tools' not in data:
            time.sleep(.8)
            self.send_json({'output_text':'附件与会话核验','choices':[{'message':{'content':'附件与会话核验'}}]});return
        if data['model']=='qa-slow': time.sleep(2)
        text='已读取附件，可以继续修改文稿。'
        if self.path.endswith('/chat/completions'):
            self.send_json({'choices':[{'finish_reason':'stop','message':{'role':'assistant','content':text}}]})
        else: self.send_json({'status':'completed','output':[{'type':'message','role':'assistant','content':[{'type':'output_text','text':text}]}]})

def request(path,value=None,raw=None,headers=None,method=None):
    data=raw if raw is not None else json.dumps(value).encode() if value is not None else None
    req=urllib.request.Request(BASE+path,data=data,headers={'Content-Type':'application/json',**(headers or {})},method=method)
    try:
        with client.open(req,timeout=35) as r:
            b=r.read();return r.status,json.loads(b) if r.headers.get('Content-Type','').startswith('application/json') else b
    except urllib.error.HTTPError as e:
        b=e.read()
        try:b=json.loads(b)
        except ValueError:pass
        return e.code,b

def ok(path,value=None,**kw):
    code,result=request(path,value,**kw); assert code==200,(code,result);return result

def chat(operation,**kw): return ok('/api/agent/chat',{'operation':operation,**kw})
def new(model='qa-vision'):return chat('new',model=model)['id']
def read(sid):return ok('/api/agent/chat?id='+sid)
def wait(sid):
    for _ in range(100):
        v=read(sid)
        if not v['session']['run_id']:
            assert not any(m['role']=='error' for m in v['messages']),v
            return v
        time.sleep(.1)
    raise AssertionError('timeout')
def upload(sid,name,data,workspace='main'):
    boundary='qa-'+uuid.uuid4().hex
    body=(f'--{boundary}\r\nContent-Disposition: form-data; name="sessionId"\r\n\r\n{sid}\r\n--{boundary}\r\nContent-Disposition: form-data; name="file"; filename="{name}"\r\nContent-Type: application/octet-stream\r\n\r\n').encode()+data+f'\r\n--{boundary}--\r\n'.encode()
    return request('/api/agent/attachments?workspace='+workspace,raw=body,headers={'Content-Type':'multipart/form-data; boundary='+boundary})
def file(sid,name,data):
    code,result=upload(sid,name,data);assert code==200,(code,result);return result['attachment']

def run():
    ok('/api/auth/login',{'username':'admin','password':'admin123'})
    config={'provider':'api','baseUrl':'http://host.docker.internal:17832/v1','apiKey':'qa-secret-key','protocol':'responses','model':'qa-vision','models':['qa-vision','qa-alternate'],'titleModel':'qa-title','clearProxy':True}
    ok('/api/agent/settings',config)
    visible=ok('/api/agent/settings'); assert visible['titleModel']=='qa-title' and visible['models']==config['models'] and 'qa-secret-key' not in json.dumps(visible)
    assert len(ok('/api/agent/settings?models=1')['models'])==3
    assert request('/api/agent/settings',{'models':['bad\nmodel']})[0]==400
    checks.append('saved model catalog, title model, protected secrets and model validation')
    sid=new(); chat('model',sessionId=sid,model='qa-alternate');assert read(sid)['session']['model']=='qa-alternate'
    png=base64.b64decode('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aN1cAAAAASUVORK5CYII=')
    image=file(sid,'figure.png',png); text=file(sid,'method.tex',b'\\section{Evidence} attachment-unique-token')
    pdf=file(sid,'review.pdf',b'%PDF-1.4\n1 0 obj\n<<>>\nendobj\n%%EOF')
    office=io.BytesIO()
    with zipfile.ZipFile(office,'w') as z:z.writestr('[Content_Types].xml','<Types/>')
    document=file(sid,'notes.docx',office.getvalue())
    archive=io.BytesIO()
    with zipfile.ZipFile(archive,'w') as z:
        z.writestr('../main.tex','ZIP-text-evidence')
        z.writestr('figure.bin',b'ignored')
    zipped=file(sid,'sources.zip',archive.getvalue())
    files=[image,text,pdf,document,zipped]
    assert len(read(sid)['attachments'])==5
    assert ok('/api/agent/attachments?id='+image['id'])==png
    assert upload(sid,'invalid.png',b'not-png')[0]==400
    assert upload(sid,'script.exe',b'exe')[0]==400
    removable=file(sid,'discard.txt',b'discard')
    ok('/api/agent/attachments',{'id':removable['id']},method='DELETE')
    assert request('/api/agent/attachments?id='+removable['id'])[0]==404
    checks.append('authenticated upload/download, file classification, draft restore and removal')
    other=new();assert request('/api/agent/chat',{'sessionId':other,'text':'cross session','attachmentIds':[image['id']]})[0]==409
    workspace=ok('/api/workspaces',{'id':str(uuid.uuid4()),'name':'Attachment isolation QA'})
    wid=workspace.get('workspace',workspace).get('id') or workspace.get('id')
    assert wid,workspace
    assert request('/api/agent/attachments?id='+image['id']+'&workspace='+wid)[0]==404
    assert request('/api/agent/chat?workspace='+wid,{'operation':'delete','sessionId':sid})[0]==404
    checks.append('attachments and session mutations are isolated by session and workspace')
    chat('send',sessionId=sid,text='',model='qa-alternate',attachmentIds=[f['id'] for f in files])
    v=wait(sid); assert v['messages'][0]['text']=='' and len(v['messages'][0]['attachments'])==5 and not v['attachments']
    body=next(b for b in seen if b.get('tools') and b['model']=='qa-alternate');parts=body['input'][-1]['content']
    assert any(p['type']=='input_image' and p['image_url'].startswith('data:image/png;base64,') for p in parts)
    assert sum(p['type']=='input_file' for p in parts)==2
    assert any('attachment-unique-token' in p.get('text','') for p in parts)
    assert any('ZIP-text-evidence' in p.get('text','') for p in parts)
    assert any(b['model']=='qa-title' and 'tools' not in b for b in seen)
    assert request('/api/agent/attachments',{'id':image['id']},method='DELETE')[0]==409
    assert request('/api/agent/chat',{'sessionId':sid,'text':'duplicate','attachmentIds':[image['id']]})[0]==409
    checks.append('Responses multimodal wire content, attachment-only send, model override and one-time claim')
    base=read(sid)['session']['title']; chat('rename',sessionId=sid,title='人工保留名称',baseTitle=base)
    time.sleep(1)
    assert read(sid)['session']['title']=='人工保留名称'
    assert request('/api/agent/chat',{'operation':'rename','sessionId':sid,'title':'conflict','baseTitle':'stale title'})[0]==409
    chat('delete',sessionId=sid)
    assert request('/api/agent/chat?id='+sid)[0]==404
    assert request('/api/agent/attachments?id='+image['id'])[0]==404
    assert sid not in [s['id'] for s in ok('/api/agent/chat')['sessions']]
    chat('restore',sessionId=sid)
    assert read(sid)['session']['title']=='人工保留名称' and len(read(sid)['messages'])==2
    assert ok('/api/agent/attachments?id='+image['id'])==png
    checks.append('manual title wins over generation, stale rename conflict, reversible deletion preserves messages/files')
    ok('/api/agent/settings',{'protocol':'chat-completions'})
    cs=new(); cfiles=[file(cs,'figure.png',png),file(cs,'review.pdf',b'%PDF-1.4 test'),file(cs,'notes.txt',b'chat-file-evidence')]
    chat('send',sessionId=cs,text='检查附件',attachmentIds=[f['id'] for f in cfiles]);wait(cs)
    parts=next(b for b in seen if b.get('messages') and b.get('tools'))['messages'][-1]['content']
    assert any(p['type']=='image_url' for p in parts) and any(p['type']=='file' for p in parts) and any('chat-file-evidence' in p.get('text','') for p in parts)
    unsupported=file(cs,'notes.docx',office.getvalue())
    assert request('/api/agent/chat',{'sessionId':cs,'text':'word','attachmentIds':[unsupported['id']]})[0]==400
    assert len(read(cs)['attachments'])==1 and not read(cs)['session']['run_id']
    checks.append('Chat Completions image/PDF/text wire format, unsupported document fails without consuming draft')
    ok('/api/agent/settings',{'protocol':'responses'})
    slow=new('qa-slow');chat('send',sessionId=slow,text='slow')
    assert request('/api/agent/chat',{'operation':'model','sessionId':slow,'model':'qa-vision'})[0]==409
    assert request('/api/agent/chat',{'operation':'delete','sessionId':slow})[0]==409
    assert request('/api/agent/chat',{'sessionId':slow,'text':'concurrent'})[0]==409
    wait(slow);time.sleep(1)
    assert read(slow)['session']['title']=='附件与会话核验'
    checks.append('running conversation protection and generated title persistence')
    limited=new()
    for i in range(8):file(limited,str(i)+'.txt',b'limit')
    assert upload(limited,'ninth.txt',b'limit')[0]==413
    assert upload(new(),'large.txt',b'a'*(20*1024*1024+1))[0]==413
    assert upload(new(),'invalid.txt',b'\xff\x00')[0]==400
    checks.append('file count, bounded body size and UTF-8 validation')
    import subprocess
    subprocess.run(['docker','restart','gaojian-qa'],check=True,stdout=subprocess.DEVNULL)
    for _ in range(100):
        try:
            if request('/healthz')[0]==200:break
        except Exception:pass
        time.sleep(.2)
    assert read(sid)['session']['title']=='人工保留名称'
    assert ok('/api/agent/attachments?id='+image['id'])==png
    assert len(read(limited)['attachments'])==8
    assert read(sid)['session']['model']=='qa-alternate'
    assert ok('/api/agent/settings')['titleModel']=='qa-title'
    checks.append('restart preserves session names/models, message files, draft attachments and settings')
    print(json.dumps({'passed':len(checks),'checks':checks},ensure_ascii=False,indent=2),flush=True)

server=ThreadingHTTPServer(('0.0.0.0',17832),Model)
threading.Thread(target=server.serve_forever,daemon=True).start()
try:
    if '--serve' in __import__('sys').argv:
        print('QA model ready',flush=True)
        threading.Event().wait()
    else:run()
finally:server.shutdown();server.server_close()
