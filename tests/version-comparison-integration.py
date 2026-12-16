"""Saved-text comparison and block history APIs in an isolated gaojian-compare-qa container."""
import base64
import hashlib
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

BASE = 'http://127.0.0.1:17834'
client = urllib.request.build_opener(urllib.request.HTTPCookieProcessor(http.cookiejar.CookieJar()))
workspace = 'main'
checks = []


def request(path, data=None, raw=None, content_type='application/json'):
    if path != '/api/workspaces':
        path += ('&' if '?' in path else '?') + urllib.parse.urlencode({'workspace': workspace})
    body = raw if raw is not None else None if data is None else json.dumps(data).encode()
    req = urllib.request.Request(BASE + path, data=body, headers={'Content-Type': content_type})
    try:
        with client.open(req, timeout=30) as response:
            body = response.read()
            return response.status, json.loads(body) if response.headers.get('Content-Type', '').startswith('application/json') else body
    except urllib.error.HTTPError as error:
        body = error.read()
        return error.code, json.loads(body) if error.headers.get('Content-Type', '').startswith('application/json') else body


def read():
    code, value = request('/api/state?init=1')
    assert code == 200, value
    return value


def action(kind, **args):
    code, value = request('/api/action', {'id': str(uuid.uuid4()), 'kind': kind, **args})
    assert code == 200, (code, value)
    return value


def comparison(vid):
    code, value = request('/api/versions?comparison=1&id=' + urllib.parse.quote(vid))
    assert code == 200, (code, value)
    return value


def paragraph_history(block_id, manuscript_id):
    return request('/api/versions?' + urllib.parse.urlencode({'paragraph': block_id, 'manuscript': manuscript_id}))


def block_history(block_id, manuscript_id):
    return request('/api/versions?' + urllib.parse.urlencode({'block': block_id, 'manuscript': manuscript_id}))


def digest():
    source = '''import {getDatabase} from './server/database.mjs';import {createHash} from 'node:crypto';
const db=getDatabase();const tables=['documents','checkpoints','activity'];
const rows=tables.map(table=>db.prepare('SELECT * FROM '+table+' WHERE '+(table==='documents'?'id':'workspace_id')+'=? ORDER BY 1').all(process.argv[2]));
console.log(createHash('sha256').update(JSON.stringify(rows)).digest('hex'));db.close();'''
    return subprocess.run(['docker', 'exec', '-i', 'gaojian-compare-qa', 'node', '--input-type=module', '-', workspace],
                          input=source, text=True, check=True, capture_output=True).stdout.strip()


for _ in range(80):
    try:
        if request('/healthz')[0] == 200:
            break
    except Exception:
        pass
    time.sleep(.25)
assert request('/api/versions?comparison=1&id=original')[0] == 401
assert paragraph_history('unknown', 'initial')[0] == 401
assert block_history('unknown', 'initial')[0] == 401
assert request('/api/auth/login', {'username': 'admin', 'password': 'admin123'})[0] == 200
main_before = read()
workspace = str(uuid.uuid4())
assert request('/api/workspaces', {'id': workspace, 'name': 'Comparison QA'})[0] == 200
source = r'''\documentclass{article}
\title{Comparison QA}\author{Test Author}
\begin{document}\maketitle
\section{Observations}
The first detector measures a signal.

A paragraph to remove later.
\begin{equation}x=1\label{eq:sample}\end{equation}
\begin{figure}
\includegraphics[width=0.5\linewidth]{chart.png}
\caption{Detector overview}
\end{figure}
\begin{table}
\setlength{\tabcolsep}{4pt}
\caption{Detector results}
\begin{tabular}{lc}
Model & Score \\
Base & 12
\end{tabular}
\end{table}
\end{document}'''
archive = io.BytesIO()
chart_png = base64.b64decode('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aHMsAAAAASUVORK5CYII=')
with zipfile.ZipFile(archive, 'w') as output:
    output.writestr('main.tex', source)
    output.writestr('chart.png', chart_png)
boundary = 'comparison-' + uuid.uuid4().hex
raw = (f'--{boundary}\r\nContent-Disposition: form-data; name="revision"\r\n\r\n0\r\n'
       f'--{boundary}\r\nContent-Disposition: form-data; name="file"; filename="comparison.zip"\r\nContent-Type: application/zip\r\n\r\n').encode() + archive.getvalue() + f'\r\n--{boundary}--\r\n'.encode()
code, imported = request('/api/import', raw=raw, content_type='multipart/form-data; boundary=' + boundary)
assert code == 200, imported
paragraph = next(block['id'] for block in imported['seed']['blocks'] if 'first detector' in block['en'])
equation = next(block['id'] for block in imported['seed']['blocks'] if block['type'] == 'math')
figure = next(block['id'] for block in imported['seed']['blocks'] if block['type'] == 'figure')
table = next(block['id'] for block in imported['seed']['blocks'] if block['type'] == 'table')
removed = next(block['id'] for block in imported['seed']['blocks'] if 'remove later' in block['en'])
initial = read()['state']
original = comparison('original')
assert original['blocks'][paragraph]['en'] == initial['blocks'][paragraph]['en']
assert original['blocks'][paragraph]['zh'] == ''
assert set(original) == {'version', 'manuscriptId', 'paper', 'blocks', 'assetFiles'}
checks.append('original_and_private_read')

action('edit', blockId=paragraph, lang='en', base=initial['blocks'][paragraph]['en'], value='The retained detector measures a signal.')
action('edit', blockId=paragraph, lang='zh', base='', value='保留版本中的检测器测量信号。')
action('edit', blockId=equation, lang='en', base=initial['blocks'][equation]['en'], value=initial['blocks'][equation]['en'].replace('x=1', 'x=2'))
old_note = str(uuid.uuid4())
action('comment', comment={'id': old_note, 'blockId': paragraph, 'lang': 'en', 'quote': 'retained detector', 'body': 'Check the retained detector.'})
action('resolve', commentId=old_note, resolution='The term was checked.')
version_a = action('checkpoint', label='First retained')['state']['checkpoint']['id']
assert read()['state']['comments'][0]['archivedIn'] == version_a
saved_a = comparison(version_a)
assert saved_a['version']['id'] == version_a and saved_a['version']['label'] == 'First retained'
assert saved_a['blocks'][paragraph]['en'] == 'The retained detector measures a signal.'
assert saved_a['blocks'][paragraph]['zh'] == '保留版本中的检测器测量信号。'
assert 'x=2' in saved_a['blocks'][equation]['en']
assert not any(key in saved_a for key in ['comments', 'baseline', 'reviewBase', 'sourceDrafts'])
code, historical = request('/api/versions?id=' + version_a)
assert code == 200 and 'first detector' in historical['baseline'][paragraph]['en']
assert historical['comments'][0]['resolvedAt'] and historical['comments'][0]['resolution']
checks.append('saved_text_not_historical_review_baseline_or_comments')

before_b = read()['state']
action('edit', blockId=paragraph, lang='en', base=before_b['blocks'][paragraph]['en'], value='The second encoder measures a signal.')
version_b = action('checkpoint', label='Second retained')['state']['checkpoint']['id']
before_c = read()['state']
action('edit', blockId=paragraph, lang='en', base=before_c['blocks'][paragraph]['en'], value='The current encoder measures a bright signal.')
current_note = str(uuid.uuid4())
action('comment', comment={'id': current_note, 'blockId': paragraph, 'lang': 'en', 'quote': 'current encoder', 'body': 'Current annotation.'})
current = read()
assert 'second encoder' in current['state']['baseline'][paragraph]['en']
assert 'current encoder' in current['state']['blocks'][paragraph]['en']
assert 'retained detector' in comparison(version_a)['blocks'][paragraph]['en']
assert 'second encoder' in comparison(version_b)['blocks'][paragraph]['en']
checks.append('arbitrary_version_and_last_are_independent')

stable = digest()
for vid in [version_a, version_b, 'original', version_b, version_a]:
    comparison(vid)
assert request('/api/versions?comparison=1&id=not-a-version')[0] == 404
assert read() == current
assert digest() == stable, 'Comparison reads must never change content, notes, baseline, versions or activity'
assert next(note for note in read()['state']['comments'] if note['id'] == current_note)['body'] == 'Current annotation.'
checks.append('switching_comparisons_is_read_only')

workspace_other = str(uuid.uuid4())
active_workspace = workspace
workspace = workspace_other
assert request('/api/workspaces', {'id': workspace, 'name': 'Other comparison workspace'})[0] == 200
assert request('/api/versions?comparison=1&id=' + version_a)[0] == 404
assert paragraph_history(paragraph, initial['manuscriptId'])[0] == 404
workspace = active_workspace
checks.append('workspace_isolation')

action('restore', versionId=version_a, expectedRevision=read()['revision'])
assert read()['state']['blocks'][paragraph]['en'] == saved_a['blocks'][paragraph]['en']
assert comparison(version_b)['blocks'][paragraph]['en'] == 'The second encoder measures a signal.'
assert comparison(version_a) == saved_a
checks.append('retained_text_stays_stable_after_restore')

manuscript_id = initial['manuscriptId']
code, history = paragraph_history(paragraph, manuscript_id)
assert code == 200 and [entry['version']['id'] for entry in history] == [version_b, version_a]
assert history[0]['baseline']['en'] == saved_a['blocks'][paragraph]['en']
assert history[1]['baseline']['en'] == initial['blocks'][paragraph]['en']
assert history[1]['comparedTo'] == 'V000 · 原始导入'
assert paragraph_history(removed, manuscript_id) == (200, [])
checks.append('paragraph_history_uses_manual_saves_and_original_import')

restored_state = read()['state']
restored_version = action('checkpoint', label='Saved after restore')['state']['checkpoint']['id']
action('edit', blockId=removed, lang='en', base=restored_state['blocks'][removed]['en'], value='An unrelated edit.')
current_en = restored_state['blocks'][paragraph]['en']
action('edit', blockId=paragraph, lang='en', base=current_en, value=r'\label{history-invisible}' + current_en)
skipped = action('checkpoint', label='Only the other paragraph changed')['state']['checkpoint']['id']
current_zh = restored_state['blocks'][paragraph]['zh']
action('edit', blockId=paragraph, lang='zh', base=current_zh, value='只修改中文译文。')
translation_version = action('checkpoint', label='Translation edit')['state']['checkpoint']['id']
action('edit', blockId=paragraph, lang='zh', base='只修改中文译文。', value='未手动保存的草稿。')
unchanged_since_save = read()
stable = digest()
code, history = paragraph_history(paragraph, manuscript_id)
assert code == 200 and [entry['version']['id'] for entry in history] == [translation_version, restored_version, version_b, version_a]
assert history[0]['baseline']['zh'] == current_zh and history[0]['content']['zh'] == '只修改中文译文。'
assert history[0]['comparedTo'] == comparison(skipped)['version']['number']
assert history[1]['baseline']['en'] == comparison(version_b)['blocks'][paragraph]['en']
assert history[1]['content']['en'] == current_en
assert 'An unrelated edit.' not in json.dumps(history)
assert read() == unchanged_since_save and digest() == stable
checks.append('paragraph_history_skips_unrelated_saves_and_draft_tracks_both_languages_without_writes')

action('edit', blockId=paragraph, lang='zh', base='未手动保存的草稿。', value='只修改中文译文。')
original_figure = initial['blocks'][figure]['en']
new_figure = original_figure.replace('width=0.5', 'width=0.75')
action('edit', blockId=figure, lang='en', base=original_figure, value=new_figure)
translated_figure = new_figure.replace('Detector overview', '探测器示意图')
action('edit', blockId=figure, lang='zh', base='', value=translated_figure)
figure_version = action('checkpoint', label='Figure LaTeX update')['state']['checkpoint']['id']
original_table = initial['blocks'][table]['en']
layout_table = original_table.replace('{4pt}', '{6pt}')
action('edit', blockId=table, lang='en', base=original_table, value=layout_table)
table_layout_version = action('checkpoint', label='Table layout only')['state']['checkpoint']['id']
new_table = layout_table.replace('Base & 12', 'Base & 18')
action('edit', blockId=table, lang='en', base=layout_table, value=new_table)
translated_table = new_table.replace('Detector results', '探测器结果')
action('edit', blockId=table, lang='zh', base='', value=translated_table)
table_version = action('checkpoint', label='Bilingual table update')['state']['checkpoint']['id']
action('edit', blockId=figure, lang='en', base=new_figure, value=new_figure.replace('\n', '\n\n'))
action('checkpoint', label='Figure whitespace only')

stable = digest()
code, figures = block_history(figure, manuscript_id)
assert code == 200 and [entry['version']['id'] for entry in figures] == [figure_version]
assert figures[0]['block']['type'] == 'figure'
assert figures[0]['baseline']['en'] == original_figure
assert figures[0]['content']['en'] == new_figure and figures[0]['content']['zh'] == translated_figure
assert request(figures[0]['context']['assetEndpoint'] + '&path=chart.png') == (200, chart_png)
assert request(figures[0]['baselineAssets']['assetEndpoint'] + '&path=chart.png') == (200, chart_png)
code, tables = block_history(table, manuscript_id)
assert code == 200 and [entry['version']['id'] for entry in tables] == [table_version, table_layout_version]
assert tables[0]['block']['type'] == 'table'
assert tables[0]['baseline']['en'] == layout_table and tables[0]['content']['zh'] == translated_table
assert tables[1]['baseline']['en'] == original_table and tables[1]['content']['en'] == layout_table
assert block_history(paragraph, manuscript_id) == (200, history)
assert digest() == stable
checks.append('figure_and_table_history_includes_latex_and_skips_unrelated_saves')

subprocess.run(['docker', 'restart', 'gaojian-compare-qa'], check=True, capture_output=True)
for _ in range(80):
    try:
        if request('/healthz')[0] == 200:
            break
    except Exception:
        pass
    time.sleep(.25)
assert comparison(version_a) == saved_a
assert comparison(version_b)['blocks'][paragraph]['en'] == 'The second encoder measures a signal.'
assert paragraph_history(paragraph, manuscript_id) == (200, history)
workspace = 'main'
assert read() == main_before
checks.append('persistent_versions_and_main_workspace_unchanged')
print(json.dumps({'passed': len(checks), 'checks': checks}))
