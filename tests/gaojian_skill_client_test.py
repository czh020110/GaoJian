"""MCP transport and removed-update-command tests; never access a real workspace."""
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
import importlib.util
import json
from pathlib import Path
import subprocess
import sys
import tempfile
import threading
import unittest

sys.dont_write_bytecode = True
source = Path(__file__).resolve().parents[1] / 'skills/gaojian/scripts/gaojian.py'
spec = importlib.util.spec_from_file_location('gaojian_client', source)
client = importlib.util.module_from_spec(spec)
spec.loader.exec_module(client)


class Handler(BaseHTTPRequestHandler):
    def log_message(self, *_):
        pass

    def do_GET(self):
        self.server.requests.append(('GET', self.path))
        self.send_response(405)
        self.end_headers()

    def do_POST(self):
        self.server.requests.append(('POST', self.path))
        message = json.loads(self.rfile.read(int(self.headers['Content-Length'])))
        self.server.messages.append((message, {k.lower(): v for k, v in self.headers.items()}))
        if self.server.redirect:
            self.send_response(307)
            self.send_header('Location', '/must-not-follow')
            self.end_headers()
            return
        if message['method'] == 'notifications/initialized':
            self.send_response(202); self.end_headers(); return
        if message['method'] == 'initialize':
            result = {'protocolVersion': '2025-11-25', 'serverInfo': {'name': 'fake', 'version': '1'}, 'capabilities': {'tools': {}}}
        elif message['method'] == 'tools/list':
            cursor = message.get('params', {}).get('cursor')
            result = {'tools': [{'name': 'first' if not cursor else 'second', 'inputSchema': {'type': 'object'}}]}
            if not cursor:
                result['nextCursor'] = 'page-two'
        else:
            result = {'structuredContent': {'data': {'ok': True}}}
        response = {'jsonrpc': '2.0', 'id': message['id'], 'result': result}
        self.send_response(200)
        self.send_header('Content-Type', 'text/event-stream')
        self.send_header('Mcp-Session-Id', 'test-session')
        self.end_headers()
        self.wfile.write(('id: prime\ndata:\n\nevent: message\ndata: ' + json.dumps(response) + '\n\n').encode())


class ClientTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.saved_root = client.ROOT
        client.ROOT = Path(self.temp.name).resolve() / 'gaojian'
        client.ROOT.mkdir()
        self.server = ThreadingHTTPServer(('127.0.0.1', 0), Handler)
        self.server.requests, self.server.messages, self.server.redirect = [], [], False
        self.thread = threading.Thread(target=self.server.serve_forever, daemon=True)
        self.thread.start()
        self.settings = {'server_url': 'http://127.0.0.1:%s/mcp' % self.server.server_port, 'api_key': 'my-local-secret', 'model_provider': 'Gemini'}
        client.save_json(client.ROOT / 'config.json', self.settings)
        client.save_json(client.ROOT / 'state.json', {'workspace_id': 'some-local-choice'})
        (client.ROOT / 'SKILL.md').write_text('old standard')
        (client.ROOT / 'scripts').mkdir()
        (client.ROOT / 'scripts/gaojian.py').write_bytes(source.read_bytes())

    def installed_files(self):
        return {str(path.relative_to(client.ROOT)): path.read_bytes()
                for path in client.ROOT.rglob('*') if path.is_file()}

    def tearDown(self):
        self.server.shutdown(); self.server.server_close(); self.thread.join()
        client.ROOT = self.saved_root
        self.temp.cleanup()

    def test_sse_negotiation_empty_events_and_tool_pagination(self):
        mcp = client.MCP(self.settings)
        self.assertEqual(set(mcp.tools()), {'first', 'second'})
        self.assertEqual(mcp.call('second'), {'ok': True})
        self.assertEqual(self.server.messages[0][0]['method'], 'initialize')
        for _, headers in self.server.messages[1:]:
            self.assertEqual(headers['mcp-protocol-version'], '2025-11-25')
            self.assertEqual(headers['mcp-session-id'], 'test-session')

    def test_removed_sync_command_has_no_network_or_file_effect(self):
        (client.ROOT / 'personal.txt').write_text('keep')
        before = self.installed_files()
        result = subprocess.run([sys.executable, str(client.ROOT / 'scripts/gaojian.py'), 'sync'],
                                capture_output=True, text=True, timeout=10)
        self.assertEqual(result.returncode, 2)
        self.assertIn('invalid choice', result.stderr)
        self.assertNotIn(self.settings['api_key'], result.stdout + result.stderr)
        self.assertEqual(self.server.requests, [])
        self.assertEqual(self.installed_files(), before)

    def test_mcp_reads_do_not_modify_installation_or_fetch_standard_package(self):
        before = self.installed_files()
        mcp = client.MCP(self.settings)
        self.assertEqual(mcp.call('first'), {'ok': True})
        self.assertTrue(self.server.requests)
        self.assertTrue(all(request == ('POST', '/mcp') for request in self.server.requests))
        self.assertEqual(self.installed_files(), before)

    def test_mcp_redirect_is_not_followed(self):
        self.server.redirect = True
        with self.assertRaises(client.SkillError):
            client.MCP(self.settings)
        self.assertEqual(self.server.requests, [('POST', '/mcp')])

    def test_completion_requires_provider_before_write_and_drafts_remain_editable(self):
        mcp = client.MCP(self.settings)
        mcp._tools = {name: {'name': name} for name in ('resolve_annotation', 'update_annotation')}
        before = len(self.server.messages)
        for name, values in [('resolve_annotation', {}), ('update_annotation', {'status': 'completed'}),
                             ('resolve_annotation', {'model_provider': 'AI'})]:
            with self.assertRaises(client.SkillError):
                mcp.call(name, values)
        self.assertEqual(len(self.server.messages), before)
        self.assertEqual(mcp.call('resolve_annotation', {'model_provider': 'Hunyuan'}), {'ok': True})
        self.assertEqual(mcp.call('update_annotation', {'resolution': 'Draft only'}), {'ok': True})

    def test_reverted_content_has_no_stale_sync_status(self):
        baseline = {'en': 'unchanged', 'zh': '未变', 'sync': 'aligned'}
        block = {**baseline, 'sync': 'zh-pending', 'baseline': baseline}
        self.assertEqual(client.content_sync(block), 'aligned')


if __name__ == '__main__':
    unittest.main()
