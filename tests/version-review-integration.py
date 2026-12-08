"""Pre-save snapshots and old history recovery. Shanghai gaojian-review-qa only."""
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

BASE = 'http://127.0.0.1:17833'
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
    assert code == 200 and 'result' in value, (code, value)
    result = value['result']
    assert not result.get('isError'), result
    return result['structuredContent']['data']


def note(cid):
    return next(item for item in read()['state']['comments'] if item['id'] == cid)


def human(quote, body, block=None):
    cid = str(uuid.uuid4())
    action('comment', comment={'id': cid, 'blockId': block or paragraph, 'lang': 'en', 'quote': quote, 'body': body})
    return cid


def retain(label):
    return tool('retain_version', label=label, expected_revision=read()['revision'])['checkpoint']['id']


def version(vid):
    return tool('read_version', version_id=vid)


def node(script, *args):
    result = subprocess.run(['docker', 'exec', '-i', 'gaojian-review-qa', 'node', '--input-type=module', '-', workspace, *args], input=script, text=True, check=True, capture_output=True)
    return result.stdout.strip()


def stored_hash(vid):
    return node('''import {getDatabase} from './server/database.mjs';import {createHash} from 'node:crypto';
const db=getDatabase();const row=db.prepare('SELECT payload FROM checkpoints WHERE workspace_id=? AND id=?').get(process.argv[2],process.argv[3]);console.log(createHash('sha256').update(row.payload).digest('hex'));db.close();''', vid)


def simulate_old_snapshot(vid):
    source = tool('read_project_file', path='main.tex', version_id=vid)['content']
    bib = version(vid)['state'].get('sourceManuscript', {}).get('bib', imported['seed']['bib'])
    node('''import {getDatabase} from './server/database.mjs';
const db=getDatabase();const row=db.prepare('SELECT payload FROM checkpoints WHERE workspace_id=? AND id=?').get(process.argv[2],process.argv[3]);
const state=JSON.parse(row.payload);delete state.reviewBase;state.baseline=structuredClone(state.blocks);
if(state.sourceBaseline)state.sourceBaseline={tex:process.argv[4],bib:process.argv[5]};
for(const item of Object.values(state.removedBlocks||{}))item.baseline={en:'',zh:'',sync:'en-updated'};
db.prepare('UPDATE checkpoints SET payload=? WHERE workspace_id=? AND id=?').run(JSON.stringify(state),process.argv[2],process.argv[3]);db.close();''', vid, source, bib)


for _ in range(80):
    try:
        if request('/healthz')[0] == 200:
            break
    except Exception:
        pass
    time.sleep(.2)
assert request('/api/auth/login', {'username': 'admin', 'password': 'admin123'})[0] == 200
main_before = read()
review_workspace = str(uuid.uuid4())
assert request('/api/workspaces', {'id': review_workspace, 'name': 'Version review QA'})[0] == 200
workspace = review_workspace
source = r'''\documentclass{article}
\title{Snapshot Review}\author{Test Author}
\begin{document}\maketitle
\section{Observations}
The old detector measures the signal.

A paragraph to remove later.
\begin{equation}x^2=1\label{eq:sample}\end{equation}
\bibliography{references}
\end{document}'''
archive = io.BytesIO()
with zipfile.ZipFile(archive, 'w') as output:
    output.writestr('main.tex', source)
    output.writestr('references.bib', '@article{a,title={Old source},author={A},year={2026}}')
boundary = 'review-' + uuid.uuid4().hex
raw = (f'--{boundary}\r\nContent-Disposition: form-data; name="revision"\r\n\r\n0\r\n'
       f'--{boundary}\r\nContent-Disposition: form-data; name="file"; filename="review.zip"\r\nContent-Type: application/zip\r\n\r\n').encode() + archive.getvalue() + f'\r\n--{boundary}--\r\n'.encode()
code, imported = request('/api/import', raw=raw, content_type='multipart/form-data; boundary=' + boundary)
assert code == 200, imported
paragraph = next(block['id'] for block in imported['seed']['blocks'] if 'old detector' in block['en'])
equation = next(block['id'] for block in imported['seed']['blocks'] if block['type'] == 'math')
removed = next(block for block in imported['seed']['blocks'] if 'remove later' in block['en'])
tool('apply_patch', patches=[{'block_id': paragraph, 'language': 'zh', 'old_text': '', 'new_text': '旧检测器测量信号。'}], expected_revision=read()['revision'])
tool('confirm_translation_alignment', block_id=paragraph, expected_revision=read()['revision'])
done_human = human('signal', 'What is meant by signal?')
pending = human('old detector', 'Please discuss this wording.')
tool('resolve_annotation', comment_id=done_human, model_provider='ChatGPT', resolution='The received measurement is meant; no text edit is needed.', expected_revision=read()['revision'])
done_ai = tool('add_annotation', model_provider='ChatGPT', block_id=paragraph, language='en', quote='measures', body='Check the terminology.', expected_revision=read()['revision'])['comment_id']
tool('resolve_annotation', comment_id=done_ai, model_provider='ChatGPT', expected_revision=read()['revision'])
tool('update_annotation', comment_id=pending, resolution='A saved, unfinished answer.', expected_revision=read()['revision'])
before_a = read()
a = retain('A - translation')
va = version(a)
assert va['state']['baseline'] == before_a['state']['baseline']
assert va['state']['reviewBase']['checkpoint']['id'] == 'original'
assert va['state']['reviewBase']['mode'] == 'captured'
assert va['review']['open_annotations'] == 1 and va['review']['completed_annotations'] == 2
assert va['state']['blocks'][paragraph]['zh'] == '旧检测器测量信号。' and va['state']['baseline'][paragraph]['zh'] == ''
assert next(item for item in va['state']['comments'] if item['id'] == done_human)['status'] == 'completed'
assert next(item for item in va['state']['comments'] if item['id'] == pending)['resolution'] == 'A saved, unfinished answer.'
assert note(done_human)['archivedIn'] == a and not note(pending).get('archivedIn')
assert read()['state']['baseline'][paragraph]['zh'] == '旧检测器测量信号。'
checks.append('retention captures the pre-save translation diff and human/AI completed notes plus an unfinished result, then only the live draft resets/archives')

tool('apply_patch', patches=[{'block_id': paragraph, 'language': 'en', 'old_text': 'old detector', 'new_text': 'new encoder'},
                            {'block_id': paragraph, 'language': 'zh', 'old_text': '旧检测器', 'new_text': '新编码器'},
                            {'block_id': equation, 'language': 'en', 'old_text': 'x^2', 'new_text': 'x^3'}], expected_revision=read()['revision'])
tool('apply_source_patch', scope='bib', patches=[{'old_text': 'Old source', 'new_text': 'Revised source'}], expected_revision=read()['revision'])
second_done = human('new encoder', 'Check the new wording.')
tool('resolve_annotation', comment_id=second_done, model_provider='ChatGPT', resolution='The terminology was checked.', expected_revision=read()['revision'])
base = request('/api/source')[1].decode()
draft = base + '\n% Pending source draft\n'
action('source_draft', sourceScope='full', base=base, draftBase=base, value=draft)
before_b = read()
b = retain('B - manuscript revision')
vb = version(b)
assert vb['state']['baseline'] == before_b['state']['baseline']
assert vb['state']['sourceBaseline'] == before_b['state']['sourceBaseline']
assert vb['state']['sourceDrafts'] == before_b['state']['sourceDrafts']
assert vb['state']['reviewBase']['checkpoint']['id'] == a
assert vb['review']['completed_annotations'] == 1 and vb['review']['open_annotations'] == 1
assert 'old detector' in vb['state']['baseline'][paragraph]['en'] and 'new encoder' in vb['state']['blocks'][paragraph]['en']
assert 'x^2' in vb['state']['baseline'][equation]['en'] and 'x^3' in vb['state']['blocks'][equation]['en']
assert 'Old source' in vb['state']['sourceBaseline']['bib']
live = read()
assert all(content['en'] == live['state']['baseline'][key]['en'] and content['zh'] == live['state']['baseline'][key]['zh'] for key, content in live['state']['blocks'].items())
assert version(a) == va
assert read() == live
checks.append('English/Chinese/equation/bibliography diffs, source drafts and this-round notes remain in the snapshot; reading it and newer versions never mutate the live document or older versions')

tool('restore_version', version_id=a, expected_revision=read()['revision'])
assert 'reviewBase' not in read()['state']
assert read()['state']['blocks'][paragraph]['en'] == va['state']['blocks'][paragraph]['en']
backup = next(item for item in tool('list_versions') if item['label'].startswith('恢复前自动备份'))
backup_review = version(backup['id'])
assert backup_review['review']['completed_annotations'] == 0 and backup_review['review']['open_annotations'] == 1
assert backup_review['state']['reviewBase']['checkpoint']['id'] == b
tool('apply_patch', patches=[{'block_id': paragraph, 'language': 'en', 'old_text': 'old detector', 'new_text': 'restored detector'}], expected_revision=read()['revision'])
c = retain('C - after restore')
vc = version(c)
assert vc['state']['reviewBase']['checkpoint']['id'] == a
assert vc['state']['baseline'][paragraph]['en'] == va['state']['blocks'][paragraph]['en']
assert version(b) == vb
checks.append('a version retained after restoring A compares to A, while the restored live state starts clean and B keeps its original review')

simulate_old_snapshot(b)
hash_b = stored_hash(b)
legacy_b = version(b)
assert legacy_b['state']['reviewBase']['mode'] == 'reconstructed'
assert legacy_b['state']['baseline'][paragraph]['en'] == va['state']['blocks'][paragraph]['en']
assert legacy_b['state']['baseline'][equation]['en'] == va['state']['blocks'][equation]['en']
assert legacy_b['state']['sourceBaseline']['bib'] == imported['seed']['bib']
assert stored_hash(b) == hash_b
simulate_old_snapshot(c)
legacy_c = version(c)
assert legacy_c['state']['reviewBase']['mode'] == 'reconstructed'
assert legacy_c['state']['reviewBase']['checkpoint']['id'] == a
checks.append('legacy overwritten baselines recover from the documented predecessor or explicit restore target, without rewriting stored checkpoint bytes')

node('''import {getDatabase} from './server/database.mjs';const db=getDatabase();
db.prepare("UPDATE activity SET detail='{}' WHERE workspace_id=? AND kind='restore'").run(process.argv[2]);db.close();''')
hash_c = stored_hash(c)
assert version(c)['state']['reviewBase']['mode'] == 'unavailable'
assert stored_hash(c) == hash_c
assert version(b) == legacy_b
checks.append('an old restore with a missing target is explicitly unavailable rather than compared to a guessed or wrong chronological version')

tool('restore_version', version_id=a, expected_revision=read()['revision'])
removed_note = human('remove later', 'Keep the deletion visible in history.', removed['id'])
tool('apply_source_patch', scope='full', patches=[{'old_text': removed['en'], 'new_text': ''}], expected_revision=read()['revision'])
before_d = read()
assert before_d['state']['removedBlocks'][removed['id']]['baseline']['en'] == removed['en']
d = retain('D - removed paragraph')
vd = version(d)
assert vd['state']['removedBlocks'][removed['id']]['baseline']['en'] == removed['en']
assert removed['id'] in vd['review']['changed_blocks']
assert any(item['id'] == removed_note for item in vd['state']['comments'])
assert read()['state']['removedBlocks'][removed['id']]['baseline']['en'] == ''
checks.append('a fully removed paragraph and its annotation retain their old source/baseline in history while the live deletion baseline resets')

tool('restore_version', version_id=d, expected_revision=read()['revision'])
restored_d = read()['state']
assert 'reviewBase' not in restored_d
assert restored_d['removedBlocks'][removed['id']]['baseline']['en'] == ''
assert all(content['en'] == restored_d['baseline'][key]['en'] and content['zh'] == restored_d['baseline'][key]['zh'] for key, content in restored_d['blocks'].items())
checks.append('restoring a version whose snapshot removed a block restores the clean live state, without keeping that deletion as a pending change')

stable = read()
subprocess.run(['docker', 'restart', 'gaojian-review-qa'], check=True, capture_output=True)
for _ in range(80):
    try:
        if request('/healthz')[0] == 200:
            break
    except Exception:
        pass
    time.sleep(.2)
assert read() == stable and version(d) == vd and version(b) == legacy_b
code, body = request('/api/versions?id=' + d)
assert code == 200 and body['baseline'] == vd['state']['baseline'] and body['_manuscript']
new_source = r'''\documentclass{article}\title{Another manuscript}\begin{document}
\section{Independent topic}
The new paper begins here.
\end{document}'''
boundary = 'another-' + uuid.uuid4().hex
raw = (f'--{boundary}\r\nContent-Disposition: form-data; name="revision"\r\n\r\n{read()["revision"]}\r\n'
       f'--{boundary}\r\nContent-Disposition: form-data; name="file"; filename="main.tex"\r\nContent-Type: application/octet-stream\r\n\r\n'
       + new_source + f'\r\n--{boundary}--\r\n').encode()
code, new_import = request('/api/import', raw=raw, content_type='multipart/form-data; boundary=' + boundary)
assert code == 200, new_import
new_block = next(block['id'] for block in new_import['seed']['blocks'] if 'new paper begins' in block['en'])
tool('apply_patch', patches=[{'block_id': new_block, 'language': 'en', 'old_text': 'begins', 'new_text': 'starts'}], expected_revision=read()['revision'])
e = retain('E - different manuscript')
simulate_old_snapshot(e)
ve = version(e)
assert ve['state']['reviewBase']['mode'] == 'reconstructed'
assert ve['state']['reviewBase']['manuscriptId'] == new_import['state']['manuscriptId']
assert 'begins' in ve['state']['baseline'][new_block]['en'] and 'starts' in ve['state']['blocks'][new_block]['en']
assert version(d) == vd
checks.append('legacy recovery for a new imported paper ignores the automatic backup of the previous paper and preserves manuscript identity')

import_backup = next(item for item in tool('list_versions') if item['label'].startswith('导入前自动备份'))
manual_named_like_backup = retain('恢复前自动备份 · 手动保留')
live_before_expiry = read()
manual_before_expiry = version(manual_named_like_backup)
expired_ids = [backup['id'], import_backup['id']]
flags = node('''import {getDatabase} from './server/database.mjs';
const [workspace,...ids]=process.argv.slice(2);
const db=getDatabase(), old=new Date(Date.now()-49*3600*1000).toISOString();
const flag=db.prepare('SELECT automatic_backup FROM checkpoints WHERE workspace_id=? AND id=?');
const setAge=db.prepare('UPDATE checkpoints SET created_at=? WHERE workspace_id=? AND id=?');
const flags=ids.map(id=>flag.get(workspace,id).automatic_backup);
for(const id of ids) setAge.run(old,workspace,id);
console.log(JSON.stringify(flags)); db.close();''', *expired_ids, manual_named_like_backup)
assert json.loads(flags) == [1, 1, 0]
subprocess.run(['docker', 'restart', 'gaojian-review-qa'], check=True, capture_output=True)
for _ in range(80):
    try:
        if request('/healthz')[0] == 200:
            break
    except Exception:
        pass
    time.sleep(.2)
code, timeline = request('/api/versions?summary=1')
assert code == 200, timeline
remaining = {row['id'] for row in timeline}
assert not remaining.intersection(expired_ids) and manual_named_like_backup in remaining
assert any(row['id'] != manual_named_like_backup and row['label'].startswith('恢复前自动备份') for row in timeline)
for expired in expired_ids:
    assert request('/api/versions?id=' + expired)[0] == 404
assert read() == live_before_expiry and version(manual_named_like_backup) == manual_before_expiry
assert version(d) == vd
checks.append('startup removes expired restore and import backups, preserves recent backup and same-label manual version, and leaves the working draft unchanged')

workspace = 'main'
assert read() == main_before
checks.append('the browser endpoint and MCP share the same review data; history survives restart and remains isolated from the original workspace')
print(json.dumps({'passed': len(checks), 'checks': checks}, ensure_ascii=False, indent=2))
