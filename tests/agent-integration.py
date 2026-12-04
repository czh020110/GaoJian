"""Run only against the disposable Docker application on port 17831."""
import base64
import http.cookiejar
import io
import json
import threading
import time
import urllib.error
import urllib.request
import uuid
import zipfile
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

BASE = 'http://127.0.0.1:17831'
jar = http.cookiejar.CookieJar()
client = urllib.request.build_opener(urllib.request.HTTPCookieProcessor(jar))
checks = []


def request(path, value=None, headers=None, raw=None):
    data = raw if raw is not None else None if value is None else json.dumps(value).encode()
    req = urllib.request.Request(BASE + path, data=data,
                                 headers={'Accept': 'application/json, text/event-stream', 'Content-Type': 'application/json', **(headers or {})})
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


def read(path='/api/state?init=1'):
    code, value = request(path)
    assert code == 200, (path, code, value)
    return value


def action(kind, **arguments):
    code, value = request('/api/action', {'id': str(uuid.uuid4()), 'kind': kind, **arguments})
    assert code == 200, (code, value)
    return value


def tool(name, arguments):
    result = read_tool(name, arguments)
    assert not result.get('isError'), result
    return json.loads(result['content'][0]['text'])


def read_tool(name, arguments):
    code, result = request('/mcp', {'jsonrpc': '2.0', 'id': 1, 'method': 'tools/call',
                                  'params': {'name': name, 'arguments': arguments}})
    assert code == 200, result
    return result['result']


class Model(BaseHTTPRequestHandler):
    def log_message(self, *args):
        pass

    def do_GET(self):
        self.send_response(200)
        self.send_header('Content-Type', 'application/json')
        self.end_headers()
        self.wfile.write(json.dumps({'data': [{'id': 'qa-responses'}, {'id': 'qa-chat'}]}).encode())

    def do_POST(self):
        value = json.loads(self.rfile.read(int(self.headers['Content-Length'])))
        assert self.headers.get('Authorization') == 'Bearer qa-secret-key'
        if 'tools' not in value:
            self.send_response(200)
            self.send_header('Content-Type', 'application/json')
            self.end_headers()
            self.wfile.write(json.dumps({'output_text': 'QA 会话', 'choices': [{'message': {'content': 'QA 会话'}}]}).encode())
            return
        assert 'tools' in value and all('browser' not in json.dumps(item) for item in value['tools'])
        advertised = [item['function']['name'] if 'function' in item else item['name'] for item in value['tools']]
        assert 'apply_patch' in advertised and 'update_paragraph' not in advertised
        is_chat = self.path.endswith('/chat/completions')
        history = value['messages'] if is_chat else value['input']
        results = [json.loads(item['content'] if is_chat else item['output']) for item in history
                   if item.get('role') == 'tool' or item.get('type') == 'function_call_output']
        step = len(results)
        latest = next((item for item in reversed(results) if isinstance(item, dict) and 'revision' in item), {})
        if value['model'] == 'qa-stop':
            time.sleep(1)
        if value['model'] == 'qa-annotation-answer':
            if step == 0:
                name, args = 'read_manuscript', {'block_ids': ['b004']}
            elif step in [1, 2]:
                note = next(item for item in results[0]['comments'] if item['body'] == 'QA human question: what does RMS mean?' and not item.get('resolvedAt'))
                name, args = 'resolve_annotation', {'comment_id': note['id'], 'expected_revision': latest['revision']}
                if step == 2:
                    assert results[1]['status'] == 400
                    args['resolution'] = 'RMS means root mean square. This question asks for an explanation.'
            else:
                name, args = None, None
        elif value['model'] == 'qa-disallowed':
            name, args = ('update_paragraph', {}) if step == 0 else (None, None)
        elif step == 0:
            name, args = 'read_manuscript', {'block_ids': ['b004']}
        elif step == 1:
            block = results[0]['blocks'][0]
            context = block['en'][-80:]
            name, args = 'apply_patch', {'patches': [{'block_id': 'b004', 'language': 'en', 'old_text': context,
                                                     'new_text': context + ' QA agent edit.'}], 'expected_revision': latest['revision']}
        elif step == 2:
            name, args = 'add_annotation', {'model_provider': 'ChatGPT', 'block_id': 'b004', 'language': 'en', 'quote': 'QA agent edit.',
                                           'body': 'QA agent annotation', 'expected_revision': latest['revision']}
        elif step == 3:
            name, args = 'update_annotation', {'comment_id': results[2]['comment_id'], 'body': 'QA updated annotation',
                                              'expected_revision': latest['revision']}
        elif step == 4:
            name, args = 'resolve_annotation', {'comment_id': results[2]['comment_id'], 'resolution': 'Verified exact source',
                                               'expected_revision': latest['revision']}
        elif step == 5:
            name, args = 'list_versions', {}
        elif step == 6:
            name, args = 'read_version', {'version_id': 'original'}
        elif step == 7:
            name, args = 'read_activity', {}
        elif step == 8:
            name, args = 'export_latex', {}
        else:
            name, args = None, None
        self.send_response(200)
        self.send_header('Content-Type', 'application/json' if is_chat else 'text/event-stream')
        self.end_headers()
        try:
            if is_chat:
                message = {'role': 'assistant', 'content': None,
                           'tool_calls': [{'id': 'call-' + str(step), 'type': 'function',
                                           'function': {'name': name, 'arguments': json.dumps(args)}}]} if name else {'role': 'assistant', 'content': 'QA edits and annotations completed.'}
                self.wfile.write(json.dumps({'choices': [{'finish_reason': 'tool_calls' if name else 'stop', 'message': message}]}).encode())
            else:
                assert value['store'] is False and value['stream'] is True
                if value['model'] == 'qa-incomplete':
                    self.wfile.write(b'data: {"type":"response.output_text.delta","delta":"Partial answer"}\n\n')
                    return
                output = [{'type': 'function_call', 'call_id': 'call-' + str(step), 'name': name, 'arguments': json.dumps(args)}] if name else [{'type': 'message', 'role': 'assistant', 'content': [{'type': 'output_text', 'text': 'QA edits and annotations completed.'}]}]
                if not name:
                    self.wfile.write(b'data: {"type":"response.output_text.delta","delta":"QA edits and annotations completed."}\n\n')
                terminal = ('data: ' + json.dumps({'type': 'response.completed', 'response': {'status': 'completed', 'output': output}}) + '\n\n').encode().replace(b'\n', b'\r\n')
                self.wfile.write(terminal[:-1])
                self.wfile.flush()
                time.sleep(.02)
                self.wfile.write(terminal[-1:])
        except (BrokenPipeError, ConnectionResetError):
            pass


def wait_session(session_id):
    for _ in range(150):
        value = read('/api/agent/chat?id=' + session_id)
        if not value['session']['run_id']:
            return value
        time.sleep(.15)
    raise AssertionError('Agent did not finish')


server = ThreadingHTTPServer(('0.0.0.0', 17832), Model)
threading.Thread(target=server.serve_forever, daemon=True).start()
try:
    for _ in range(60):
        try:
            if request('/healthz')[0] == 200:
                break
        except Exception:
            pass
        time.sleep(.5)
    assert request('/api/auth/login', {'username': 'admin', 'password': 'admin123'})[0] == 200
    doc = read()
    legacy = read('/api/state?since=' + str(doc['revision']))
    assert legacy['seed']['formatVersion'] == 3
    assert [item['title'] for item in legacy['seed']['chapters']] == ['Abstract', 'Measurements', 'Results']
    current = read('/api/state?since=' + str(doc['revision']) + '&format=3&manuscript=' + doc['state']['manuscriptId'])
    assert current['unchanged'] is True
    checks.append('legacy cached browser receives upgraded manuscript metadata at unchanged revision')
    original = doc['seed']['original']
    assert doc['seed']['metadata']['authors'] == 'Jane Doe and John Smith'
    abstract = next(item for item in doc['seed']['blocks'] if item['chapter'] == 'abstract' and item['type'] == 'paragraph')
    assert 'This example describes a repeatable experiment.' in doc['state']['blocks'][abstract['id']]['en']
    assert doc['state']['blocks'][abstract['id']]['zh'].startswith('本例介绍一项可重复的实验。')
    assert read('/api/source').decode() == original
    assert b'\\begin{abstract}' in read('/api/source?chapter=abstract')
    checks.append('original title, complete authors, abstract, translation and exact source')

    # Reject any invalid range before changing the document or its activity log.
    before = read()
    activity_before = tool('read_activity', {})
    target = before['state']['blocks']['b004']['en']
    valid_patch = {'block_id': 'b004', 'language': 'en', 'old_text': target[:60], 'new_text': target[:60] + ' PATCH-QA'}
    failed = read_tool('apply_patch', {'expected_revision': before['revision'], 'patches': [valid_patch,
        {'block_id': 'b004', 'language': 'zh', 'old_text': 'MISSING-UNIQUE-QA-TEXT', 'new_text': ''}]})
    assert failed.get('isError')
    assert read()['revision'] == before['revision'] and read()['state'] == before['state']
    assert tool('read_activity', {}) == activity_before
    assert read_tool('apply_patch', {'expected_revision': before['revision'] - 1, 'patches': [valid_patch]}).get('isError')
    assert read_tool('apply_patch', {'expected_revision': before['revision'], 'patches': [{**valid_patch, 'language': 'xx'}]}).get('isError')
    patch_action = {'id': str(uuid.uuid4()), 'kind': 'patch', 'expectedRevision': before['revision'], 'patches': [valid_patch]}
    code, applied = request('/api/action', patch_action)
    assert code == 200 and applied['state']['blocks']['b004']['en'] == target[:60] + ' PATCH-QA' + target[60:]
    assert request('/api/action', patch_action)[1]['revision'] == applied['revision']
    tool('apply_patch', {'expected_revision': applied['revision'], 'patches': [{**valid_patch, 'old_text': target[:60] + ' PATCH-QA', 'new_text': target[:60]}]})
    assert read('/api/source').decode() == original
    emptied = tool('apply_patch', {'expected_revision': read()['revision'], 'patches': [
        {'block_id': 'b004', 'language': 'en', 'old_text': target, 'new_text': ''}]})
    tool('apply_patch', {'expected_revision': emptied['revision'], 'patches': [
        {'block_id': 'b004', 'language': 'en', 'old_text': '', 'new_text': target}]})
    assert read('/api/source').decode() == original
    checks.append('atomic partial patches, empty targets, exact source preservation, revision conflicts, input validation and idempotent retries')

    human_id = str(uuid.uuid4())
    action('comment', comment={'id': human_id, 'blockId': 'b004', 'lang': 'en', 'quote': '',
                               'body': 'Human origin QA', 'origin': 'ai', 'actor': 'AI forged'})
    assert next(c for c in read()['state']['comments'] if c['id'] == human_id)['origin'] == 'human'
    tool('update_annotation', {'comment_id': human_id, 'body': 'Human annotation updated by AI', 'expected_revision': read()['revision']})
    assert next(c for c in read()['state']['comments'] if c['id'] == human_id)['origin'] == 'human'
    checks.append('annotation origin is assigned by the server and retained when another author edits it')

    assert request('/api/preferences', {'theme': 'light', 'lightBackground': 'white', 'darkBackground': 'slate'})[0] == 200
    assert all(read('/api/preferences')['appearance'][key] == value for key, value in {'theme': 'light', 'lightBackground': 'white', 'darkBackground': 'slate'}.items())
    assert request('/api/preferences', {'theme': 'dark', 'lightBackground': 'invalid', 'darkBackground': 'black'})[0] == 400
    assert read('/api/preferences')['appearance']['lightBackground'] == 'white'
    checks.append('appearance settings persist independent light and dark backgrounds and reject invalid palettes')

    config = {'provider': 'api', 'baseUrl': 'http://host.docker.internal:17832/v1', 'apiKey': 'qa-secret-key',
              'protocol': 'responses', 'model': 'qa-responses'}
    assert request('/api/agent/settings', config)[0] == 200
    visible = read('/api/agent/settings')
    assert visible['hasApiKey'] and 'qa-secret-key' not in json.dumps(visible)
    assert len(read('/api/agent/settings?models=1')['models']) == 2
    assert 'read_manuscript' in visible['systemPrompt']
    session_id = request('/api/agent/chat', {'operation': 'new'})[1]['id']
    assert request('/api/agent/chat', {'sessionId': session_id, 'text': 'Please complete the QA edits.'})[0] == 200
    completed = wait_session(session_id)
    assert not any(item['role'] == 'error' for item in completed['messages']), completed['messages']
    calls = [item for item in completed['messages'] if item['role'] == 'tool']
    assert len(calls) == 9 and all(item['status'] == 'completed' and item.get('transport') == 'mcp' and item.get('server') == 'gaojian' for item in calls), calls
    doc = read()
    comment = next(item for item in doc['state']['comments'] if item['body'] == 'QA updated annotation')
    assert comment['resolvedAt'] and not comment.get('archivedIn') and comment['origin'] == 'ai'
    assert 'QA agent edit.' in doc['state']['blocks']['b004']['en']
    doc = action('annotation', commentId=comment['id'], body='AI annotation edited by human')
    assert next(c for c in read()['state']['comments'] if c['id'] == comment['id'])['origin'] == 'ai'
    checks.append('Responses SSE agent reads, edits, adds/updates/completes annotations and reads history through tools')

    doc = action('checkpoint', label='QA completed annotations', expectedRevision=doc['revision'])
    version_id = doc['state']['checkpoint']['id']
    assert next(item for item in doc['state']['comments'] if item['id'] == comment['id'])['archivedIn'] == version_id
    snapshot = read('/api/versions?id=' + version_id)
    archived = next(item for item in snapshot['comments'] if item['id'] == comment['id'])
    assert archived['resolvedAt'] and not archived.get('archivedIn') and archived['origin'] == 'ai'
    assert read_tool('update_annotation', {'comment_id': comment['id'], 'status': 'open', 'expected_revision': doc['revision']})['isError']
    checks.append('green completion remains before checkpoint; retained version owns completed annotation')

    config.update(protocol='chat-completions', model='qa-chat', apiKey='')
    assert request('/api/agent/settings', config)[0] == 200
    second = request('/api/agent/chat', {'operation': 'new'})[1]['id']
    assert request('/api/agent/chat', {'sessionId': second, 'text': 'Exercise Chat Completions tools.'})[0] == 200
    assert not any(item['role'] == 'error' for item in wait_session(second)['messages'])
    checks.append('Chat Completions compatibility with the same complete tool loop')

    for protocol in ['responses', 'chat-completions']:
        question_id = str(uuid.uuid4())
        action('comment', comment={'id': question_id, 'blockId': 'b004', 'lang': 'en', 'quote': '',
                                  'body': 'QA human question: what does RMS mean?'})
        before_answer = read()['state']['blocks']
        config.update(protocol=protocol, model='qa-annotation-answer')
        assert request('/api/agent/settings', config)[0] == 200
        answer_session = request('/api/agent/chat', {'operation': 'new'})[1]['id']
        assert request('/api/agent/chat', {'sessionId': answer_session, 'text': 'Answer the human question without editing the manuscript.'})[0] == 200
        answered = wait_session(answer_session)
        calls = [item for item in answered['messages'] if item['role'] == 'tool']
        assert len(calls) == 3 and calls[1]['result']['status'] == 400 and calls[2]['status'] == 'completed', calls
        assert all(item['transport'] == 'mcp' for item in calls)
        handled = next(item for item in read()['state']['comments'] if item['id'] == question_id)
        assert handled['origin'] == 'human' and handled['resolvedBy'] == 'AI · admin' and 'root mean square' in handled['resolution']
        assert read()['state']['blocks'] == before_answer
    checks.append('both internal agent protocols enforce human results over MCP, recover from missing results and answer without paper edits')

    config.update(protocol='responses', model='qa-disallowed')
    request('/api/agent/settings', config)
    revision_before = read()['revision']
    forbidden = request('/api/agent/chat', {'operation': 'new'})[1]['id']
    request('/api/agent/chat', {'sessionId': forbidden, 'text': 'Exercise unadvertised tool rejection.'})
    forbidden_messages = wait_session(forbidden)['messages']
    assert any(item['role'] == 'tool' and item['status'] == 'error' for item in forbidden_messages)
    assert read()['revision'] == revision_before
    checks.append('agent only exposes patch editing and rejects unadvertised replacement tools')

    config.update(protocol='responses', model='qa-incomplete')
    request('/api/agent/settings', config)
    incomplete = request('/api/agent/chat', {'operation': 'new'})[1]['id']
    request('/api/agent/chat', {'sessionId': incomplete, 'text': 'Exercise interrupted stream.'})
    interrupted = wait_session(incomplete)['messages']
    assert any(item['role'] == 'error' for item in interrupted)
    assert not any(item.get('streaming') for item in interrupted)
    config.update(model='qa-stop')
    request('/api/agent/settings', config)
    stoppable = request('/api/agent/chat', {'operation': 'new'})[1]['id']
    request('/api/agent/chat', {'sessionId': stoppable, 'text': 'Exercise stopping.'})
    assert request('/api/agent/chat', {'sessionId': stoppable, 'text': 'Concurrent send'})[0] == 409
    request('/api/agent/chat', {'operation': 'stop', 'sessionId': stoppable})
    assert any(item['role'] == 'error' for item in wait_session(stoppable)['messages'])
    checks.append('incomplete stream handling, stop and concurrent-send protection')

    source = r'''\documentclass{article}
% \title{Commented title must be ignored}
\title{Ocean Study}
\author{Ada Lovelace\thanks{Funding} \and Alan Turing}
\begin{document}\maketitle
\begin{abstract}This is the actual imported abstract.\end{abstract}
\section{Motivation}
An imported paragraph with a citation \cite{newref}.
\input{sections/method}
\bibliography{references}
\end{document}'''
    archive = io.BytesIO()
    with zipfile.ZipFile(archive, 'w') as zipped:
        zipped.writestr('project/main.tex', source)
        zipped.writestr('project/sections/method.tex', r'\section{Method} New method. \begin{equation}x^2=1\label{eq:new}\end{equation}')
        zipped.writestr('project/references.bib', '@article{newref,title={New Reference},author={Other Author},year={2026}}')
    boundary = 'qa-boundary-' + uuid.uuid4().hex
    payload = (f'--{boundary}\r\nContent-Disposition: form-data; name="revision"\r\n\r\n{read()["revision"]}\r\n'
               f'--{boundary}\r\nContent-Disposition: form-data; name="file"; filename="other-paper.zip"\r\nContent-Type: application/zip\r\n\r\n').encode() + archive.getvalue() + f'\r\n--{boundary}--\r\n'.encode()
    code, imported = request('/api/import', raw=payload, headers={'Content-Type': 'multipart/form-data; boundary=' + boundary})
    assert code == 200, (code, imported)
    assert imported['seed']['metadata']['title'] == 'Ocean Study'
    assert imported['seed']['metadata']['authors'] == 'Ada Lovelace, Alan Turing'
    assert [item['title'] for item in imported['seed']['chapters']] == ['Abstract', 'Motivation', 'Method']
    assert 'actual imported abstract' in read('/api/source?chapter=abstract').decode()
    assert read('/api/source').decode() == imported['seed']['original']
    assert 'New Reference' in read('/api/source?chapter=references').decode()
    assert request('/api/agent/chat', {'sessionId': session_id, 'text': 'Must not edit another paper'})[0] == 409
    assert read('/api/versions?id=' + version_id)['_manuscript']['metadata']['shortTitle'] == 'Calibration and Repeatability'
    assert request('/api/action', {'id': str(uuid.uuid4()), 'kind': 'edit', 'manuscriptId': 'initial', 'blockId': 'b001', 'lang': 'en', 'base': 'Ocean Study', 'value': 'wrong paper'})[0] == 409
    checks.append('generic ZIP import, input expansion, metadata, chapter sources, bibliography and cross-paper isolation')

    doc = action('restore', versionId='original', expectedRevision=read()['revision'])
    assert read('/api/source').decode() == original
    assert len(read('/api/agent/chat')['sessions']) >= 4
    green = action('comment', comment={'id': str(uuid.uuid4()), 'blockId': abstract['id'], 'lang': 'en', 'quote': 'Ship detection', 'body': 'QA green annotation'})
    action('resolve', commentId=green['state']['comments'][-1]['id'], resolution='QA verified')
    checks.append('version restore across imports preserves original source and conversation history')
    print(json.dumps({'passed': len(checks), 'checks': checks}, indent=2))
finally:
    server.shutdown()
    server.server_close()
