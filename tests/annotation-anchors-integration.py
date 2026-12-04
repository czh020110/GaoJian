"""Anchor persistence through HTTP/MCP and versions. Shanghai gaojian-qa only."""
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
    req = urllib.request.Request(BASE + path, data=body, headers={
        'Content-Type': content_type, 'Accept': 'application/json, text/event-stream'})
    try:
        with client.open(req, timeout=30) as response:
            return response.status, json.loads(response.read())
    except urllib.error.HTTPError as error:
        return error.code, json.loads(error.read())


def read():
    code, data = request('/api/state?init=1')
    assert code == 200, (code, data)
    return data


def action(kind, expected=200, **args):
    code, data = request('/api/action', {'id': str(uuid.uuid4()), 'kind': kind, **args})
    assert code == expected, (code, data)
    return data


def tool(name, **args):
    code, data = request('/mcp', {'jsonrpc': '2.0', 'id': 1, 'method': 'tools/call',
                                'params': {'name': name, 'arguments': args}})
    assert code == 200 and 'result' in data, (code, data)
    result = data['result']
    assert not result.get('isError'), result
    return result['structuredContent']['data']


def note(comment_id):
    return next(item for item in read()['state']['comments'] if item['id'] == comment_id)


def human(quote, **extra):
    cid = str(uuid.uuid4())
    action('comment', comment={'id': cid, 'blockId': block, 'lang': 'en',
                              'quote': quote, 'body': 'Please check this sentence.', **extra})
    return cid


def edit(value):
    action('edit', blockId=block, lang='en', base=read()['state']['blocks'][block]['en'], value=value)


def legacy(comment_id):
    # Simulate data written before anchor snapshots existed, in the QA volume only.
    script = '''import {getDatabase} from './server/database.mjs';
const db=getDatabase();
const state=JSON.parse(db.prepare('SELECT payload FROM documents WHERE id=?').get(process.argv[2]).payload);
delete state.comments.find(note=>note.id===process.argv[3]).anchorSource;
db.prepare('UPDATE documents SET payload=? WHERE id=?').run(JSON.stringify(state),process.argv[2]);
db.close();'''
    subprocess.run(['docker', 'exec', '-i', 'gaojian-qa', 'node', '--input-type=module', '-', workspace, comment_id],
                   input=script, text=True, check=True, capture_output=True)
    assert 'anchorSource' not in note(comment_id)


assert request('/api/auth/login', {'username': 'admin', 'password': 'admin123'})[0] == 200
main_before = read()
workspace = str(uuid.uuid4())
assert request('/api/workspaces', {'id': workspace, 'name': '批注锚点验证'})[0] == 200
source = r'''\documentclass{article}
\title{Anchor persistence}\author{Test Author}
\begin{document}\maketitle
\section{Introduction}
The instrument measures a complex signal. Separate branches extract amplitude and phase. This final sentence stays unchanged.

A different paragraph must not become an annotation target.
\end{document}'''
boundary = 'anchors-' + uuid.uuid4().hex
raw = (f'--{boundary}\r\nContent-Disposition: form-data; name="revision"\r\n\r\n0\r\n'
       f'--{boundary}\r\nContent-Disposition: form-data; name="file"; filename="main.tex"\r\nContent-Type: application/octet-stream\r\n\r\n'
       + source + f'\r\n--{boundary}--\r\n').encode()
code, imported = request('/api/import', raw=raw, content_type='multipart/form-data; boundary=' + boundary)
assert code == 200, imported
block = next(item['id'] for item in imported['seed']['blocks'] if item['type'] == 'paragraph')
original = read()['state']['blocks'][block]['en']
human_id = human('Separate branches extract amplitude and phase.')
assert note(human_id)['anchorSource'] == original
assert note(human_id)['origin'] == 'human'
checks.append('human quoted annotations automatically retain the actual source at creation')

revised = original.replace('Separate branches extract amplitude and phase.', 'Independent encoders process both modalities.')
edit(revised)
stale_id = human('Separate branches extract amplitude and phase.', anchorSource=original)
assert note(stale_id)['anchorSource'] == original
checks.append('a selection made before a concurrent edit retains its original source context')

ai_id = tool('add_annotation', model_provider='ChatGPT', block_id=block, language='en', quote='Independent encoders',
             body='Check the encoder description.', expected_revision=read()['revision'])['comment_id']
assert note(ai_id)['anchorSource'] == revised and note(ai_id)['origin'] == 'ai'
assert all('anchorSource' not in item for item in tool('read_manuscript', full=True)['comments'])
whole_id = human('', anchorSource=original)
assert 'anchorSource' not in note(whole_id)
stable = read()
for invalid in [7, {}, None]:
    action('comment', expected=400, comment={'id': str(uuid.uuid4()), 'blockId': block, 'lang': 'en',
                                          'quote': 'signal', 'body': 'Invalid snapshot', 'anchorSource': invalid})
    assert read() == stable
checks.append('MCP captures the same source without duplicating it in agent reads; block notes and invalid snapshots stay distinct')

old_id = human('Separate branches extract amplitude and phase.')
new_id = human('Independent encoders')
legacy(old_id)
legacy(new_id)
newest = revised.replace('The instrument measures a complex signal.', 'The sensor records complex-valued measurements.')
edit(newest)
version_id = tool('retain_version', label='Anchor checkpoint', expected_revision=read()['revision'])['checkpoint']['id']
assert note(human_id)['anchorSource'] == original and note(stale_id)['anchorSource'] == original
assert note(ai_id)['anchorSource'] == revised
assert note(old_id)['anchorSource'] == original and note(new_id)['anchorSource'] == newest
assert read()['state']['baseline'][block]['en'] == newest
checks.append('checkpoints preserve creation anchors and backfill legacy quotes from the correct old or current text before resetting the baseline')

code, versions = request('/api/versions')
assert code == 200, versions
version = tool('read_version', version_id=version_id)
assert all('anchorSource' not in item for item in version['state']['comments'])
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
checks.append('source anchors, manuscript edits and retained versions survive restart and remain isolated from the existing workspace')
print(json.dumps({'passed': len(checks), 'checks': checks}, ensure_ascii=False, indent=2))
