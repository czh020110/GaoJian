"""Run against disposable gaojian-qa on port 17831. --prepare-legacy precedes its upgrade."""
import concurrent.futures
import http.cookiejar
import io
import json
import subprocess
import sys
import threading
import time
import urllib.error
import urllib.request
import uuid
import zipfile
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

BASE = 'http://127.0.0.1:17831'
FIXTURE = '/tmp/gaojian-workspaces-legacy.json'
jar = http.cookiejar.CookieJar()
client = urllib.request.build_opener(urllib.request.HTTPCookieProcessor(jar))
checks = []


def request(path, value=None, workspace='main', raw=None, content_type='application/json', method=None):
    if workspace is not None:
        path += ('&' if '?' in path else '?') + 'workspace=' + workspace
    data = raw if raw is not None else None if value is None else json.dumps(value).encode()
    req = urllib.request.Request(BASE + path, data=data, headers={'Content-Type': content_type, 'Accept': 'application/json, text/event-stream'}, method=method)
    try:
        with client.open(req, timeout=30) as response:
            body = response.read()
            return response.status, json.loads(body) if response.headers.get('Content-Type', '').startswith('application/json') else body
    except urllib.error.HTTPError as error:
        body = error.read()
        try:
            body = json.loads(body)
        except ValueError:
            pass
        return error.code, body


def read(path='/api/state?init=1', workspace='main'):
    code, value = request(path, workspace=workspace)
    assert code == 200, (path, code, value)
    return value


def action(kind, workspace='main', **arguments):
    code, value = request('/api/action', {'id': str(uuid.uuid4()), 'kind': kind, 'workspaceId': workspace, **arguments}, workspace)
    assert code == 200, (code, value)
    return value


def tool(name, workspace='main', **arguments):
    code, value = request('/mcp', {'jsonrpc': '2.0', 'id': 1, 'method': 'tools/call',
                                  'params': {'name': name, 'arguments': {'workspace_id': workspace, **arguments}}}, workspace=None if name == 'list_workspaces' else workspace)
    assert code == 200, value
    result = value['result']
    assert not result.get('isError'), result
    return json.loads(result['content'][0]['text'])


def import_paper(workspace, title, phrase):
    source = r'''\documentclass{article}
\title{TITLE}\author{Author TITLE}
\begin{document}\maketitle
\begin{abstract}Abstract for TITLE.\end{abstract}
\section{Introduction}
PHRASE $x=1$ and \cite{ref}.
\bibliography{references}
\end{document}'''.replace('TITLE', title).replace('PHRASE', phrase)
    archive = io.BytesIO()
    with zipfile.ZipFile(archive, 'w') as zipped:
        zipped.writestr('main.tex', source)
        zipped.writestr('references.bib', '@article{ref,title={Reference for ' + title + '},author={Researcher},year={2026}}')
    boundary = 'qa-workspace-' + uuid.uuid4().hex
    payload = (f'--{boundary}\r\nContent-Disposition: form-data; name="revision"\r\n\r\n{read(workspace=workspace)["revision"]}\r\n'
               f'--{boundary}\r\nContent-Disposition: form-data; name="workspaceId"\r\n\r\n{workspace}\r\n'
               f'--{boundary}\r\nContent-Disposition: form-data; name="file"; filename="paper.zip"\r\nContent-Type: application/zip\r\n\r\n').encode() + archive.getvalue() + f'\r\n--{boundary}--\r\n'.encode()
    code, result = request('/api/import', workspace=workspace, raw=payload, content_type='multipart/form-data; boundary=' + boundary)
    assert code == 200, (code, result)
    assert read('/api/source', workspace).decode() == source
    assert result['seed']['metadata']['title'] == title
    return result


for _ in range(60):
    try:
        if request('/healthz')[0] == 200:
            break
    except Exception:
        pass
    time.sleep(.5)
assert request('/api/auth/login', {'username': 'admin', 'password': 'admin123'})[0] == 200

if '--prepare-legacy' in sys.argv:
    original = read()
    block = original['seed']['blocks'][2]['id']
    base = original['state']['blocks'][block]['zh']
    action('edit', blockId=block, lang='zh', base=base, value=base + ' legacy workspace QA')
    commented = action('comment', comment={'id': str(uuid.uuid4()), 'blockId': block, 'lang': 'zh',
                                          'quote': 'legacy workspace QA', 'body': 'Legacy annotation'})
    comment_id = commented['state']['comments'][-1]['id']
    action('resolve', commentId=comment_id, resolution='Legacy completed')
    action('checkpoint', label='Legacy retained version', expectedRevision=read()['revision'])
    assert request('/api/preferences', {'theme': 'light', 'lightBackground': 'warm', 'darkBackground': 'slate'})[0] == 200
    session_id = request('/api/agent/chat', {'operation': 'new'})[1]['id']
    script = "import {addMessage} from './server/agent-store.mjs'; addMessage(" + json.dumps(session_id) + ", 'user', {text:'Legacy conversation'});"
    subprocess.run(['docker', 'exec', '-i', 'gaojian-qa', 'node', '--input-type=module', '-'], input=script, text=True, check=True)
    fixture = {'document': read(), 'source': read('/api/source').decode(), 'versions': read('/api/versions'),
               'sessionId': session_id, 'conversation': read('/api/agent/chat?id=' + session_id), 'appearance': read('/api/preferences')}
    with open(FIXTURE, 'w') as file:
        json.dump(fixture, file)
    print('Legacy document, annotation, version, conversation and appearance prepared')
    sys.exit(0)

if '--current' in sys.argv:
    session_id = request('/api/agent/chat', {'operation': 'new'})[1]['id']
    legacy = {'document': read(), 'source': read('/api/source').decode(), 'versions': read('/api/versions'),
              'sessionId': session_id, 'conversation': read('/api/agent/chat?id=' + session_id), 'appearance': read('/api/preferences')}
    legacy['document']['state'].pop('workspaceId', None)
else:
    with open(FIXTURE) as file:
        legacy = json.load(file)
legacy['appearance']['appearance'].setdefault('foreground', 'auto')
main = read()
legacy_state = dict(main['state'])
assert legacy_state.pop('workspaceId') == 'main'
assert legacy_state == legacy['document']['state'] and main['revision'] == legacy['document']['revision']
assert read('/api/source').decode() == legacy['source']
assert [v for v in read('/api/versions') if v['id'] != 'original'] == [v for v in legacy['versions'] if v['id'] != 'original']
assert read('/api/agent/chat?id=' + legacy['sessionId'])['messages'] == legacy['conversation']['messages']
assert read('/api/preferences')['appearance'] == legacy['appearance']['appearance']
checks.append('existing text, annotations, versions, conversations and appearance preserved' if '--current' in sys.argv else 'legacy data migrates to main with exact text, annotations, versions, conversations and appearance')

existing_workspaces = {item['id'] for item in read('/api/workspaces')['workspaces']}
identifiers = []
for label in ['隔离验证 A', '隔离验证 B']:
    identifier = str(uuid.uuid4())
    payload = {'id': identifier, 'name': label}
    assert request('/api/workspaces', payload)[0] == 200
    assert request('/api/workspaces', payload)[1]['workspace']['id'] == identifier
    assert request('/api/workspaces', {**payload, 'name': 'Conflicting duplicate'})[0] == 409
    doc = read(workspace=identifier)
    assert doc['state']['workspaceId'] == identifier and doc['state']['manuscriptId'] == 'empty'
    assert not doc['state']['blocks'] and not doc['state']['comments'] and not doc['seed']['chapters']
    assert read('/api/source', identifier) == b'' and read('/api/versions', identifier) == []
    identifiers.append(identifier)
a, b = identifiers
assert request('/api/workspaces', {'id': str(uuid.uuid4()), 'name': ''})[0] == 400
assert request('/api/state', workspace='missing')[0] == 404
assert {item['id'] for item in tool('list_workspaces')} == existing_workspaces | {a, b}
checks.append('workspace creation is idempotent and each new workspace begins empty')

doc_a = import_paper(a, 'Alpha Study', 'Alpha source paragraph')
doc_b = import_paper(b, 'Beta Study', 'Beta source paragraph')
block_a = next(item['id'] for item in doc_a['seed']['blocks'] if 'Alpha source paragraph' in item['en'])
block_b = next(item['id'] for item in doc_b['seed']['blocks'] if 'Beta source paragraph' in item['en'])
assert tool('read_manuscript', a, full=True)['metadata']['title'] == 'Alpha Study'
assert 'Reference for Alpha Study' in read('/api/source?chapter=references', a).decode()
assert 'Reference for Beta Study' in read('/api/source?chapter=references', b).decode()
checks.append('independent imports and exact LaTeX, metadata, chapter sources and bibliography')

for workspace, block, text in [(a, block_a, '独立中文 A'), (b, block_b, '独立中文 B')]:
    doc = read(workspace=workspace)
    action('edit', workspace, blockId=block, lang='zh', base=doc['state']['blocks'][block]['zh'], value=text)
    comment = action('comment', workspace, comment={'id': str(uuid.uuid4()), 'blockId': block, 'lang': 'zh', 'quote': text, 'body': text + ' 批注'})
    if workspace == a:
        comment_a = comment['state']['comments'][-1]['id']
        action('resolve', a, commentId=comment_a, resolution='A completed')
    action('checkpoint', workspace, label='版本 ' + workspace, expectedRevision=read(workspace=workspace)['revision'])
version_a = read(workspace=a)['state']['checkpoint']['id']
version_b = read(workspace=b)['state']['checkpoint']['id']
before_b = read(workspace=b)
assert request('/api/versions?id=' + version_a, workspace=b)[0] == 404
assert request('/api/action', {'id': str(uuid.uuid4()), 'kind': 'restore', 'versionId': version_a,
                               'expectedRevision': before_b['revision']}, b)[0] == 404
assert request('/api/action', {'id': str(uuid.uuid4()), 'kind': 'resolve', 'commentId': comment_a}, b)[0] == 404
assert request('/api/action', {'id': str(uuid.uuid4()), 'kind': 'align', 'blockId': block_b, 'workspaceId': a}, b)[0] == 409
assert read(workspace=b) == before_b
assert version_b not in {v['id'] for v in read('/api/versions', a)}
assert read('/api/versions?id=' + version_a, a)['comments'][0]['resolvedAt']
checks.append('annotation completion, diff baselines and retained versions remain scoped; cross-workspace reads and writes fail atomically')

appearance_a = {'theme': 'dark', 'lightBackground': 'white', 'darkBackground': 'slate', 'foreground': 'warm'}
appearance_b = {'theme': 'light', 'lightBackground': 'gray', 'darkBackground': 'black', 'foreground': 'neutral'}
assert request('/api/preferences', appearance_a, a)[0] == 200
assert request('/api/preferences', appearance_b, b)[0] == 200
assert read('/api/preferences', a)['appearance'] == appearance_a
assert read('/api/preferences', b)['appearance'] == appearance_b
assert read('/api/preferences')['appearance'] == legacy['appearance']['appearance']
checks.append('light and dark appearance settings are independent per workspace')

# Equal numeric revisions in separate workspaces must never collide.
def concurrent_edit(workspace, block, suffix):
    doc = read(workspace=workspace)
    return action('edit', workspace, blockId=block, lang='zh', base=doc['state']['blocks'][block]['zh'],
                  value=doc['state']['blocks'][block]['zh'] + suffix, expectedRevision=doc['revision'])
with concurrent.futures.ThreadPoolExecutor(max_workers=2) as executor:
    futures = [executor.submit(concurrent_edit, a, block_a, ' 并发 A'), executor.submit(concurrent_edit, b, block_b, ' 并发 B')]
    [future.result() for future in futures]
assert read(workspace=a)['state']['blocks'][block_a]['zh'].endswith('并发 A')
assert read(workspace=b)['state']['blocks'][block_b]['zh'].endswith('并发 B')
checks.append('concurrent workspace edits use independent revisions and preserve both drafts')

class Model(BaseHTTPRequestHandler):
    def log_message(self, *args):
        pass

    def do_POST(self):
        value = json.loads(self.rfile.read(int(self.headers['Content-Length'])))
        if 'tools' not in value:
            self.send_response(200)
            self.send_header('Content-Type', 'application/json')
            self.end_headers()
            self.wfile.write(json.dumps({'output_text': 'Workspace QA'}).encode())
            return
        context = next(item['content'] for item in value['input'] if item.get('content', '').startswith('当前服务器工作区快照'))
        assert json.loads(context.split('\n', 1)[1])['workspace']['workspace']['id'] == a
        assert 'list_workspaces' not in [item['name'] for item in value['tools']]
        outputs = [json.loads(item['output']) for item in value['input'] if item.get('type') == 'function_call_output']
        step = len(outputs)
        if step == 0:
            time.sleep(.5)
            name, args = 'read_manuscript', {'block_ids': [block_a]}
        elif step == 1:
            name, args = 'apply_patch', {'workspace_id': b, 'expected_revision': outputs[0]['revision'], 'patches': [
                {'block_id': block_a, 'language': 'en', 'old_text': 'Alpha source paragraph', 'new_text': 'Forbidden edit'}]}
        elif step == 2:
            name, args = 'read_manuscript', {'block_ids': [block_a]}
        elif step == 3:
            name, args = 'apply_patch', {'expected_revision': outputs[2]['revision'], 'patches': [
                {'block_id': block_a, 'language': 'en', 'old_text': 'Alpha source paragraph', 'new_text': 'Alpha agent revised paragraph'}]}
        elif step == 4:
            name, args = 'add_annotation', {'model_provider': 'ChatGPT', 'block_id': block_a, 'language': 'en', 'quote': 'Alpha agent revised paragraph',
                                           'body': 'A scoped agent annotation', 'expected_revision': outputs[3]['revision']}
        else:
            name, args = None, None
        output = [{'type': 'function_call', 'call_id': 'scope-' + str(step), 'name': name, 'arguments': json.dumps(args)}] if name else [
            {'type': 'message', 'role': 'assistant', 'content': [{'type': 'output_text', 'text': 'Scoped changes completed.'}]}]
        self.send_response(200)
        self.send_header('Content-Type', 'application/json')
        self.end_headers()
        self.wfile.write(json.dumps({'status': 'completed', 'output': output}).encode())

server = ThreadingHTTPServer(('0.0.0.0', 17832), Model)
threading.Thread(target=server.serve_forever, daemon=True).start()
try:
    request('/api/agent/settings', {'provider': 'api', 'protocol': 'responses', 'model': 'qa-workspaces',
                                   'baseUrl': 'http://host.docker.internal:17832/v1', 'apiKey': 'qa-workspaces'})
    session_a = request('/api/agent/chat', {'operation': 'new'}, a)[1]['id']
    session_b = request('/api/agent/chat', {'operation': 'new'}, b)[1]['id']
    assert request('/api/agent/chat?id=' + session_a, workspace=b)[0] == 404
    assert request('/api/agent/chat', {'sessionId': session_a, 'text': 'Wrong workspace'}, b)[0] == 404
    assert request('/api/agent/chat', {'operation': 'stop', 'sessionId': session_a}, b)[0] == 404
    before_b = read(workspace=b)
    assert request('/api/agent/chat', {'sessionId': session_a, 'text': 'Apply scoped edits'}, a)[0] == 200
    for _ in range(120):
        read(workspace=b)
        run = read('/api/agent/chat?id=' + session_a, a)
        if not run['session']['run_id']:
            break
        time.sleep(.1)
    else:
        raise AssertionError('Scoped agent did not finish')
    assert read(workspace=b) == before_b
    assert not any(item['role'] == 'error' for item in run['messages']), run['messages']
    calls = [item for item in run['messages'] if item['role'] == 'tool']
    assert len(calls) == 5 and calls[1]['status'] == 'error' and calls[1]['result']['status'] == 403
    assert 'Alpha agent revised paragraph' in read('/api/source', a).decode()
    assert any(item['body'] == 'A scoped agent annotation' and item['origin'] == 'ai' for item in read(workspace=a)['state']['comments'])
    assert {item['id'] for item in read('/api/agent/chat', a)['sessions']} == {session_a}
    assert {item['id'] for item in read('/api/agent/chat', b)['sessions']} == {session_b}
    checks.append('agent sessions and transcripts stay bound while another workspace is read; tool attempts to cross the boundary are rejected')
finally:
    server.shutdown()
    server.server_close()

# Each workspace restores its own first import, including across later imports.
import_paper(a, 'Alpha Replacement', 'Replacement paragraph')
action('restore', a, versionId='original', expectedRevision=read(workspace=a)['revision'])
assert 'Alpha source paragraph' in read('/api/source', a).decode()
assert 'Beta source paragraph' in read('/api/source', b).decode()
assert read()['state'] == main['state'] and read()['revision'] == main['revision']
assert {item['workspace_id'] for item in tool('read_activity', a)} == {a}
checks.append('original version and history restoration use the workspace paper, and default manuscript data stays intact')

# Renaming changes workspace metadata while preserving its manuscript and conversation data.
rename_before = {workspace: (read(workspace=workspace), read('/api/versions', workspace),
                            read('/api/agent/chat', workspace)) for workspace in ['main', a, b]}
old_names = {workspace['id']: workspace['name'] for workspace in read('/api/workspaces')['workspaces']}
rename = {'id': a, 'name': '  Alpha workspace  ', 'baseName': old_names[a]}
assert request('/api/workspaces', rename, method='PATCH')[1]['workspace']['name'] == 'Alpha workspace'
assert request('/api/workspaces', rename, method='PATCH')[0] == 200
assert request('/api/workspaces', {**rename, 'name': 'Stale update'}, method='PATCH')[0] == 409
for invalid in ['', '   ', 'x' * 81, None]:
    assert request('/api/workspaces', {**rename, 'name': invalid}, method='PATCH')[0] == 400
assert request('/api/workspaces', {**rename, 'id': 'missing'}, method='PATCH')[0] == 404
assert request('/api/workspaces', {'id': 'main', 'name': 'Main research', 'baseName': old_names['main']}, method='PATCH')[0] == 200
names_after_rename = {workspace['id']: workspace['name'] for workspace in read('/api/workspaces')['workspaces']}
assert names_after_rename == {**old_names, a: 'Alpha workspace', 'main': 'Main research'}
assert {workspace: (read(workspace=workspace), read('/api/versions', workspace),
                    read('/api/agent/chat', workspace)) for workspace in ['main', a, b]} == rename_before
checks.append('workspace rename is persistent and retry-safe, rejects stale updates and preserves isolated content')

before = {workspace: read(workspace=workspace) for workspace in ['main', a, b]}
subprocess.run(['docker', 'restart', 'gaojian-qa'], check=True, capture_output=True)
for _ in range(60):
    try:
        if request('/healthz')[0] == 200:
            break
    except Exception:
        pass
    time.sleep(.5)
assert {workspace: read(workspace=workspace) for workspace in ['main', a, b]} == before
assert read('/api/preferences', a)['appearance'] == appearance_a and read('/api/preferences', b)['appearance'] == appearance_b
assert read('/api/agent/chat?id=' + session_a, a)['messages'] == run['messages']
assert {workspace['id']: workspace['name'] for workspace in read('/api/workspaces')['workspaces']} == names_after_rename
checks.append('container restart preserves all workspace states, settings, versions and conversations')
print(json.dumps({'passed': len(checks), 'checks': checks, 'workspaces': {'a': a, 'b': b}}, ensure_ascii=False, indent=2))
