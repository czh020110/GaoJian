"""Import and first-translation regression checks against disposable gaojian-qa."""
import http.cookiejar
import io
import json
import subprocess
import time
import urllib.request
import uuid
import zipfile

BASE = 'http://127.0.0.1:17831'
client = urllib.request.build_opener(urllib.request.HTTPCookieProcessor(http.cookiejar.CookieJar()))


def request(path, value=None, workspace='main', raw=None, content_type='application/json'):
    path += ('&' if '?' in path else '?') + 'workspace=' + workspace
    data = raw if raw is not None else None if value is None else json.dumps(value).encode()
    req = urllib.request.Request(BASE + path, data=data, headers={'Content-Type': content_type, 'Accept': 'application/json, text/event-stream'})
    with client.open(req, timeout=30) as response:
        body = response.read()
        return json.loads(body) if response.headers.get('Content-Type', '').startswith('application/json') else body


def read(workspace='main'):
    return request('/api/state?init=1', workspace=workspace)


def tool(name, workspace, reject=False, **arguments):
    result = request('/mcp', {'jsonrpc': '2.0', 'id': 1, 'method': 'tools/call',
        'params': {'name': name, 'arguments': {'workspace_id': workspace, **arguments}}}, workspace=workspace)['result']
    assert bool(result.get('isError')) == reject, result
    return result if reject else json.loads(result['content'][0]['text'])


def import_source(workspace, source, zipped=False):
    filename, payload = 'main.tex', source.encode()
    if zipped:
        archive = io.BytesIO()
        with zipfile.ZipFile(archive, 'w') as output:
            output.writestr('main.tex', source)
            output.writestr('references.bib', '@article{a,title={A source},author={A. Author},year={2026}}')
        filename, payload = 'paper.zip', archive.getvalue()
    boundary = 'import-qa-' + uuid.uuid4().hex
    raw = (f'--{boundary}\r\nContent-Disposition: form-data; name="revision"\r\n\r\n{read(workspace)["revision"]}\r\n'
        f'--{boundary}\r\nContent-Disposition: form-data; name="file"; filename="{filename}"\r\nContent-Type: application/octet-stream\r\n\r\n').encode() + payload + f'\r\n--{boundary}--\r\n'.encode()
    return request('/api/import', workspace=workspace, raw=raw, content_type='multipart/form-data; boundary=' + boundary)


for _ in range(60):
    try:
        request('/healthz')
        break
    except Exception:
        time.sleep(.5)
request('/api/auth/login', {'username': 'admin', 'password': 'admin123'})
existing = read()
if existing['state']['manuscriptId'] == 'empty':
    assert not existing['state']['blocks'] and not existing['seed']['original']
    assert request('/api/versions') == []
else:
    assert any(block['zh'] for block in existing['state']['blocks'].values())
workspace, other = str(uuid.uuid4()), str(uuid.uuid4())
for identifier, name in [(workspace, '原文导入验证'), (other, '独立结构验证')]:
    request('/api/workspaces', {'id': identifier, 'name': name})
    assert read(identifier)['state']['blocks'] == {}

source = r'''\documentclass{article}
\title{Wave Geometry and Observation}\author{Jane Doe and John Smith}
\begin{document}\maketitle
\begin{abstract}We study how wave geometry affects observation. The model preserves $x^2 + y^2 = 1$ and the citation \cite{a}.\end{abstract}
\section{Signal geometry}
Observations depend on geometry and measurement conditions.
\begin{equation}x^2+y^2=1\end{equation}
\begin{table}\caption{Observed values}\begin{tabular}{cc}Variable & Value \\ x & 1\end{tabular}\end{table}
\section{Evidence and uncertainty}
Evidence is evaluated separately from uncertainty.
\bibliography{references}
\end{document}'''
document = import_source(workspace, source, zipped=True)
assert all(block['zh'] == '' for block in document['state']['blocks'].values())
assert document['state']['blocks'] == document['state']['baseline']
assert all(block['zh'] == '' for block in document['seed']['blocks'])
assert [c['title'] for c in document['seed']['chapters']] == ['Abstract', 'Signal geometry', 'Evidence and uncertainty']
assert request('/api/source', workspace=workspace).decode() == source
target = next(block['id'] for block in document['seed']['blocks'] if block['type'] == 'paragraph' and block['chapter'] == 'abstract')
heading = next(block['id'] for block in document['seed']['blocks'] if block['type'] == 'section')
live = tool('read_manuscript', workspace, full=True)
assert next(b for b in live['blocks'] if b['id'] == target)['zh'] == ''
translation = '我们研究波的几何形状如何影响观测。模型保留 $x^2 + y^2 = 1$ 和引用 \\cite{a}。'
translated = tool('apply_patch', workspace, expected_revision=live['revision'], patches=[
    {'block_id': target, 'language': 'zh', 'old_text': '', 'new_text': translation},
    {'block_id': heading, 'language': 'zh', 'old_text': '', 'new_text': '信号几何'},
])
assert read(workspace)['state']['blocks'][target]['zh'] == translation
assert request('/api/source', workspace=workspace).decode() == source
tool('confirm_translation_alignment', workspace, block_id=target, expected_revision=translated['revision'])
before = read(workspace)
tool('apply_patch', workspace, reject=True, expected_revision=live['revision'], patches=[
    {'block_id': target, 'language': 'zh', 'old_text': '', 'new_text': 'Overwrite'},
])
tool('apply_patch', workspace, reject=True, expected_revision=before['revision'], patches=[
    {'block_id': target, 'language': 'zh', 'old_text': '', 'new_text': 'Overwrite'},
])
assert read(workspace) == before
saved = tool('retain_version', workspace, label='Translated draft', expected_revision=before['revision'])
version_id = saved['checkpoint']['id']
version = tool('read_version', workspace, version_id=version_id)
assert version['state']['blocks'][target]['zh'] == translation
assert version['chapters'][1]['title'] == 'Signal geometry'
tool('apply_patch', workspace, expected_revision=read(workspace)['revision'], patches=[
    {'block_id': heading, 'language': 'en', 'old_text': 'Signal geometry', 'new_text': 'Observation geometry'},
])
assert tool('read_manuscript', workspace)['chapters'][1]['title'] == 'Observation geometry'
assert tool('read_version', workspace, version_id=version_id)['chapters'][1]['title'] == 'Signal geometry'
tool('restore_version', workspace, version_id='original', expected_revision=read(workspace)['revision'])
assert all(block['zh'] == '' for block in read(workspace)['state']['blocks'].values())
assert request('/api/source', workspace=workspace).decode() == source

different = r'''\documentclass{article}\title{Different structure}\author{A. Author}
\begin{document}\maketitle
\section{Questions and assumptions}
Text.
\section*{Open problems}
More text.
\end{document}'''
second = import_source(other, different)
assert [c['title'] for c in second['seed']['chapters']] == ['Questions and assumptions', 'Open problems']
assert all(block['zh'] == '' for block in second['state']['blocks'].values())
before_restart = read(workspace)
subprocess.run(['docker', 'restart', 'gaojian-qa'], check=True, capture_output=True)
for _ in range(60):
    try:
        request('/healthz')
        break
    except Exception:
        time.sleep(.5)
assert read(workspace) == before_restart
assert tool('read_version', workspace, version_id=version_id)['state']['blocks'][target]['zh'] == translation
assert read() == existing
assert request('/api/source', workspace=other).decode() == different
print(json.dumps({'emptyImport': True, 'sourceOutline': True, 'firstTranslationPatch': True,
    'conflictProtection': True, 'versionsAndRestart': True, 'existingDraftPreserved': True,
    'workspace': workspace, 'otherWorkspace': other}))
