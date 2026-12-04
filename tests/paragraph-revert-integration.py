"""Read/write regression coverage for the disposable Shanghai gaojian-qa service only."""
import http.cookiejar
import json
import subprocess
import time
import urllib.error
import urllib.request
import uuid

BASE = 'http://127.0.0.1:17831'
client = urllib.request.build_opener(urllib.request.HTTPCookieProcessor(http.cookiejar.CookieJar()))
checks = []


def request(path, data=None, workspace='main', raw=None, content_type='application/json'):
    path += ('&' if '?' in path else '?') + 'workspace=' + workspace
    body = raw if raw is not None else None if data is None else json.dumps(data).encode()
    req = urllib.request.Request(BASE + path, data=body, headers={'Content-Type': content_type, 'Accept': 'application/json, text/event-stream'})
    try:
        with client.open(req, timeout=30) as response:
            body = response.read()
            return response.status, json.loads(body) if response.headers.get('Content-Type', '').startswith('application/json') else body
    except urllib.error.HTTPError as error:
        return error.code, json.loads(error.read())


def read(path='/api/state?init=1', workspace='main'):
    code, data = request(path, workspace=workspace)
    assert code == 200, (code, data)
    return data


def action(kind, workspace='main', **args):
    code, value = request('/api/action', {'id': str(uuid.uuid4()), 'kind': kind, **args}, workspace)
    assert code == 200, (code, value)
    return value


def tool(name, workspace='main', **args):
    code, value = request('/mcp', {'jsonrpc': '2.0', 'id': 1, 'method': 'tools/call', 'params': {'name': name, 'arguments': args}}, workspace)
    assert code == 200 and not value['result'].get('isError'), (code, value)
    return value['result']['structuredContent']['data']


def edit(block, lang, value, workspace='main'):
    return action('edit', workspace, blockId=block, lang=lang, base=read(workspace=workspace)['state']['blocks'][block][lang], value=value)


def pair(value):
    return {key: value[key] for key in ['en', 'zh']}


for _ in range(70):
    try:
        if request('/healthz')[0] == 200:
            break
    except Exception:
        pass
    time.sleep(.2)
assert request('/api/auth/login', {'username': 'admin', 'password': 'admin123'})[0] == 200
initial = read()
original_source = read('/api/source')
b, other = [item['id'] for item in initial['seed']['blocks'] if item['type'] == 'paragraph'][:2]
base = initial['state']['baseline'][b]
for lang in ['zh', 'en']:
    edit(b, lang, base[lang] + ' Temporary edit.')
    result = edit(b, lang, base[lang])
    assert result['state']['blocks'][b]['sync'] == base['sync'] == 'aligned'
    assert b not in tool('read_manuscript')['diff_blocks']
assert read('/api/source') == original_source
checks.append('English and Chinese edit-undo clear pending flags, diff and preserve exact LaTeX')

edit(b, 'en', base['en'] + ' English change.')
edit(b, 'zh', base['zh'] + ' 中文临时修改。')
result = edit(b, 'zh', base['zh'])
assert result['state']['blocks'][b]['sync'] == 'en-updated'
edit(b, 'zh', base['zh'] + ' 中文修改。')
edit(other, 'en', initial['state']['blocks'][other]['en'] + ' Keep the other paragraph.')
action('comment', comment={'id': str(uuid.uuid4()), 'blockId': b, 'lang': 'zh', 'quote': '', 'body': 'Preserve this annotation'})
before = read()
versions = read('/api/versions')
payload = {'id': str(uuid.uuid4()), 'kind': 'revert', 'blockId': b, 'baselineId': before['state']['checkpoint']['id'], 'baseContent': pair(before['state']['blocks'][b]), 'expectedRevision': before['revision']}
code, receipt = request('/api/action?revert=1', payload)
assert code == 200
assert 'state' not in receipt and receipt['blockId'] == b and receipt['revision'] == before['revision'] + 1
code, reverted = request('/api/action', payload)
assert code == 200 and reverted['revision'] == receipt['revision']
assert receipt['content'] == reverted['state']['blocks'][b]
assert receipt['baseline'] == reverted['state']['baseline'][b]
assert pair(reverted['state']['blocks'][b]) == pair(base)
assert reverted['state']['blocks'][b]['sync'] == 'aligned'
assert reverted['state']['blocks'][other] == before['state']['blocks'][other]
assert reverted['state']['comments'] == before['state']['comments']
assert read('/api/versions') == versions
assert request('/api/action?revert=1', payload)[1] == receipt
checks.append('paragraph cancellation returns the changed block and base; compatible full responses, idempotent retries and unrelated state are preserved')

doc = tool('read_manuscript', full=True)
for text in [base['zh'] + ' MCP edit.', base['zh']]:
    current = next(item for item in doc['blocks'] if item['id'] == b)
    tool('apply_patch', expected_revision=doc['revision'], patches=[{'block_id': b, 'language': 'zh', 'old_text': current['zh'], 'new_text': text}])
    doc = tool('read_manuscript', full=True)
assert next(item for item in doc['blocks'] if item['id'] == b)['sync'] == 'aligned'
code, newer = request('/api/action?revert=1', payload)
assert code == 200 and newer['revision'] == doc['revision'] and 'state' in newer
tool('revert_paragraph', block_id=other, expected_revision=doc['revision'])
assert read('/api/source') == original_source
checks.append('MCP patch round-trips use the same synchronization rules and MCP can cancel a paragraph')

edit(b, 'en', base['en'] + ' Retained English.')
result = edit(b, 'zh', base['zh'] + ' 保留的中文。')
tool('confirm_translation_alignment', block_id=b, expected_revision=result['revision'])
result = action('checkpoint', label='Paragraph reference', expectedRevision=read()['revision'])
retained = result['state']['blocks'][b]
retained_id = result['state']['checkpoint']['id']
versions_before = read('/api/versions')
retained_version = read('/api/versions?id=' + retained_id)
edit(b, 'zh', retained['zh'] + ' More changes.')
result = edit(b, 'en', retained['en'] + ' More changes.')
tool('revert_paragraph', block_id=b, expected_revision=result['revision'])
assert pair(read()['state']['blocks'][b]) == pair(retained)
assert read()['state']['blocks'][b]['sync'] == 'aligned'
assert read('/api/versions') == versions_before
assert read('/api/versions?id=' + retained_id) == retained_version
checks.append('cancellation restores the latest retained version rather than the original import')

stable = read()
for extra, expected in [
    ({'expectedRevision': stable['revision'] - 1}, 409),
    ({'baselineId': 'obsolete', 'expectedRevision': stable['revision']}, 409),
    ({'baseContent': {'en': 'stale', 'zh': 'stale'}, 'expectedRevision': stable['revision']}, 409),
    ({'blockId': 'missing', 'expectedRevision': stable['revision']}, 404),
    ({}, 400),
]:
    code, _ = request('/api/action', {'id': str(uuid.uuid4()), 'kind': 'revert', 'blockId': b, **extra})
    assert code == expected, (code, expected)
    assert read() == stable
checks.append('stale revision, changed checkpoint, changed paragraph and invalid targets cannot overwrite content')

edit(b, 'zh', retained['zh'] + ' 尚未核对。')
result = action('checkpoint', label='Unaligned retained draft', expectedRevision=read()['revision'])
pending = result['state']['blocks'][b]
edit(b, 'zh', pending['zh'] + ' Temporary')
result = edit(b, 'zh', pending['zh'])
assert result['state']['blocks'][b]['sync'] == 'zh-pending'
assert b not in tool('read_manuscript')['diff_blocks']
tool('confirm_translation_alignment', block_id=b, expected_revision=result['revision'])
edit(b, 'zh', pending['zh'] + ' Temporary')
result = edit(b, 'zh', pending['zh'])
assert result['state']['blocks'][b]['sync'] == 'aligned'
checks.append('retained pending work stays pending; explicit alignment survives subsequent edit-undo')

tool('restore_version', version_id='original', expected_revision=read()['revision'])
script = "import {getDatabase} from './server/database.mjs'; const db=getDatabase(); const row=db.prepare(\"SELECT payload FROM documents WHERE id='main'\").get(); const state=JSON.parse(row.payload); state.blocks[" + json.dumps(b) + "].sync='zh-pending'; state.baseline[" + json.dumps(b) + "].sync='zh-pending'; db.prepare(\"UPDATE documents SET payload=? WHERE id='main'\").run(JSON.stringify(state)); db.close();"
subprocess.run(['docker','exec','-i','gaojian-qa','node','--input-type=module','-'],input=script,text=True,check=True,capture_output=True)
assert read()['state']['blocks'][b]['sync'] == 'aligned'
assert read('/api/source') == original_source
before_restart = read()
subprocess.run(['docker','restart','gaojian-qa'],check=True,capture_output=True)
for _ in range(70):
    try:
        if request('/healthz')[0] == 200:
            break
    except Exception:
        pass
    time.sleep(.2)
assert read() == before_restart
checks.append('legacy stale flags normalize on read and remain correct after restart without source changes')

# A small isolated paper for real browser edit/undo/cancel checks.
workspace = str(uuid.uuid4())
assert request('/api/workspaces', {'id': workspace, 'name': '段落撤销验证'})[0] == 200
source = r'''\documentclass{article}
\title{Paragraph restoration}\author{Test Author}
\begin{document}\maketitle
\section{Editing}
A stable paragraph for the editor test.

A second paragraph keeps its own changes.
\end{document}'''
boundary = 'paragraph-' + uuid.uuid4().hex
raw = (f'--{boundary}\r\nContent-Disposition: form-data; name="revision"\r\n\r\n0\r\n'
       f'--{boundary}\r\nContent-Disposition: form-data; name="file"; filename="main.tex"\r\nContent-Type: application/octet-stream\r\n\r\n' + source + f'\r\n--{boundary}--\r\n').encode()
code, ui = request('/api/import', workspace=workspace, raw=raw, content_type='multipart/form-data; boundary=' + boundary)
assert code == 200
ui_block = next(item['id'] for item in ui['seed']['blocks'] if item['type'] == 'paragraph')
result = edit(ui_block, 'zh', '这是一段用于验证编辑器的正文。', workspace)
tool('confirm_translation_alignment', workspace, block_id=ui_block, expected_revision=result['revision'])
action('checkpoint', workspace, label='UI reference', expectedRevision=read(workspace=workspace)['revision'])
action('comment', workspace, comment={'id':str(uuid.uuid4()),'blockId':ui_block,'lang':'zh','quote':'正文','body':'保留此批注'})
print(json.dumps({'passed':len(checks),'checks':checks,'uiWorkspace':workspace,'uiBlock':ui_block},ensure_ascii=False,indent=2))
