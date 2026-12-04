"""Annotation deletion and recovery. Run only against disposable Shanghai gaojian-qa."""
import http.cookiejar
import json
import subprocess
import time
import urllib.error
import urllib.request
import uuid

BASE = 'http://127.0.0.1:17831'
VISIBILITY_ACTION = '/api/action?visibility=1'
client = urllib.request.build_opener(urllib.request.HTTPCookieProcessor(http.cookiejar.CookieJar()))
workspace = 'main'
checks = []


def request(path, data=None, raw=None, content_type='application/json'):
    if path != '/api/workspaces':
        path += ('&' if '?' in path else '?') + 'workspace=' + workspace
    body = raw if raw is not None else None if data is None else json.dumps(data).encode()
    req = urllib.request.Request(BASE + path, data=body, headers={'Content-Type': content_type, 'Accept': 'application/json, text/event-stream'})
    try:
        with client.open(req, timeout=30) as response:
            body = response.read()
            return response.status, json.loads(body) if response.headers.get('Content-Type', '').startswith('application/json') else body
    except urllib.error.HTTPError as error:
        return error.code, json.loads(error.read())


def read(path='/api/state?init=1'):
    code, data = request(path)
    assert code == 200, (code, data)
    return data


def action(kind, expected=200, **args):
    code, data = request('/api/action', {'id': str(uuid.uuid4()), 'kind': kind, **args})
    assert code == expected, (code, data)
    return data


def rpc(method, params=None):
    code, data = request('/mcp', {'jsonrpc': '2.0', 'id': 1, 'method': method, **({'params': params} if params else {})})
    assert code == 200, (code, data)
    return data['result']


def tool(name, expected=None, **args):
    if name == 'resolve_annotation' or (name == 'update_annotation' and args.get('status') == 'completed'):
        args.setdefault('model_provider', 'ChatGPT')
    result = rpc('tools/call', {'name': name, 'arguments': args})
    assert bool(result.get('isError')) == bool(expected), result
    data = result['structuredContent']['data']
    if expected:
        assert data['status'] == expected, data
    return data


def note(comment_id):
    return next(item for item in read()['state']['comments'] if item['id'] == comment_id)


def human(body='请解释 RMS 的含义，无需修改原文。'):
    cid = str(uuid.uuid4())
    action('comment', comment={'id': cid, 'blockId': block, 'lang': 'en', 'quote': '', 'body': body,
                              'origin': 'ai', 'actor': 'AI forged', 'resolvedAt': 'forged', 'resolvedBy': 'forged', 'resolution': 'forged', 'deletedAt':'forged', 'deletedBy':'forged'})
    value = note(cid)
    assert value['origin'] == 'human' and not value.get('resolvedAt') and not value.get('resolvedBy') and not value.get('resolution') and not value.get('deletedAt') and not value.get('deletedBy')
    return cid


def ai(body='已检查术语，可按需进一步核对。'):
    return tool('add_annotation', model_provider='ChatGPT', block_id=block, language='en', quote='', body=body, expected_revision=read()['revision'])['comment_id']


for _ in range(80):
    try:
        if request('/healthz')[0] == 200:
            break
    except Exception:
        pass
    time.sleep(.2)
assert request('/api/auth/login', {'username': 'admin', 'password': 'admin123'})[0] == 200
main_before = read()
workspace = str(uuid.uuid4())
assert request('/api/workspaces', {'id': workspace, 'name': '批注删除验证'})[0] == 200
source = r'''\documentclass{article}
\title{Annotation handling}\author{Test Author}
\begin{document}\maketitle
\section{Introduction}
The root mean square (RMS) summarizes the magnitude of the measurements.

An independent paragraph describes the instrument.
\end{document}'''
boundary = 'resolution-' + uuid.uuid4().hex
raw = (f'--{boundary}\r\nContent-Disposition: form-data; name="revision"\r\n\r\n0\r\n'
       f'--{boundary}\r\nContent-Disposition: form-data; name="file"; filename="main.tex"\r\nContent-Type: application/octet-stream\r\n\r\n' + source + f'\r\n--{boundary}--\r\n').encode()
code, initial = request('/api/import', raw=raw, content_type='multipart/form-data; boundary=' + boundary)
assert code == 200, initial
block = next(item['id'] for item in initial['seed']['blocks'] if item['type'] == 'paragraph')
original_source = read('/api/source')
original_blocks = read()['state']['blocks']

# Deletion is independent of completion, with revision checks and no source edits.
cid = human()
aid = ai()
stable = read()
for kind in ['annotation_delete', 'annotation_restore']:
    action(kind, expected=400, commentId=cid)
    action(kind, expected=404, commentId='missing', expectedRevision=stable['revision'])
    action(kind, expected=409, commentId=cid, expectedRevision=stable['revision'] - 1)
    assert read() == stable
operation_id = str(uuid.uuid4())
command = {'id':operation_id, 'kind':'annotation_delete', 'commentId':cid, 'expectedRevision':stable['revision']}
code, receipt = request(VISIBILITY_ACTION, command)
assert code == 200, receipt
code, deleted = request('/api/action', command)
assert code == 200, deleted
assert request(VISIBILITY_ACTION, command) == (200, receipt)
value = note(cid)
assert value['deletedBy'] == 'admin' and value.get('deletedAt')
assert receipt == {'revision': deleted['revision'], 'updatedAt': deleted['updatedAt'],
                   'comment': {key: value[key] for key in ['id', 'updatedAt', 'deletedAt', 'deletedBy']}}
assert not value.get('resolvedAt') and not value.get('resolution')
assert not any(n['id'] == cid for n in tool('read_manuscript')['comments'])
assert next(n for n in tool('read_manuscript', include_deleted=True)['comments'] if n['id'] == cid)['status'] == 'deleted'
assert not note(aid).get('deletedAt')
assert read('/api/source') == original_source and read()['state']['blocks'] == original_blocks
checks.append('human annotations delete without a handling result, disappear from active reads, preserve neighbors/source, and retries are idempotent')

stable = read()
for name, args in [('delete_annotation', {}), ('update_annotation', {'body':'rewrite deleted'}), ('update_annotation', {'resolution':'result'}), ('resolve_annotation', {'resolution':'result'})]:
    tool(name, expected=409, comment_id=cid, expected_revision=stable['revision'], **args)
    assert read() == stable
restored = tool('restore_annotation', comment_id=cid, expected_revision=stable['revision'])
assert restored['comment']['status'] == 'open' and not note(cid).get('deletedAt') and not note(cid).get('resolvedAt')
code, replayed = request(VISIBILITY_ACTION, command)
assert code == 200 and replayed['revision'] == restored['revision']
assert not next(item for item in replayed['state']['comments'] if item['id'] == cid).get('deletedAt')
checks.append('deleted annotations cannot be edited or completed until explicitly restored; original open state returns')

# Both origins and both completion states remain intact through deletion/recovery.
for origin in ['human', 'ai']:
    for completed in [False, True]:
        target = human('请核对这一处。') if origin == 'human' else ai('请核对这一处。')
        if completed:
            tool('resolve_annotation', comment_id=target, resolution='核对完成，无需改动。', expected_revision=read()['revision'])
        before = note(target)
        result = tool('delete_annotation', comment_id=target, expected_revision=read()['revision'])
        assert result['comment']['status'] == 'deleted' and result['comment']['deletedBy'].startswith('AI')
        assert not any(n['id'] == target for n in tool('read_manuscript')['comments'])
        result = tool('restore_annotation', comment_id=target, expected_revision=result['revision'])
        after = note(target)
        for key in ['id','origin','actor','body','quote','createdAt','resolution','resolvedAt','resolvedBy']:
            assert after.get(key) == before.get(key), (key, before, after)
        assert result['comment']['status'] == ('completed' if completed else 'open')
checks.append('human/AI and open/completed deletion matrix preserves original content, result and completion attribution on recovery')

before_version = tool('retain_version', label='删除前', expected_revision=read()['revision'])['checkpoint']['id']
history = tool('read_version', version_id=before_version)
tool('delete_annotation', comment_id=cid, expected_revision=read()['revision'])
completed_target = human('已经处理的批注也可以删除。')
tool('resolve_annotation', comment_id=completed_target, resolution='保留此处理说明。', expected_revision=read()['revision'])
tool('delete_annotation', comment_id=completed_target, expected_revision=read()['revision'])
after_version = tool('retain_version', label='删除后', expected_revision=read()['revision'])['checkpoint']['id']
assert tool('read_version', version_id=before_version) == history
assert not note(completed_target).get('archivedIn')
assert next(n for n in tool('read_version', version_id=after_version, include_deleted=True)['state']['comments'] if n['id']==cid)['status'] == 'deleted'
tool('restore_version', version_id=after_version, expected_revision=read()['revision'])
assert note(cid).get('deletedAt') and not note(completed_target).get('archivedIn')
before_restore = note(completed_target)
command = {'id': str(uuid.uuid4()), 'kind': 'annotation_restore', 'commentId': completed_target, 'expectedRevision': read()['revision']}
code, receipt = request(VISIBILITY_ACTION, command)
assert code == 200 and receipt['revision'] == command['expectedRevision'] + 1
assert set(receipt) == {'revision', 'updatedAt', 'comment'}
assert receipt['comment'] == {'id': completed_target, 'updatedAt': note(completed_target)['updatedAt']}
assert request(VISIBILITY_ACTION, command) == (200, receipt)
assert note(completed_target) == {key: value for key, value in {**before_restore, **receipt['comment']}.items() if key not in {'deletedAt', 'deletedBy'}}
tool('restore_version', version_id=before_version, expected_revision=read()['revision'])
assert not note(cid).get('deletedAt')
checks.append('retained historical snapshots stay immutable; version restore respects deletion and recoverable completed annotations')

# Deleted state and MCP contract survive a real container restart.
tool('delete_annotation', comment_id=cid, expected_revision=read()['revision'])
stable=read()
defs={item['name']:item for item in rpc('tools/list')['tools']}
assert defs['delete_annotation']['annotations']['destructiveHint']
assert 'include_deleted' in defs['read_manuscript']['inputSchema']['properties']
assert 'substitute' in defs['delete_annotation']['description']
assert 'restore_annotation' in rpc('prompts/get', {'name':'collaborate'})['messages'][0]['content']['text']
subprocess.run(['docker','restart','gaojian-qa'],check=True,capture_output=True)
for _ in range(80):
    try:
        if request('/healthz')[0] == 200: break
    except Exception: pass
    time.sleep(.2)
assert read() == stable
saved_workspace=workspace
workspace='main'
assert read() == main_before
workspace=saved_workspace
checks.append('deletion persists across restart, exposes recovery through MCP, and stays isolated to its workspace')

# Leave a disposable visual fixture with nested, crossing and mixed-origin notes.
workspace=str(uuid.uuid4())
assert request('/api/workspaces', {'id':workspace,'name':'批注重叠验证'})[0]==200
source=r"""\documentclass{article}
\title{Overlapping annotations}\author{Test Author}
\begin{document}\maketitle
\section{Methods}
The survey records \textbf{indoor and outdoor temperatures} separately. Daily averages use readings taken at fixed intervals, and the report lists \emph{the full measurement range}.
\end{document}"""
boundary='overlap-'+uuid.uuid4().hex
raw=(f'--{boundary}\r\nContent-Disposition: form-data; name="revision"\r\n\r\n0\r\n'
     f'--{boundary}\r\nContent-Disposition: form-data; name="file"; filename="main.tex"\r\nContent-Type: application/octet-stream\r\n\r\n'+source+f'\r\n--{boundary}--\r\n').encode()
code, initial=request('/api/import',raw=raw,content_type='multipart/form-data; boundary='+boundary)
assert code==200, initial
block=next(item['id'] for item in initial['seed']['blocks'] if item['type']=='paragraph')
action('edit',blockId=block,lang='zh',base='',value='调查分别记录室内和室外温度。每日平均值按固定间隔的读数计算，报告列出完整的测量范围。')
small=str(uuid.uuid4());large=str(uuid.uuid4());zh_outer=str(uuid.uuid4());zh_inner=str(uuid.uuid4())
for target,language,quote,body in [
 (small,'en','indoor and outdoor temperatures','请核对两个观测位置的称呼。'),
 (large,'en','indoor and outdoor temperatures separately. Daily averages use readings taken at fixed intervals, and the report lists the full measurement range.','请核对温度的采集和统计方法。'),
 (zh_inner,'zh','固定间隔','术语需与英文对应。'),
 (zh_outer,'zh','每日平均值按固定间隔的读数计算，报告列出完整的测量范围。','请核对中文对统计方法的说明。')]:
    action('comment',comment={'id':target,'blockId':block,'lang':language,'quote':quote,'body':body})
agent=tool('add_annotation', model_provider='ChatGPT',block_id=block,language='en',quote='Daily averages use readings',body='建议说明每日平均值采用的采样间隔。',expected_revision=read()['revision'])['comment_id']
print(json.dumps({'passed':len(checks),'checks':checks,'uiWorkspace':workspace,'uiBlock':block,'uiSmall':small,'uiLarge':large,'uiAI':agent},ensure_ascii=False,indent=2))
