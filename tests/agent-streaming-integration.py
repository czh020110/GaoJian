"""Run only against the disposable gaojian-qa service on Shanghai."""
import http.cookiejar, json, threading, time, urllib.request, urllib.error, uuid, sys
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
BASE='http://127.0.0.1:17831'
client=urllib.request.build_opener(urllib.request.HTTPCookieProcessor(http.cookiejar.CookieJar()))
checks=[]
final_text='逐步输出，保留进度。'
reply_summary='已保留回复进度。'
summary_requests=[]
release_summary=threading.Event()
release_summary.set()
class Model(BaseHTTPRequestHandler):
    def log_message(self,*args): pass
    def do_POST(self):
        data=json.loads(self.rfile.read(int(self.headers['Content-Length'])))
        chat=self.path.endswith('/chat/completions')
        if not data.get('tools'):
            instructions=data['messages'][0]['content'] if chat else data['instructions']
            summarizing='概括最终结果' in instructions
            if summarizing:
                summary_requests.append(data)
                release_summary.wait(5)
            text=reply_summary+'\n第二句话应被省略。' if summarizing else '流式回复核验'
            self.send_response(200);self.send_header('Content-Type','application/json');self.end_headers()
            self.wfile.write(json.dumps({'output_text':text,'choices':[{'message':{'content':text}}]}).encode());return
        assert data['stream'] is True
        self.send_response(200);self.send_header('Content-Type','text/event-stream');self.end_headers()
        def emit(value):
            self.wfile.write(('data: '+json.dumps(value,ensure_ascii=False)+'\r\n\r\n').encode());self.wfile.flush()
        model=data['model']; ui=model=='qa-ui'
        def delta(value,finish=None):return {'choices':[{'index':0,'delta':value,'finish_reason':finish}]}
        try:
            time.sleep(.2)
            if model not in ['qa-plain','qa-interrupt']:
                emit(delta({'reasoning_content':'PRIVATE_REASONING_QA'}) if chat else {'type':'response.output_item.added','item':{'id':'reason-1','type':'reasoning'}})
                time.sleep(10 if ui else .5)
                if not chat:emit({'type':'response.output_item.done','item':{'id':'reason-1','type':'reasoning'}})
            if model=='qa-tools':
                tool_count=sum(m.get('role')=='tool' for m in data.get('messages',[]))
                if tool_count==0:
                    emit(delta({'content':'先检查文稿。'}))
                    emit(delta({'tool_calls':[{'index':0,'id':'qa_call','function':{'name':'read_','arguments':'{"block_'}}]}));time.sleep(.15)
                    emit(delta({'tool_calls':[{'index':0,'function':{'name':'manuscript','arguments':'ids":["b004"]}'}}]}));emit(delta({},'tool_calls'));return
                if tool_count==1:
                    emit(delta({'tool_calls':[{'index':0,'id':'qa_versions','function':{'name':'list_versions','arguments':'{}'}}]}))
                    emit(delta({},'tool_calls'));return
            words=list('回复会随着模型输出逐步出现，思考结束后显示正文。') if ui else ['逐步','输出','，','保留','进度','。']
            text=''
            for word in words:
                text+=word
                emit(delta({'content':word}) if chat else {'type':'response.output_text.delta','delta':word})
                time.sleep(.35 if ui else .12)
                if model=='qa-interrupt':return
            if chat:emit(delta({},'stop'))
            else:emit({'type':'response.completed','response':{'status':'completed','output':[{'type':'message','role':'assistant','content':[{'type':'output_text','text':text}]}]}})
        except (BrokenPipeError,ConnectionResetError):pass

def request(path,value=None,opener=client):
    req=urllib.request.Request(BASE+path,data=json.dumps(value).encode() if value is not None else None,headers={'Content-Type':'application/json'})
    try:
        with opener.open(req,timeout=20) as r:return r.status,json.load(r)
    except urllib.error.HTTPError as e:return e.code,json.load(e)
def ok(path,value=None):
    code,value=request(path,value);assert code==200,(code,value);return value
def operation(action,**kw):return ok('/api/agent/chat',{'operation':action,**kw})
def new(model):return operation('new',model=model)['id']
def read(sid):return ok('/api/agent/chat?id='+sid)
class Watch:
    def __init__(self,sid):
        self.events=[];self.ready=threading.Event();self.stop=False;self.sid=sid
        threading.Thread(target=self.run,daemon=True).start()
        assert self.ready.wait(5),'no stream snapshot'
    def run(self):
        with client.open(BASE+'/api/agent/events?id='+self.sid,timeout=20) as r:
            assert r.headers['Content-Type'].startswith('text/event-stream')
            assert r.headers['X-Accel-Buffering']=='no'
            for line in r:
                if self.stop:break
                if line.startswith(b'data: '):
                    self.events.append((time.monotonic(),json.loads(line[6:])));self.ready.set()
    def wait(self,predicate,seconds=6):
        until=time.monotonic()+seconds
        while time.monotonic()<until:
            found=[(t,e) for t,e in self.events if predicate(e)]
            if found:return found[-1]
            time.sleep(.02)
        raise AssertionError(('event timeout',self.events))
def run():
    ok('/api/auth/login',{'username':'admin','password':'admin123'})
    ok('/api/agent/settings',{'provider':'api','baseUrl':'http://host.docker.internal:17832/v1','protocol':'responses','model':'qa-response','models':['qa-response','qa-ui'],'titleModel':'qa-title','apiKey':'qa-test','clearProxy':True})
    for protocol,model in [('responses','qa-response'),('chat-completions','qa-chat')]:
        ok('/api/agent/settings',{'protocol':protocol})
        release_summary.clear()
        sid=new(model);w=Watch(sid);start=time.monotonic();operation('send',sessionId=sid,text='测试流式')
        _,first=w.wait(lambda e:e['type']=='message' and e['message']['role']=='assistant')
        assert first['message']['streaming'] and first['message']['text']=='逐步',first
        assert read(sid)['session']['run_id'],'first chunk must arrive before completion'
        reconnect=Watch(sid)
        assert any(m['text'].startswith('逐步') for m in reconnect.events[0][1]['messages'] if m['role']=='assistant')
        end,_=w.wait(lambda e:e['type']=='activity' and e['activity']['phase']=='idle')
        finished=next(m for m in read(sid)['messages'] if m['role']=='assistant')
        assert finished['replySummary']==final_text,'the conversation finishes while its summary model is still pending'
        release_summary.set()
        _,summarized=w.wait(lambda e:e['type']=='message' and e['message'].get('replySummary')==reply_summary)
        assert summarized['message']['id']==finished['id'] and summarized['message']['text']==final_text
        payload=summary_requests[-1]
        assert payload['model']=='qa-title' and 'tools' not in payload
        if protocol=='responses':
            assert payload['input']==final_text and 'previous_response_id' not in payload
        else:
            assert [item['role'] for item in payload['messages']]==['system','user']
            assert payload['messages'][1]['content']==final_text
        assert next(m for m in read(sid)['messages'] if m['id']==finished['id'])['replySummary']==reply_summary
        phases=[e['activity']['phase'] for _,e in w.events if e['type']=='activity']
        assert 'thinking' in phases and phases.index('thinking')<phases.index('responding'),phases
        partials=[(t,e['message']) for t,e in w.events if e['type']=='message' and e['message']['role']=='assistant']
        assert len({m['text'] for _,m in partials})>=5,partials
        assert end-partials[0][0]>.4 and partials[0][0]-start<1.4
        assert partials[-1][1]['streaming'] is False
        assert 'PRIVATE_REASONING_QA' not in json.dumps(w.events)
        assert len([m for m in read(sid)['messages'] if m['role']=='assistant'])==1
        w.stop=reconnect.stop=True
        checks.append(protocol+': live chunks before completion, genuine thinking, private reasoning excluded, reconnect snapshot')
    checks.append('final reply summary uses the title model, sends only the final reply, and streams after the turn unlocks')
    ok('/api/agent/settings',{'protocol':'responses'})
    sid=new('qa-plain');w=Watch(sid);operation('send',sessionId=sid,text='直接回答')
    w.wait(lambda e:e['type']=='activity' and e['activity']['phase']=='idle')
    assert not any(e['type']=='activity' and e['activity']['phase']=='thinking' for _,e in w.events)
    w.stop=True;checks.append('ordinary waiting never emits thinking')
    sid=new('qa-interrupt');w=Watch(sid);operation('send',sessionId=sid,text='连接中断')
    w.wait(lambda e:e['type']=='activity' and e['activity']['phase']=='idle')
    value=read(sid);answer=next(m for m in value['messages'] if m['role']=='assistant')
    assert answer['interrupted'] and not answer['streaming'] and answer['text']=='逐步' and 'replySummary' not in answer
    assert any(m['role']=='error' for m in value['messages'])
    w.stop=True;checks.append('interrupted partial response is persisted and status clears')
    sid=new('qa-response');w=Watch(sid);operation('send',sessionId=sid,text='停止思考')
    w.wait(lambda e:e['type']=='activity' and e['activity']['phase']=='thinking')
    operation('stop',sessionId=sid);w.wait(lambda e:e['type']=='activity' and e['activity']['phase']=='idle')
    assert read(sid)['session']['run_id'] is None
    w.stop=True;checks.append('stop during thinking clears state without losing existing records')
    ok('/api/agent/settings',{'protocol':'chat-completions'})
    sid=new('qa-tools');w=Watch(sid);operation('send',sessionId=sid,text='读取文稿')
    w.wait(lambda e:e['type']=='activity' and e['activity']['phase']=='idle')
    w.wait(lambda e:e['type']=='message' and e['message'].get('replySummary')==reply_summary)
    tool_turn=read(sid)['messages']
    assert [(m['name'],m['status']) for m in tool_turn if m['role']=='tool']==[('read_manuscript','completed'),('list_versions','completed')]
    replies=[m for m in tool_turn if m['role']=='assistant']
    assert len(replies)==2 and 'replySummary' not in replies[0] and replies[1]['replySummary']==reply_summary
    assert [m['content'] for m in summary_requests[-1]['messages'][1:]]==[final_text]
    w.stop=True;checks.append('fragmented Chat tool call executes and streams its follow-up')
    plain=urllib.request.build_opener()
    assert request('/api/agent/events?id='+sid,opener=plain)[0]==401
    assert request('/api/agent/events?id='+sid+'&workspace=not-the-owner')[0]==404
    checks.append('stream authentication and workspace isolation')
    sid=new('qa-chat');w=Watch(sid);operation('send',sessionId=sid,text='浏览器断线');w.stop=True
    for _ in range(70):
        value=read(sid)
        if not value['session']['run_id']:break
        time.sleep(.05)
    assert not value['session']['run_id'] and not any(m['role']=='error' for m in value['messages'])
    checks.append('disconnecting a viewer does not cancel the model run')
    ok('/api/agent/settings',{'protocol':'responses','model':'qa-ui','models':['qa-ui','qa-plain']})
    print(json.dumps({'passed':len(checks),'checks':checks},ensure_ascii=False,indent=2),flush=True)
server=ThreadingHTTPServer(('0.0.0.0',17832),Model)
threading.Thread(target=server.serve_forever,daemon=True).start()
try:
    if '--serve' in sys.argv:print('Streaming QA ready',flush=True);threading.Event().wait()
    else:run()
finally:server.shutdown();server.server_close()
