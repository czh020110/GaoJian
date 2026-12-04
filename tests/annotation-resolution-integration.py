"""Annotation handling results. Run only against disposable Shanghai gaojian-qa."""
import http.cookiejar
import json
import subprocess
import time
import urllib.error
import urllib.request
import uuid

BASE = 'http://127.0.0.1:17831'
client = urllib.request.build_opener(urllib.request.HTTPCookieProcessor(http.cookiejar.CookieJar()))
workspace = 'main'
checks = []


def request(path, data=None, raw=None, content_type='application/json'):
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
                              'origin': 'ai', 'actor': 'AI forged', 'resolvedAt': 'forged', 'resolvedBy': 'forged', 'resolution': 'forged'})
    value = note(cid)
    assert value['origin'] == 'human' and not value.get('resolvedAt') and not value.get('resolvedBy') and not value.get('resolution')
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
assert request('/api/workspaces', {'id': workspace, 'name': '批注处理验证'})[0] == 200
source = r'''\documentclass{article}
\title{Annotation handling}\author{Test Author}
\begin{document}\maketitle
\section{Introduction}
The root mean square (RMS) summarizes the magnitude of the measurements.

This paragraph remains unchanged when answering a question.
\end{document}'''
boundary = 'resolution-' + uuid.uuid4().hex
raw = (f'--{boundary}\r\nContent-Disposition: form-data; name="revision"\r\n\r\n0\r\n'
       f'--{boundary}\r\nContent-Disposition: form-data; name="file"; filename="main.tex"\r\nContent-Type: application/octet-stream\r\n\r\n' + source + f'\r\n--{boundary}--\r\n').encode()
code, initial = request('/api/import', raw=raw, content_type='multipart/form-data; boundary=' + boundary)
assert code == 200, initial
block = next(item['id'] for item in initial['seed']['blocks'] if item['type'] == 'paragraph')
original_source = read('/api/source')
original_blocks = read()['state']['blocks']

cid = human()
stable = read()
activity = tool('read_activity')
for kind, extra in [('resolve', {}), ('annotation', {'annotationStatus': 'completed'})]:
    for resolution in [None, '', ' \n\t', {}, 5, 'x' * 10001]:
        action(kind, expected=400, commentId=cid, **extra, **({} if resolution is None else {'resolution': resolution}))
        assert read() == stable
assert tool('read_activity') == activity
checks.append('human annotations cannot be completed without valid results via either action; failures are atomic and origin/completion cannot be forged')

draft = 'RMS 是均方根。\n该批注为术语答疑，原文无需修改。'
action('annotation', commentId=cid, resolution=draft, baseResolution='', baseResolvedAt='')
result = read()
assert note(cid)['resolution'] == draft and not note(cid).get('resolvedAt')
stale = action('annotation', expected=409, commentId=cid, resolution='stale draft', baseResolution='', baseResolvedAt='')
assert stale['current'] == draft and stale['draft'] == 'stale draft' and stale['canOverwrite']
assert read() == result
action('resolve', commentId=cid)
assert note(cid)['resolvedBy'] == 'admin' and note(cid)['resolution'] == draft
checks.append('result drafts autosave separately, concurrent drafts are protected, and humans can complete their own questions from saved results')

action('annotation', commentId=cid, annotationStatus='open')
assert note(cid)['resolution'] == draft and not note(cid).get('resolvedAt') and not note(cid).get('resolvedBy')
action('annotation', commentId=cid, resolution='')
for name, extra in [('resolve_annotation', {}), ('update_annotation', {'status': 'completed'})]:
    stable = read()
    for value in [None, '', ' \n']:
        tool(name, expected=400, comment_id=cid, expected_revision=stable['revision'], **extra, **({} if value is None else {'resolution': value}))
        assert read() == stable
tool('update_annotation', comment_id=cid, resolution=draft, expected_revision=read()['revision'])
result = tool('resolve_annotation', comment_id=cid, expected_revision=read()['revision'])
assert result['comment']['status'] == 'completed' and result['comment']['resolution_required'] is True
assert result['comment']['origin'] == 'human' and result['comment']['resolvedBy'].startswith('AI')
assert result['comment']['body'] == '请解释 RMS 的含义，无需修改原文。'
assert read('/api/source') == original_source and read()['state']['blocks'] == original_blocks
checks.append('MCP enforces the same rule; AI can answer human questions without source changes, preserving original note and recording handler')

stable = read()
for value in ['', '   ', 4, 'x' * 10001]:
    action('annotation', expected=400, commentId=cid, resolution=value)
    assert read() == stable
action('annotation', expected=400, commentId=cid, annotationStatus='invalid')
action('annotation', expected=409, commentId=cid, resolution='stale typing', baseResolution=draft, baseResolvedAt='')
assert read() == stable
tool('update_annotation', comment_id=cid, resolution=draft + '\n已核对英文定义。', expected_revision=stable['revision'])
assert note(cid)['resolution'].endswith('已核对英文定义。') and note(cid)['resolvedAt'] == stable['state']['comments'][0]['resolvedAt']
checks.append('completed human results cannot be cleared; result updates work and stale typing cannot overwrite a newly completed annotation')

ai_ids = []
for handler in ['human', 'ai']:
    for with_result in [False, True]:
        aid = ai()
        ai_ids.append(aid)
        arguments = {'resolution': '核查完毕。'} if with_result else {}
        if handler == 'human':
            action('resolve', commentId=aid, **arguments)
        else:
            tool('resolve_annotation', comment_id=aid, expected_revision=read()['revision'], **arguments)
        value = note(aid)
        assert value['origin'] == 'ai' and value['resolvedAt'] and bool(value.get('resolution')) == with_result
        assert (value['resolvedBy'] == 'admin') == (handler == 'human')
open_ai = ai()
tool('update_annotation', comment_id=open_ai, status='completed', expected_revision=read()['revision'])
assert note(open_ai)['resolvedAt'] and not note(open_ai).get('resolution')
for value in [None, 5, 'x' * 10001]:
    action('annotation', expected=400, commentId=open_ai, resolution=value)
checks.append('AI-origin results are optional for either human or AI handlers, including update_annotation completion')

pending = human('尚在处理，留作草稿。')
action('annotation', commentId=pending, resolution='待核对术语表。')
snapshot_notes = read()['state']['comments']
result = tool('retain_version', label='批注处理结果', expected_revision=read()['revision'])
version_id = result['checkpoint']['id']
version = tool('read_version', version_id=version_id)
assert note(cid)['archivedIn'] == version_id
historical = next(item for item in version['state']['comments'] if item['id'] == cid)
assert historical['resolution'] == snapshot_notes[0]['resolution'] and historical['resolvedBy'] == snapshot_notes[0]['resolvedBy']
assert historical['status'] == 'completed' and not historical.get('archivedIn')
assert not note(pending).get('archivedIn') and not note(pending).get('resolvedAt')
for name, extra in [('resolve_annotation', {'resolution': 'rewrite history'}), ('update_annotation', {'resolution': 'rewrite history'}), ('update_annotation', {'status': 'open'})]:
    tool(name, expected=409, comment_id=cid, expected_revision=read()['revision'], **extra)
assert tool('read_version', version_id=version_id) == version
assert read('/api/source') == original_source
checks.append('versions retain results and handler attribution, completed notes archive, open drafts stay live, and historical results are immutable')

defs = {item['name']: item for item in rpc('tools/list')['tools']}
assert 'resolution' not in defs['resolve_annotation']['inputSchema']['required']
assert 'model_provider' in defs['resolve_annotation']['inputSchema']['required']
assert 'human-origin' in defs['resolve_annotation']['description']
assert 'without editing' in defs['update_annotation']['description']
assert 'resolution_required' in defs['read_manuscript']['description']
assert 'resolution' in defs['resolve_annotation']['inputSchema']['properties']
instructions = rpc('prompts/get', {'name': 'collaborate'})['messages'][0]['content']['text']
assert '不为完成批注而强行修改正文' in instructions
assert '人工来源' in instructions and 'AI 来源' in instructions
state_before_restart = read()
subprocess.run(['docker', 'restart', 'gaojian-qa'], check=True, capture_output=True)
for _ in range(80):
    try:
        if request('/healthz')[0] == 200:
            break
    except Exception:
        pass
    time.sleep(.2)
assert read() == state_before_restart
assert tool('read_version', version_id=version_id) == version
saved_workspace = workspace
workspace = 'main'
assert read() == main_before
workspace = saved_workspace
checks.append('MCP schema/descriptions/prompt advertise the new contract; results, drafts and history survive restart and workspaces stay isolated')

ui_human = human('RMS 是什么意思？这里不需要改动正文，请直接解释。')
ui_ai = ai('术语已在首次出现处给出全称，可以确认完成。')
print(json.dumps({'passed': len(checks), 'checks': checks, 'uiWorkspace': workspace, 'uiBlock': block, 'uiHuman': ui_human, 'uiAi': ui_ai}, ensure_ascii=False, indent=2))
