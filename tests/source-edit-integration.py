"""Source editing regression checks. Disposable Shanghai gaojian-qa only."""
import http.cookiejar
import io
import json
import subprocess
import time
import urllib.error
import urllib.request
import uuid
import zipfile

BASE = 'http://127.0.0.1:17831'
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


def tool(name, expected=None, **args):
    code, response = request('/mcp', {'jsonrpc': '2.0', 'id': 1, 'method': 'tools/call', 'params': {'name': name, 'arguments': args}})
    assert code == 200, response
    result = response['result']
    assert bool(result.get('isError')) == bool(expected), result
    data = result['structuredContent']['data']
    if expected:
        assert data['status'] == expected, data
    return data


def source(scope='full', chapter=None):
    return read('/api/source' + ('?file=references.bib' if scope == 'bib' else '?chapter=' + chapter if scope == 'chapter' else '')).decode()


def draft(value, scope='full', chapter=None):
    key = 'chapter:' + chapter if scope == 'chapter' else scope
    saved = read()['state'].get('sourceDrafts', {}).get(key)
    current = source(scope, chapter)
    return action('source_draft', sourceScope=scope, chapter=chapter, base=saved['base'] if saved else current, draftBase=saved['value'] if saved else current, value=value)


def apply(scope='full', chapter=None, expected=200):
    doc = read()
    key = 'chapter:' + chapter if scope == 'chapter' else scope
    return action('source_apply', sourceScope=scope, chapter=chapter, value=doc['state']['sourceDrafts'][key]['value'], expectedRevision=doc['revision'], expected=expected)


def discard(scope='full', chapter=None):
    doc = read()
    key = 'chapter:' + chapter if scope == 'chapter' else scope
    action('source_discard', sourceScope=scope, chapter=chapter, value=doc['state']['sourceDrafts'][key]['value'], expectedRevision=doc['revision'])


for _ in range(80):
    try:
        if request('/healthz')[0] == 200:
            break
    except Exception:
        pass
    time.sleep(.2)
assert request('/api/auth/login', {'username': 'admin', 'password': 'admin123'})[0] == 200

# Exercise the actual example's existing identities and translations, not just synthetic inputs.
original = read()
original_source = source()
title = original['seed']['metadata']['title']
updated = original_source.replace(title, title + ' (source QA)', 1)
assert updated != original_source
draft(updated)
assert source() == original_source
apply()
live = read()
assert source() == updated
assert set(original['state']['blocks']).issubset(set(live['state']['blocks']) | set(live['state'].get('removedBlocks', {})))
for bid, content in original['state']['blocks'].items():
    actual = live['state']['blocks'].get(bid) or live['state']['removedBlocks'][bid]['content']
    assert actual['zh'] == content['zh'], bid
assert 'source QA' in live['seed']['metadata']['title']
assert len(live['state'].get('removedBlocks', {})) == 0, list(live['state'].get('removedBlocks', {}))
tool('restore_version', version_id='original', expected_revision=live['revision'])
assert source() == original_source and not read()['state'].get('sourceManuscript')
checks.append('the real manuscript reparses without losing block identities or translations; original version restores exactly')

main_before = read()
workspace = str(uuid.uuid4())
code, created = request('/api/workspaces', {'id': workspace, 'name': '源码编辑验证'})
assert code == 200, (code, created)
tex = r'''\documentclass{article}
\title{Source editing}\author{Jane Doe}
\begin{document}\maketitle
\begin{abstract}A paper for source editing.\end{abstract}
\section{Methods}
The first paragraph preserves its translation and annotation.

The second paragraph contains a removable sentence.
\begin{equation}\label{eq:identity}x^2+y^2=1\end{equation}
\section{Evidence}
Independent evidence uses \cite{refA} and Eq.~\ref{eq:identity}.
\bibliography{references}
\end{document}'''
bib = '@article{refA,title={Original reference},author={A. Author},year={2026}}'
archive = io.BytesIO()
with zipfile.ZipFile(archive, 'w') as z:
    z.writestr('main.tex', tex)
    z.writestr('references.bib', bib)
    z.writestr('diagram.png', b'qa-asset')
boundary = 'source-' + uuid.uuid4().hex
raw = (f'--{boundary}\r\nContent-Disposition: form-data; name="revision"\r\n\r\n0\r\n'
       f'--{boundary}\r\nContent-Disposition: form-data; name="file"; filename="paper.zip"\r\nContent-Type: application/zip\r\n\r\n').encode() + archive.getvalue() + f'\r\n--{boundary}--\r\n'.encode()
code, imported = request('/api/import', raw=raw, content_type='multipart/form-data; boundary=' + boundary)
assert code == 200, imported
method = next(item for item in imported['seed']['chapters'] if item['title'] == 'Methods')['id']
first = next(item for item in imported['seed']['blocks'] if item['en'].startswith('The first'))
second = next(item for item in imported['seed']['blocks'] if item['en'].startswith('The second'))
evidence = next(item for item in imported['seed']['blocks'] if item['en'].startswith('Independent evidence'))
for block, translation in [(first, '第一段译文。'), (second, '第二段译文。')]:
    action('edit', blockId=block['id'], lang='zh', base='', value=translation)
    action('align', blockId=block['id'])
cid = str(uuid.uuid4())
action('comment', comment={'id': cid, 'blockId': second['id'], 'lang': 'en', 'quote': 'removable sentence', 'body': '保留这条人工批注'})
original_version = action('checkpoint', label='Source reference', expectedRevision=read()['revision'])['state']['checkpoint']['id']
before = read()
draft(tex.replace('Source editing', 'Revised source').replace('Jane Doe', 'Jane Doe and John Smith'))
assert source() == tex and read()['state']['blocks'] == before['state']['blocks']
result = apply()
assert result['seed']['metadata']['title'] == 'Revised source'
assert result['seed']['metadata']['authors'] == 'Jane Doe and John Smith'
assert result['seed']['assetId'] == imported['seed']['assetId']
after = read()['state']
assert after['comments'] == before['state']['comments']
assert after['checkpoint'] == before['state']['checkpoint']
assert after['sourceBaseline'] == {'tex': tex, 'bib': before['seed']['bib']}
retained = before['state']['baseline']
assert after['baseline'].keys() == retained.keys()
for block_id, content in retained.items():
    expected = content.copy()
    actual = after['baseline'][block_id].copy()
    # The first edit can initialize attribution on the live baseline.
    expected.pop('changeTracking', None)
    actual.pop('changeTracking', None)
    assert actual == expected, block_id
assert after['blocks'][first['id']]['zh'] == '第一段译文。'
checks.append('full source changes title and authors atomically while preserving translated blocks, annotations, baseline and assets')

current = source()
draft(current.replace('\\end{document}', ''))
stable = read()
apply(expected=400)
assert read() == stable and source() == current
discard()
draft(current.replace('Jane Doe and John Smith}', 'Jane Doe and John Smith'))
apply(expected=400)
assert source() == current
discard()
checks.append('incomplete document environments and unbalanced braces preserve autosaved drafts without changing the working manuscript')

section = source('chapter', method)
draft(section.replace('Methods', 'Revised Methods').replace('first paragraph', 'first revised paragraph'), 'chapter', method)
action('edit', blockId=evidence['id'], lang='en', base=evidence['en'], value=evidence['en'] + ' Outside edit.')
apply('chapter', method)
current = read()
assert current['state']['blocks'][first['id']]['en'].startswith('The first revised')
assert current['state']['blocks'][first['id']]['zh'] == '第一段译文。' and current['state']['blocks'][first['id']]['sync'] == 'en-updated'
assert current['state']['blocks'][evidence['id']]['en'].endswith('Outside edit.')
assert next(item for item in current['seed']['chapters'] if item['id'] == method)['title'] == 'Revised Methods'
cached = read('/api/state?since=' + str(current['revision']) + '&format=3&manuscript=' + current['state']['manuscriptId'])
assert 'seed' in cached
assert read('/api/state?since=' + str(current['revision']) + '&format=3&manuscript=' + current['state']['manuscriptId'] + '&structure=' + current['state']['structureId'])['unchanged']
checks.append('chapter edits update outline and preserve unrelated concurrent text; browsers receive the changed source structure')

draft(source('chapter', method) + '\n% Draft note\n', 'chapter', method)
active = read()['state']['blocks'][first['id']]['en']
action('edit', blockId=first['id'], lang='en', base=active, value=active + ' Concurrent change.')
stable = read()
apply('chapter', method, expected=409)
assert read() == stable
discard('chapter', method)
draft(source() + '\n% First draft\n')
stable = read()
action('source_draft', expected=409, sourceScope='full', base=source(), draftBase=source(), value='stale writer')
assert read() == stable
discard()
checks.append('both changed source and conflicting draft writers are rejected without overwriting either side')

before_insert = read()
tool('apply_source_patch', scope='full', patches=[{'old_text': '\\section{Evidence}', 'new_text': '\\section{New results}\nA new result paragraph.\n\n\\section{Evidence}'}], expected_revision=before_insert['revision'])
current = read()
new = next(item for item in current['seed']['blocks'] if item['en'] == 'A new result paragraph.')
assert new['id'].startswith('src-') and current['state']['blocks'][new['id']]['zh'] == ''
assert current['state']['baseline'][new['id']]['en'] == ''
assert current['seed']['refs']['eq:identity']['block'] in current['state']['blocks']
assert current['state']['blocks'][evidence['id']]['en'].endswith('Outside edit.')
tool('apply_source_patch', scope='full', patches=[{'old_text': second['en'], 'new_text': ''}], expected_revision=current['revision'])
current = read()
assert second['id'] not in current['state']['blocks']
assert current['state']['removedBlocks'][second['id']]['content']['zh'] == '第二段译文。'
assert next(item for item in current['state']['comments'] if item['id'] == cid)['blockId'] == second['id']
assert any(item['id'] == second['id'] for item in tool('read_manuscript', full=True)['removed_blocks'])
checks.append('structural MCP patches add chapters and empty translations; removed paragraphs retain translations and human annotations')

latex_before_bib = source()
new_bib = bib.replace('Original reference', 'Updated reference') + '\n@book{refB,title={New reference},author={B. Author},year={2025}}'
draft(new_bib, 'bib')
apply('bib')
assert source() == latex_before_bib and source('bib') == new_bib
assert read()['seed']['bibliography']['refB']['title'] == 'New reference'
assert read()['seed']['bibEdited'] is True
tool('apply_source_patch', scope='bib', patches=[{'old_text': 'Updated reference', 'new_text': 'Verified reference'}], expected_revision=read()['revision'])
stable = read()
tool('apply_source_patch', expected=409, scope='full', patches=[{'old_text': 'NOT PRESENT', 'new_text': 'reject'}], expected_revision=stable['revision'])
tool('apply_source_patch', expected=409, scope='full', patches=[{'old_text': 'Jane Doe', 'new_text': 'stale'}], expected_revision=stable['revision'] - 1)
assert read() == stable
checks.append('BibTeX editing updates references without touching LaTeX; MCP patches are exact, atomic and revision guarded')

version_id = action('checkpoint', label='Edited source retained', expectedRevision=read()['revision'])['state']['checkpoint']['id']
saved_source, saved_bib, saved = source(), source('bib'), read()
snapshot = tool('read_version', version_id=version_id)
assert snapshot['state']['sourceManuscript']['bibEdited']
tool('restore_version', version_id=original_version, expected_revision=saved['revision'])
assert source() == tex and source('bib') == bib and read()['state']['blocks'][second['id']]['zh'] == '第二段译文。'
tool('restore_version', version_id=version_id, expected_revision=read()['revision'])
assert source() == saved_source and source('bib') == saved_bib
assert tool('read_version', version_id=version_id) == snapshot
draft(saved_source + '\n% Persisted draft\n')
before_restart = read()
subprocess.run(['docker', 'restart', 'gaojian-qa'], check=True, capture_output=True)
for _ in range(80):
    try:
        if request('/healthz')[0] == 200:
            break
    except Exception:
        pass
    time.sleep(.2)
assert read() == before_restart and source() == saved_source
discard()
checks.append('source structure, bibliography, removed translations, historical versions and unapplied drafts survive restore and restart')

ui_workspace = workspace
workspace = 'main'
assert read() == main_before
print(json.dumps({'passed': len(checks), 'checks': checks, 'uiWorkspace': ui_workspace, 'chapter': method, 'firstBlock': first['id']}, ensure_ascii=False, indent=2))
