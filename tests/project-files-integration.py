"""Real file operations, history and MCP. Run only on Shanghai gaojian-files-qa."""
import base64
import http.cookiejar
import io
import json
import subprocess
import time
import urllib.error
import urllib.parse
import urllib.request
import uuid
import zipfile

BASE = 'http://127.0.0.1:17832'
client = urllib.request.build_opener(urllib.request.HTTPCookieProcessor(http.cookiejar.CookieJar()))
workspace = 'main'
checks = []


def request(path, data=None, raw=None, content_type='application/json', anonymous=False, token=None):
    path += ('&' if '?' in path else '?') + 'workspace=' + workspace
    body = raw if raw is not None else None if data is None else json.dumps(data).encode()
    headers = {'Content-Type': content_type, 'Accept': 'application/json, text/event-stream'}
    if token:
        headers['Authorization'] = 'Bearer ' + token
    req = urllib.request.Request(BASE + path, data=body, headers=headers)
    opener = urllib.request.build_opener() if anonymous else client
    try:
        with opener.open(req, timeout=45) as response:
            body = response.read()
            return response.status, json.loads(body) if response.headers.get('Content-Type', '').startswith('application/json') else body, response.headers
    except urllib.error.HTTPError as error:
        return error.code, json.loads(error.read()), error.headers


def read():
    code, value, _ = request('/api/state?init=1')
    assert code == 200, value
    return value


def action(kind, expected=200, **args):
    code, value, _ = request('/api/action', {'id': str(uuid.uuid4()), 'kind': kind, **args})
    assert code == expected, (code, value)
    return value


def tool(name, expected=None, token=None, **args):
    code, value, _ = request('/mcp', {'jsonrpc': '2.0', 'id': 1, 'method': 'tools/call',
                                   'params': {'name': name, 'arguments': args}}, anonymous=bool(token), token=token)
    assert code == 200 and 'result' in value, (code, value)
    result = value['result']
    assert bool(result.get('isError')) == bool(expected), result
    data = result['structuredContent']['data']
    if expected:
        assert data['status'] == expected, data
    return data


def file_url(path, **params):
    return '/api/files?' + urllib.parse.urlencode({'path': path, **params})


def files(deleted=False, version=None):
    code, value, _ = request('/api/files?' + urllib.parse.urlencode({**({'deleted': 1} if deleted else {}), **({'version': version} if version else {})}))
    assert code == 200, value
    return value


def upload(path, payload, replace=False, expected=200, revision=None):
    boundary = 'files-' + uuid.uuid4().hex
    fields = {'path': path, 'revision': str(read()['revision'] if revision is None else revision), 'replace': str(replace).lower()}
    raw = b''.join((f'--{boundary}\r\nContent-Disposition: form-data; name="{name}"\r\n\r\n{value}\r\n').encode() for name, value in fields.items())
    raw += (f'--{boundary}\r\nContent-Disposition: form-data; name="file"; filename="upload.bin"\r\nContent-Type: application/octet-stream\r\n\r\n').encode() + payload + f'\r\n--{boundary}--\r\n'.encode()
    code, value, _ = request('/api/files', raw=raw, content_type='multipart/form-data; boundary=' + boundary)
    assert code == expected, (code, value)
    return value


for _ in range(80):
    try:
        if request('/healthz')[0] == 200:
            break
    except Exception:
        pass
    time.sleep(.2)
assert request('/api/files', anonymous=True)[0] == 401
assert request('/api/auth/login', {'username': 'admin', 'password': 'admin123'})[0] == 200
main_before = read()
assert files()['main'] and any(item['main'] for item in files()['files'])
workspace = str(uuid.uuid4())
assert request('/api/workspaces', {'id': workspace, 'name': 'Files QA'})[0] == 200
assert files()['files'] == []
source = r'''\documentclass{article}
\usepackage{local}
\graphicspath{{figures/}}
\title{Project Resources}\author{Test Author}
\begin{document}\maketitle
\section{Introduction}
Measured signals depend on geometry. We use the observation in \cite{one}.

\input{sections/details}
\begin{figure}
\includegraphics{plot}
\caption{A signal plot.}\label{fig:plot}
\end{figure}
\bibliography{refs,extra}
\end{document}'''
png = base64.b64decode('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aXi8AAAAASUVORK5CYII=')
pdf = b'%PDF-1.4\n1 0 obj<</Type/Catalog>>endobj\n%%EOF'
project = {'main.tex': source.encode(), 'sections/details.tex': b'A second paragraph holds the measurements.',
           'figures/plot.png': png, 'figures/proof.pdf': pdf, 'local.sty': b'\\ProvidesPackage{local}',
           'refs.bib': b'@article{one,title={First source},author={A. Author},year={2026}}',
           'extra.bib': b'@article{two,title={Second source},author={B. Author},year={2025}}',
           'manifest.json': b'{"belongs_to":"the actual project"}', 'notes.md': b'# Source notes',
           'html-preview.html': b'<script>window.stolen=true</script>'}
archive = io.BytesIO()
with zipfile.ZipFile(archive, 'w') as output:
    for path, value in project.items():
        output.writestr(path, value)
boundary = 'import-' + uuid.uuid4().hex
raw = (f'--{boundary}\r\nContent-Disposition: form-data; name="revision"\r\n\r\n0\r\n'
       f'--{boundary}\r\nContent-Disposition: form-data; name="file"; filename="project.zip"\r\nContent-Type: application/zip\r\n\r\n').encode() + archive.getvalue() + f'\r\n--{boundary}--\r\n'.encode()
code, imported, _ = request('/api/import', raw=raw, content_type='multipart/form-data; boundary=' + boundary)
assert code == 200, imported
assert {item['path'] for item in files()['files']} == set(project)
assert request(file_url('manifest.json'))[1] == project['manifest.json']
assert request(file_url('html-preview.html'))[2]['Content-Type'].startswith('text/plain')
assert 'sandbox' in request(file_url('html-preview.html'))[2]['Content-Security-Policy']
assert request(file_url('figures/proof.pdf'))[2]['X-Frame-Options'] == 'SAMEORIGIN'
assert 'sandbox' not in request(file_url('figures/proof.pdf'))[2]['Content-Security-Policy']
checks.append('private real file tree preserves all ZIP files including user manifest/notes; HTML stays inert and PDF preview permits same-origin framing')

paragraph = next(block['id'] for block in imported['seed']['blocks'] if 'Measured signals' in block['en'])
figure = next(block for block in imported['seed']['blocks'] if block['type'] == 'figure')
tool('apply_patch', patches=[{'block_id': paragraph, 'language': 'en', 'old_text': 'Measured signals depend on geometry.', 'new_text': 'Observed signals depend on geometry.'},
                            {'block_id': figure['id'], 'language': 'zh', 'old_text': '', 'new_text': figure['en'].replace('A signal plot.', '信号示意图。')}], expected_revision=read()['revision'])
cid = tool('add_annotation', model_provider='ChatGPT', block_id=paragraph, language='en', quote='Observed signals', body='Check this wording.', expected_revision=read()['revision'])['comment_id']
assert b'Observed signals' in request(file_url('main.tex'))[1]
assert request(file_url('main.tex'))[1] == request('/api/source')[1]
upload('figures/new.png', png)
before = read()
upload('figures/new.png', b'different bytes', expected=409)
upload('new.txt', b'stale revision', revision=before['revision'] - 1, expected=409)
assert read() == before
for path in ['../escape.txt', '/absolute.txt', 'folder\\escape.txt', 'nested/__proto__/x.txt', 'notes.md/child.txt']:
    upload(path, b'bad path', expected=409 if path == 'notes.md/child.txt' else 400)
assert read() == before
checks.append('live main downloads match actual English edits; uploads persist; collisions, stale revisions, traversal and file/directory conflicts reject atomically')

tool('rename_project_file', path='figures/plot.png', new_path='figures/renamed.png', expected_revision=read()['revision'])
current = read()
assert b'\\includegraphics{renamed}' in request('/api/source')[1]
assert 'includegraphics{renamed}' in current['state']['blocks'][figure['id']]['zh']
assert next(item for item in current['state']['comments'] if item['id'] == cid)['body'] == 'Check this wording.'
assert request(file_url('figures/plot.png'))[0] == 404
assert request(file_url('renamed', figure=1))[1] == png
tool('rename_project_file', path='main.tex', new_path='paper.tex', expected_revision=current['revision'])
assert files()['main'] == 'paper.tex' and request(file_url('main.tex'))[0] == 404
assert request(file_url('paper.tex'))[1] == request('/api/source')[1]
tool('delete_project_file', path='paper.tex', expected_revision=read()['revision'], expected=409)
checks.append('asset renaming updates extensionless graphicspath references in both languages, retains annotation IDs, and main renaming preserves the authoritative source')

tool('apply_source_patch', scope='bib', patches=[{'old_text': 'First source', 'new_text': 'Edited library title'}], expected_revision=read()['revision'])
assert b'Edited library title' in request(file_url('refs.bib'))[1]
tool('rename_project_file', path='refs.bib', new_path='literature.bib', expected_revision=read()['revision'])
assert b'\\bibliography{literature,extra}' in request('/api/source')[1]
assert request(file_url('refs.bib'))[0] == 404
upload('literature.bib', b'@article{one,title={Replaced bibliography},author={A. Author},year={2026}}', replace=True)
assert read()['seed']['bibliography']['one']['title'] == 'Replaced bibliography'
assert b'Replaced bibliography' in request(file_url('literature.bib'))[1]
checks.append('bibliography file operations preserve already edited merged data and refresh the rendered citation library without virtual exports resurrecting old files')

base = request('/api/source')[1].decode()
draft = base.replace('Observed signals', 'Draft observed signals')
action('source_draft', sourceScope='full', base=base, draftBase=base, value=draft)
stable = read()
upload('paper.tex', base.encode(), replace=True, expected=409)
tool('rename_project_file', path='figures/renamed.png', new_path='figures/later.png', expected_revision=read()['revision'], expected=409)
assert read() == stable
action('source_discard', sourceScope='full', value=draft, expectedRevision=read()['revision'])
before = read()
upload('paper.tex', b'not a complete document', replace=True, expected=400)
assert read() == before
checks.append('existing source drafts and malformed replacement main files are protected with no manuscript or annotation loss')

replacement = request('/api/source')[1].decode().replace('Observed signals', 'Revised observations').replace('A second paragraph holds the measurements.', r'\input{sections/details}')
upload('paper.tex', replacement.encode(), replace=True)
assert b'Revised observations' in request('/api/source')[1]
assert b'A second paragraph holds the measurements.' in request('/api/source')[1]
assert b'\\input{sections/details}' not in request('/api/source')[1]
assert any(item['id'] == cid for item in read()['state']['comments'])
checks.append('valid replacement main files expand actual project inputs and keep the existing annotation history')

version = tool('retain_version', label='Files before delete', expected_revision=read()['revision'])['checkpoint']['id']
version_listing = files(version=version)
tool('delete_project_file', path='figures/renamed.png', expected_revision=read()['revision'])
assert request(file_url('figures/renamed.png'))[0] == 404
assert any(file['path'] == 'figures/renamed.png' and file.get('deleted') for file in files(deleted=True)['files'])
assert request(file_url('figures/renamed.png', version=version))[1] == png
assert files(version=version)['files'] == version_listing['files']
tool('restore_project_file', path='figures/renamed.png', expected_revision=read()['revision'])
assert request(file_url('figures/renamed.png'))[1] == png
assert not any(file.get('deleted') for file in files(deleted=True)['files'])
code, exported, headers = request('/api/files?export=1')
assert code == 200 and headers['Content-Type'] == 'application/zip'
with zipfile.ZipFile(io.BytesIO(exported)) as output:
    assert output.read('paper.tex') == request('/api/source')[1]
    assert output.read('figures/renamed.png') == png
    assert output.read('manifest.json') == project['manifest.json']
    assert 'figures/plot.png' not in output.namelist() and 'main.tex' not in output.namelist()
    assert b'Replaced bibliography' in output.read('literature.bib')
checks.append('soft delete/restore preserves exact bytes; retained versions retain old paths/content, and full ZIP exports match the live project')

other = str(uuid.uuid4())
assert request('/api/workspaces', {'id': other, 'name': 'Other files QA'})[0] == 200
saved = workspace
workspace = other
assert files()['files'] == [] and request(file_url('figures/renamed.png'))[0] == 404
workspace = saved
script = '''import {createAccessToken} from './server/auth.mjs';
console.log(JSON.stringify(createAccessToken('Files QA',Date.now()+60000,{workspaceId:process.argv[2]})));'''
credential = json.loads(subprocess.run(['docker', 'exec', '-i', 'gaojian-files-qa', 'node', '--input-type=module', '-', workspace], input=script, text=True, check=True, capture_output=True).stdout)
assert tool('list_project_files', token=credential['token'])['main'] == 'paper.tex'
tool('list_project_files', token=credential['token'], workspace_id=other, expected=403)
assert request(file_url('paper.tex'), anonymous=True, token=credential['token'])[0] == 401
chunk = tool('read_project_file', path='figures/renamed.png', encoding='base64', length=10)
assert base64.b64decode(chunk['content']) == png[:10] and chunk['has_more']
second = tool('read_project_file', path='figures/renamed.png', encoding='base64', offset=chunk['next_offset'], length=65536)
assert base64.b64decode(chunk['content']) + base64.b64decode(second['content']) == png
tool('write_project_file', path='data/measurements.csv', content='x,y\n1,2\n', expected_revision=read()['revision'])
assert request(file_url('data/measurements.csv'))[1] == b'x,y\n1,2\n'
tool('write_project_file', path='data/bad.bin', content='%%%not-base64', encoding='base64', expected_revision=read()['revision'], expected=400)
tool('read_project_file', path='../pimaf.sqlite', expected=400)
checks.append('MCP supports paginated text/binary file reads and writes with scoped tokens; workspace boundaries, API cookies and base64 validation are enforced')

state_before_restart = read()
file_before_restart = files()
subprocess.run(['docker', 'restart', 'gaojian-files-qa'], check=True, capture_output=True)
for _ in range(80):
    try:
        if request('/healthz')[0] == 200:
            break
    except Exception:
        pass
    time.sleep(.2)
assert read() == state_before_restart and files() == file_before_restart
assert request(file_url('figures/renamed.png', version=version))[1] == png
tool('restore_version', version_id=version, expected_revision=read()['revision'])
assert request(file_url('data/measurements.csv'))[0] == 404
assert files()['files'] == version_listing['files']
workspace = 'main'
assert read() == main_before
checks.append('files, source, comments and historical assets survive restart; restoring a version restores its complete file tree and other workspaces stay unchanged')
print(json.dumps({'passed': len(checks), 'checks': checks}, ensure_ascii=False, indent=2))
