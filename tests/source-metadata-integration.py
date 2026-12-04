"""Only run against disposable Shanghai gaojian-metadata-qa (port 17835)."""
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

BASE = 'http://127.0.0.1:17835'
client = urllib.request.build_opener(urllib.request.HTTPCookieProcessor(http.cookiejar.CookieJar()))
workspace = 'main'
checks = []


def request(path, data=None, raw=None, content_type='application/json'):
    path += ('&' if '?' in path else '?') + urllib.parse.urlencode({'workspace': workspace})
    payload = raw if raw is not None else None if data is None else json.dumps(data).encode()
    req = urllib.request.Request(BASE + path, data=payload, headers={'Content-Type': content_type, 'Accept': 'application/json, text/event-stream'})
    try:
        with client.open(req, timeout=30) as response:
            body = response.read()
            return response.status, json.loads(body) if response.headers.get('Content-Type', '').startswith('application/json') else body
    except urllib.error.HTTPError as error:
        return error.code, json.loads(error.read())


def read():
    code, value = request('/api/state?init=1')
    assert code == 200, value
    return value


def action(kind, **args):
    code, value = request('/api/action', {'id': str(uuid.uuid4()), 'kind': kind, **args})
    assert code == 200, (code, value)
    return value


def tool(name, **args):
    code, value = request('/mcp', {'jsonrpc': '2.0', 'id': 1, 'method': 'tools/call', 'params': {'name': name, 'arguments': args}})
    assert code == 200 and not value['result'].get('isError'), value
    return value['result']['structuredContent']['data']


def multipart(fields, filename, content):
    boundary = 'metadata-' + uuid.uuid4().hex
    payload = b''.join((f'--{boundary}\r\nContent-Disposition: form-data; name="{key}"\r\n\r\n{value}\r\n').encode() for key, value in fields.items())
    payload += (f'--{boundary}\r\nContent-Disposition: form-data; name="file"; filename="{filename}"\r\nContent-Type: application/octet-stream\r\n\r\n').encode() + content + f'\r\n--{boundary}--\r\n'.encode()
    return payload, 'multipart/form-data; boundary=' + boundary


def upload(text):
    payload, content_type = multipart({'path': 'main.tex', 'revision': read()['revision'], 'replace': 'true'}, 'main.tex', text.encode())
    code, value = request('/api/files', raw=payload, content_type=content_type)
    assert code == 200, (code, value)
    return value


def node(source):
    return subprocess.run(['docker', 'exec', '-i', 'gaojian-metadata-qa', 'node', '--input-type=module', '-', workspace], input=source, text=True, check=True, capture_output=True).stdout.strip()


def stored_digest():
    return node('''import {getDatabase} from './server/database.mjs';import {createHash} from 'node:crypto';const db=getDatabase();
const rows=[db.prepare('SELECT * FROM documents WHERE id=?').get(process.argv[2]),db.prepare('SELECT * FROM checkpoints WHERE workspace_id=? ORDER BY id').all(process.argv[2])];
console.log(createHash('sha256').update(JSON.stringify(rows)).digest('hex'));db.close();''')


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
assert request('/api/workspaces', {'id': workspace, 'name': 'Source metadata QA'})[0] == 200
source = r'''\documentclass{article}
\title{Table replacement specimen}\author{Test Author}
\begin{document}\maketitle
\section{Measurements}\label{sec:measurements}

\begin{table}\caption{Measured values}\begin{tabular}{cc}Signal & Value \\ A & 1\end{tabular}\end{table}
\label{tab:measurements}

Measured signals depend on geometry.
\section{Interpretation}\label{sec:interpretation}

The real component precedes the polar form
\begin{equation}z=a+jb\label{eq:signal}\end{equation}
where $a$ and $b$ are real components.
\end{document}'''
archive = io.BytesIO()
with zipfile.ZipFile(archive, 'w') as output:
    output.writestr('main.tex', source)
payload, content_type = multipart({'revision': 0}, 'specimen.zip', archive.getvalue())
code, imported = request('/api/import', raw=payload, content_type=content_type)
assert code == 200, imported
table = next(block['id'] for block in imported['seed']['blocks'] if block['type'] == 'table')
paragraph = next(block['id'] for block in imported['seed']['blocks'] if block['en'].startswith('Measured signals'))
heading = next(block['id'] for block in imported['seed']['blocks'] if block['type'] == 'section')
metas = [block['id'] for block in imported['seed']['blocks'] if block['type'] == 'metadata']
assert len(metas) == 3
summary = tool('read_manuscript', full=True)
assert all(not block['rendered'] and block.get('reference_owner') for block in summary['blocks'] if block['id'] in metas)
assert imported['seed']['refs']['sec:measurements']['block'] == heading
assert imported['seed']['refs']['tab:measurements']['block'] == table
assert request('/api/source')[1].decode() == source
checks.append('imports classify source-only labels and preserve source and reference targets')

tool('apply_patch', patches=[{'block_id': paragraph, 'language': 'zh', 'old_text': '', 'new_text': '测量信号取决于几何关系。'}], expected_revision=read()['revision'])
tool('confirm_translation_alignment', block_id=paragraph, expected_revision=read()['revision'])
cid = str(uuid.uuid4())
action('comment', comment={'id': cid, 'blockId': paragraph, 'lang': 'en', 'quote': 'Measured signals', 'body': 'Check the geometry statement.'})
action('resolve', commentId=cid, resolution='The statement is supported by the model.')
retained = action('checkpoint', label='Before external table replacement')['state']['checkpoint']['id']
tool('add_annotation', model_provider='ChatGPT', block_id=paragraph, language='en', quote='geometry', body='Open current annotation.', expected_revision=read()['revision'])
before = read()
replacement = source.replace('A & 1', 'A & 2')
upload(replacement)
after = read()
assert request('/api/source')[1].decode() == replacement
assert after['state']['comments'] == before['state']['comments']
for block in before['seed']['blocks']:
    assert any(item['id'] == block['id'] for item in after['seed']['blocks'])
    if block['id'] != table:
        assert after['state']['blocks'][block['id']] == before['state']['blocks'][block['id']], block['id']
summary = tool('read_manuscript', full=True)
assert summary['diff_blocks'] == [table], summary['diff_blocks']
assert all(not block['rendered'] for block in summary['blocks'] if block['id'] in metas)
assert after['seed']['refs']['sec:measurements']['block'] == heading
assert request('/api/versions?id=' + retained)[1]['blocks'][table]['en'] == before['state']['blocks'][table]['en']
checks.append('whole-file upload changes only the table and retains bilingual state, notes, results and versions')
upload(replacement)
assert read()['state']['blocks'] == after['state']['blocks']
checks.append('repeated whole-file replacement preserves identities and translations')
replacement_version = action('checkpoint', label='Retain replacement')['state']['checkpoint']['id']

# Simulate an index created before metadata classification, inside QA only.
node('''import {getDatabase} from './server/database.mjs';const db=getDatabase();const id=process.argv[2];
function oldIndex(state){if(!state.sourceManuscript)return;delete state.sourceManuscript.sourceIndexVersion;
 for(const block of state.sourceManuscript.blocks)if(block.type==='metadata'){block.type='paragraph';delete block.referenceOwner;state.baseline[block.id]={en:'',zh:'',sync:'en-updated'};}}
const row=db.prepare('SELECT payload FROM documents WHERE id=?').get(id);const state=JSON.parse(row.payload);oldIndex(state);db.prepare('UPDATE documents SET payload=? WHERE id=?').run(JSON.stringify(state),id);
for(const row of db.prepare('SELECT id,payload FROM checkpoints WHERE workspace_id=?').all(id)){const state=JSON.parse(row.payload);oldIndex(state);db.prepare('UPDATE checkpoints SET payload=? WHERE id=?').run(JSON.stringify(state),row.id);}db.close();''')
stable = stored_digest()
legacy = read()
assert legacy['seed']['sourceIndexVersion'] == 2
assert all(block['type'] == 'metadata' for block in legacy['seed']['blocks'] if block['id'] in metas)
assert legacy['state']['comments'] == after['state']['comments']
assert request('/api/source')[1].decode() == replacement
assert tool('read_manuscript', full=True)['diff_blocks'] == []
historical = request('/api/versions?id=' + replacement_version)[1]
assert historical['_manuscript']['sourceIndexVersion'] == 2
assert all(block['type'] == 'metadata' for block in historical['_manuscript']['blocks'] if block['id'] in metas)
assert tool('read_version', version_id=replacement_version)['review']['changed_blocks'] == [table]
assert stored_digest() == stable, 'Legacy reads must not rewrite the live document or stored versions'
checks.append('legacy live and historical indexes are repaired as read-only projections')

tool('apply_source_patch', scope='full', patches=[{'old_text': 'A & 2', 'new_text': 'A & 3'}], expected_revision=read()['revision'])
assert request('/api/source')[1].decode() == source.replace('A & 1', 'A & 3')
assert read()['state']['comments'] == after['state']['comments']
assert tool('read_manuscript', full=True)['diff_blocks'] == [table]
checks.append('MCP source patches share the same metadata classification and preserve handling results')
action('restore', versionId=retained, expectedRevision=read()['revision'])
assert request('/api/source')[1].decode() == source
assert read()['state']['blocks'][paragraph]['zh'] == '测量信号取决于几何关系。'
assert all(not block['rendered'] for block in tool('read_manuscript', full=True)['blocks'] if block['id'] in metas)
checks.append('restoring a legacy version preserves source labels without restoring blank reading rows')
subprocess.run(['docker', 'restart', 'gaojian-metadata-qa'], check=True, capture_output=True)
for _ in range(80):
    try:
        if request('/healthz')[0] == 200:
            break
    except Exception:
        pass
    time.sleep(.2)
assert request('/api/source')[1].decode() == source
assert all(not block['rendered'] for block in tool('read_manuscript', full=True)['blocks'] if block['id'] in metas)
workspace = 'main'
assert read() == main_before
checks.append('restart and workspace isolation retain repaired rendering and original data')
print(json.dumps({'passed': len(checks), 'checks': checks}))
