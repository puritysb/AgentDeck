"""Contract cases grounded in pinned upstream observer-hooks.md (0a374d167)."""
import importlib.util
import json
import os
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from types import SimpleNamespace
from pathlib import Path
import tempfile
import unittest
from unittest.mock import patch

SOURCE = Path(__file__).parents[1] / 'hermes-agentdeck' / '__init__.py'

def loopback_server(handler):
    # HTTPServer binds a real loopback socket, then looks up its display name.
    # Reverse DNS can outlast the entire test budget on an offline Mac.
    with patch('socket.getfqdn', return_value='localhost'):
        return ThreadingHTTPServer(('127.0.0.1', 0), handler)


class Context:
    def __init__(self): self.hooks = {}
    def register_hook(self, name, callback): self.hooks[name] = callback

class ObserverTests(unittest.TestCase):
    def setUp(self):
        # Minimal public Hermes host contract; the real Plugin Doctor is also
        # used separately against the installed upstream runtime.
        self.host = patch.dict('sys.modules', {'hermes_constants': SimpleNamespace(
            get_hermes_home=lambda: Path(os.environ.get('HERMES_HOME', '~/.hermes')).expanduser())})
        self.host.start()
        spec = importlib.util.spec_from_file_location('observer', SOURCE)
        self.module = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(self.module)
        self.ctx = Context()
        self.module.register(self.ctx)
        self.events = []
        self.patch = patch.object(self.module, '_post', lambda event, payload: self.events.append((event, payload)))
        self.patch.start()
    def tearDown(self):
        self.patch.stop()
        self.host.stop()
    def emit(self, name, **kwargs):
        self.assertIsNone(self.ctx.hooks[name](session_id='conversation-1', platform='cli', **kwargs))

    def test_captured_real_child_callbacks_export_only_one_parent_turn(self):
        capture = json.loads((SOURCE.parents[2] / 'bridge/src/__tests__/fixtures/hermes-live-child.json').read_text())
        for row in capture['callbacks']:
            self.assertIsNone(self.ctx.hooks[row['event']](**row['kwargs']))
        parent = self.module._identity('parent-conversation')
        self.assertEqual(len(self.events), len(capture['events']))
        for (event, payload), expected in zip(self.events, capture['events']):
            self.assertEqual(event, expected['event'])
            self.assertEqual(payload['session_id'], parent)
            actual = {k: v for k, v in payload.items() if k not in ('session_id', 'cwd', 'pid', 'tool_call_id', 'is_error')}
            wanted = {k: v for k, v in expected['payload'].items() if k not in ('session_id', 'cwd', 'pid', 'tool_call_id', 'is_error')}
            self.assertEqual(actual, wanted)
        self.assertEqual(sum(event == 'hermes_stop' for event, _ in self.events), 1)

    def test_two_turns_survive_run_end_and_finalize_once(self):
        self.emit('on_session_start')
        for i in range(2):
            self.emit('pre_llm_call', user_message='hello', model='model-x')
            self.emit('post_llm_call', assistant_response='hi')
            self.emit('on_session_end', completed=True, interrupted=False)
        self.emit('on_session_finalize')
        self.assertEqual([e for e, _ in self.events], ['hermes_session_start', 'hermes_user_prompt_submit', 'hermes_stop', 'hermes_user_prompt_submit', 'hermes_stop', 'hermes_session_end'])

    def test_interruption_stops_without_claiming_session_exit(self):
        self.emit('pre_llm_call')
        self.emit('on_session_end', completed=False, interrupted=True)
        self.assertEqual(self.events[-1][0], 'hermes_stop')
        self.assertTrue(self.events[-1][1]['interrupted'])

    def test_reset_closes_old_identity_not_new(self):
        self.emit('on_session_reset', old_session_id='old', new_session_id='conversation-1')
        self.assertEqual(self.events[0][1]['session_id'], self.module._identity('old'))
        self.events.clear()
        self.emit('on_session_reset')
        self.assertEqual(self.events, [])

    def test_profiles_are_distinct_and_private(self):
        with patch.dict('os.environ', {'HERMES_HOME': '/profile-a'}): a = self.module._identity('same')
        with patch.dict('os.environ', {'HERMES_HOME': '/profile-b'}): b = self.module._identity('same')
        self.assertNotEqual(a, b)
        self.assertNotIn('profile', a)

    def test_children_do_not_create_top_level_rows(self):
        self.emit('subagent_start', child_session_id='conversation-1')
        self.emit('pre_llm_call')
        self.assertEqual(self.events, [])

    def test_payload_is_allowlisted_and_bounded(self):
        self.emit('pre_tool_call', tool_name='memory', args={'secret': 'do-not-export'}, conversation_history=['private'])
        payload = self.events[-1][1]
        self.assertNotIn('args', payload)
        self.assertNotIn('conversation_history', payload)
        self.assertEqual(payload['tool_name'], 'memory')
        self.emit('pre_llm_call', user_message='x' * 10000)
        self.assertEqual(len(self.events[-1][1]['prompt']), 8192)

    def test_ci_evidence_is_normalized_private_and_matches_tool_end(self):
        secret = "private-api-token"
        args = {"command": "gh run watch 42 --repo example/project --interval 2", "background": True,
                "api_key": secret, "workdir": "/private/workspace"}
        self.emit('pre_tool_call', tool_name='terminal', args=args, tool_call_id=secret)
        start = self.events[-1][1]
        self.assertEqual(start['ci_wait_intent'], {"kind": "ci", "provider": "github-actions", "mode": "watch",
                                                 "runId": 42, "repo": "example/project"})
        self.assertTrue(start['ci_wait_background'])
        self.emit('post_tool_call', tool_name='terminal', args=args, tool_call_id=secret,
                  status='success', result={"secret": secret}, error_message=secret)
        end = self.events[-1][1]
        self.assertEqual(start['tool_call_id'], end['tool_call_id'])
        self.assertFalse(end['is_error'])
        self.assertNotIn(secret, json.dumps([start, end]))
        self.assertNotIn('command', start)
        self.assertNotIn('args', start)
        self.assertNotIn('result', end)
        self.assertNotIn('ci_wait_intent', end)

    def test_ci_commands_fail_closed_and_arguments_never_leak(self):
        for command in ('gh auth login --with-token', 'gh run watch 42; echo secret',
                        'TOKEN=secret gh run watch 42', 'gh run watch $(secret)',
                        'gh run watch 42 --repo secret=value', 'gh run watch',
                        'gh run watch 9007199254740992', 'gh pr checks 1',
                        'gh run watch 42 --unknown secret', 'gh run watch 42 | cat',
                        'gh run watch 42 > /private/log', 'x' * 16385):
            self.emit('pre_tool_call', tool_name='terminal', args={'command': command}, tool_call_id='a')
            payload = self.events[-1][1]
            self.assertNotIn('ci_wait_intent', payload, command)
            self.assertNotIn('args', payload)
            self.assertNotIn('tool_input', payload)
        self.emit('pre_tool_call', tool_name='memory', args={'command': 'gh run watch 42'}, tool_call_id='a')
        self.assertNotIn('ci_wait_intent', self.events[-1][1])

    def test_ci_pr_identity_and_explicit_background_boolean(self):
        for command, expected in (
            ('gh pr checks https://github.com/example/project/pull/4 --watch', {'repo': 'example/project', 'pr': 4}),
            ('gh --repo example/project pr checks topic/ci --watch', {'repo': 'example/project', 'ref': 'topic/ci'}),
            ('gh pr checks --watch', {}),
        ):
            self.emit('pre_tool_call', tool_name='terminal', args={'command': command, 'background': 1}, tool_call_id='a')
            payload = self.events[-1][1]
            self.assertEqual(payload['ci_wait_intent'], {"kind": "ci", "provider": "github-actions", "mode": "watch", **expected})
            self.assertFalse(payload['ci_wait_background'])
        self.emit('pre_tool_call', tool_name='terminal', args={'command': 'gh pr checks https://github.com/example/project/pull/4 --repo other/project --watch'}, tool_call_id='a')
        self.assertNotIn('ci_wait_intent', self.events[-1][1])

    def test_missing_tool_id_never_invents_a_ci_invocation(self):
        for value in (None, '', 'x' * 16385, 42):
            self.emit('pre_tool_call', tool_name='terminal', args={'command': 'gh run watch 42'}, tool_call_id=value)
            self.assertNotIn('tool_call_id', self.events[-1][1])
            self.assertNotIn('ci_wait_intent', self.events[-1][1])
        first = self.module._tool_id('one', 'same')
        self.assertNotEqual(first, self.module._tool_id('two', 'same'))

    def test_upstream_error_status_clears_wait_without_exporting_error_text(self):
        for status in ('error', 'blocked', 'cancelled', 'timeout', 'ok', None):
            self.emit('post_tool_call', tool_name='terminal', tool_call_id='a', status=status, error_message='secret')
            payload = self.events[-1][1]
            self.assertEqual(payload['is_error'], status in ('error', 'blocked', 'cancelled', 'timeout'))
            self.assertNotIn('secret', json.dumps(payload))

    def test_payload_names_the_hosting_process(self):
        # One-shot mode hard-exits without on_session_finalize; the daemon
        # closes the conversation when this pid is gone.
        self.emit('on_session_start')
        self.assertEqual(self.events[-1][1]['pid'], os.getpid())
        self.assertEqual(self.events[-1][1]['platform'], 'cli')
        self.assertEqual(self.events[-1][1]['project_name'], 'Hermes (cli)')

    def test_gateway_tools_without_platform_keep_conversation_context(self):
        # Observed in real API-server tool work on Hermes 0a374d167: only
        # session/turn callbacks carry platform; tool callbacks omit it.
        self.ctx.hooks['on_session_start'](session_id='gateway', platform='api_server')
        self.ctx.hooks['pre_tool_call'](session_id='gateway', tool_name='terminal')
        self.ctx.hooks['post_tool_call'](session_id='gateway', tool_name='terminal')
        for _, payload in self.events:
            self.assertEqual(payload['platform'], 'api_server')
            self.assertEqual(payload['project_name'], 'Hermes (api_server)')
            self.assertEqual(payload['cwd'], '')
        self.ctx.hooks['on_session_finalize'](session_id='gateway')
        self.assertEqual(self.module._CONTEXT, {})

    def test_orphan_tool_does_not_guess_cli_context(self):
        self.ctx.hooks['pre_tool_call'](session_id='unknown', tool_name='terminal')
        payload = self.events[-1][1]
        self.assertNotIn('platform', payload)
        self.assertNotIn('cwd', payload)
        self.assertNotIn('project_name', payload)

    def test_callback_exceptions_are_fail_open(self):
        with patch.object(self.module, '_handle', side_effect=RuntimeError('offline')):
            self.emit('pre_tool_call')

    def test_human_wait_export_is_correlated_and_status_only(self):
        for kind in ('clarify', 'approval', 'sudo'):
            for event in ('on_human_input_request', 'on_human_input_resolved'):
                self.emit(event, kind=kind, request_id='native-id', prompt='PRIVATE PROMPT',
                          answers='PRIVATE ANSWER', outcome='PRIVATE OUTCOME', options=['allow'])
            start, end = [row for row in self.events if row[0] != self.module._ATTENTION_SNAPSHOT][-2:]
            self.assertEqual(start[0], 'hermes_human_input_request')
            self.assertEqual(end[0], 'hermes_human_input_resolved')
            self.assertEqual(start[1]['attention_id'], end[1]['attention_id'])
            self.assertRegex(start[1]['attention_id'], r'^hermes-input-[a-f0-9]{32}$')
            self.assertEqual(start[1]['kind'], kind)
            exported = json.dumps([start, end])
            for secret in ('native-id', 'PRIVATE', 'allow'):
                self.assertNotIn(secret, exported)

    def test_human_wait_invalid_ids_and_children_claim_nothing(self):
        for request_id in (None, 1, '', ' ', 'x' * 257):
            self.emit('on_human_input_request', kind='clarify', request_id=request_id)
        self.emit('on_human_input_request', kind='smart', request_id='id')
        self.emit('on_human_input_request', kind='clarify', request_id='id', parent_session_id='parent')
        self.assertEqual(self.events, [])
        self.assertNotEqual(self.module._attention_id('one', 'same'), self.module._attention_id('two', 'same'))

    def test_attention_delivery_requires_separate_receiver_capability(self):
        import threading
        received = []
        class Handler(BaseHTTPRequestHandler):
            def log_message(self, *args): pass
            def do_GET(self):
                body = json.dumps({'mode': 'daemon', 'hermesObserver': 1,
                                   'hermesAttention': self.server.attention,
                                   'hermesAttentionSnapshot': self.server.snapshot}).encode()
                self.send_response(200); self.send_header('Content-Length', str(len(body)))
                self.end_headers(); self.wfile.write(body)
            def do_POST(self):
                received.append(self.path)
                self.server.payload = json.loads(self.rfile.read(int(self.headers['Content-Length'])))
                self.send_response(200); self.send_header('Content-Length', '0'); self.end_headers()
        server = loopback_server(Handler)
        server.snapshot = None
        threading.Thread(target=server.serve_forever, daemon=True).start()
        try:
            with tempfile.TemporaryDirectory() as home, patch.object(self.module, '__file__', str(Path(home) / '__init__.py')):
                (Path(home) / 'connection.json').write_text(json.dumps({'port': server.server_port}))
                for capability in (None, True, '1', 1):
                    server.attention = capability
                    received.clear()
                    self.module._deliver('hermes_human_input_request', {})
                    self.module._deliver('hermes_human_input_resolved', {})
                    self.module._deliver('hermes_stop', {})
                    self.assertEqual(received, ([
                        '/hooks/hermes_human_input_request', '/hooks/hermes_human_input_resolved',
                    ] if type(capability) is int and capability == 1 else []) + ['/hooks/hermes_stop'])
                server.snapshot = 1
                received.clear()
                self.emit('on_human_input_request', kind='approval', request_id='native-id', prompt='PRIVATE')
                marker = self.events[-1][1]
                self.module._deliver('hermes_human_input_request', {})
                self.module._deliver(self.module._ATTENTION_SNAPSHOT, marker)
                self.assertEqual(received, ['/hooks/hermes_human_input_snapshot'])
                self.assertEqual(set(server.payload), {'session_id', 'inputs'})
                self.assertEqual(server.payload['inputs'][0]['kind'], 'approval')
                self.assertNotIn('native-id', json.dumps(server.payload))
                self.emit('on_human_input_resolved', kind='approval', request_id='native-id')
                # Even an old queued marker projects the current, cleared state.
                self.module._deliver(self.module._ATTENTION_SNAPSHOT, marker)
                self.assertEqual(server.payload['inputs'], [])
        finally:
            server.shutdown(); server.server_close()

    def test_tracking_is_bounded(self):
        for i in range(600): self.module._remember(self.module._TURNS, str(i), True)
        self.assertEqual(len(self.module._TURNS), 512)
        for i in range(600): self.module._payload({'session_id': str(i), 'platform': 'api_server'})
        self.assertEqual(len(self.module._CONTEXT), 512)

    def test_final_response_waits_for_authoritative_outcome(self):
        self.emit('pre_llm_call')
        self.emit('post_llm_call', assistant_response='interrupted response')
        self.assertEqual(len(self.events), 1)
        self.emit('on_session_end', completed=False, interrupted=True)
        self.assertTrue(self.events[-1][1]['interrupted'])
        self.assertEqual(self.events[-1][1]['last_assistant_message'], 'interrupted response')

    def test_failed_run_is_aborted_not_user_interruption(self):
        self.emit('pre_llm_call')
        self.emit('on_session_end', completed=False, failed=True, interrupted=False)
        self.assertTrue(self.events[-1][1]['aborted'])
        self.assertFalse(self.events[-1][1]['interrupted'])

    def test_explicit_parent_suppresses_child_even_without_spawn_callback(self):
        self.emit('pre_llm_call', parent_session_id='parent')
        self.assertEqual(self.events, [])

    def test_queue_overflow_never_blocks(self):
        self.patch.stop()
        from unittest.mock import Mock
        self.module._WORKER = Mock()
        self.module._WORKER.is_alive.return_value = True
        for i in range(200): self.module._post('hermes_stop', {'session_id': str(i)})
        self.assertEqual(self.module._QUEUE.qsize(), 128)
        self.patch.start()

    def test_explicit_data_directory_never_falls_back_to_default(self):
        with tempfile.TemporaryDirectory() as home, patch.dict(os.environ, {"AGENTDECK_DATA_DIR": home}):
            with patch.object(self.module.Path, "home", side_effect=AssertionError("must not discover default daemon")):
                with self.assertRaises(FileNotFoundError):
                    self.module._deliver("hermes_session_start", {"session_id": "opaque"})

    def test_explicit_selection_refuses_invalid_ports_without_registry_fallback(self):
        with tempfile.TemporaryDirectory() as plugin:
            with patch.object(self.module, '__file__', str(Path(plugin) / '__init__.py')):
                for value in [True, "9120", 0, 65536, 1.5]:
                    (Path(plugin) / 'connection.json').write_text(json.dumps({'port': value}))
                    with patch.object(self.module._HTTP, 'open', side_effect=AssertionError('no network')):
                        self.module._deliver('hermes_stop', {})
                (Path(plugin) / 'connection.json').write_text('{')
                with self.assertRaises(json.JSONDecodeError):
                    self.module._deliver('hermes_stop', {})

    def test_background_processes_are_reported_from_the_registry_until_they_exit(self):
        # Entry shape of tools/process_registry.py ProcessRegistry.list_sessions
        # at the installed upstream (status "running"/"exited", owner_task_id).
        entries = [
            {'session_id': 'proc_a1b2', 'command': 'npm run dev', 'owner_task_id': 'task-1', 'status': 'running', 'uptime_seconds': 3},
            {'session_id': 'proc_c3d4', 'command': 'make', 'owner_task_id': 'task-1', 'status': 'exited', 'exit_code': 0},
        ]
        asked = []
        class Registry:
            def list_sessions(self, task_id=None, session_key=None, include_retained=False):
                asked.append(task_id)
                if isinstance(entries, Exception): raise entries
                return [e for e in entries if e['owner_task_id'] == task_id]
        fake = SimpleNamespace(process_registry=Registry())
        with patch.dict('sys.modules', {'tools': SimpleNamespace(), 'tools.process_registry': fake}), \
                patch.object(self.module, '_poll_background', lambda: None):
            self.emit('pre_llm_call', user_message='start the dev server')
            self.emit('pre_tool_call', tool_name='terminal', task_id='task-1', tool_call_id='c1', args={'command': 'npm run dev', 'background': True})
            self.emit('on_session_end', completed=True, interrupted=False)
            sid = self.module._identity('conversation-1')
            self.assertEqual([e for e, _ in self.events], ['hermes_user_prompt_submit', 'hermes_tool_start', 'hermes_stop', 'hermes_background_snapshot'])
            self.assertEqual(self.events[-1][1], {'session_id': sid, 'items': ['proc_a1b2']})
            self.assertEqual(asked, ['task-1'])
            # Unchanged: nothing new is posted; the poller keeps watching.
            self.events.clear()
            self.assertTrue(self.module._poll_background_once())
            self.assertEqual(self.events, [])
            # An unreadable registry is "could not look": keep the last report.
            entries = RuntimeError('registry busy')
            self.assertTrue(self.module._poll_background_once())
            self.assertEqual(self.events, [])
            # The process exits: an explicit empty snapshot, then nothing to watch.
            entries = [{'session_id': 'proc_a1b2', 'owner_task_id': 'task-1', 'status': 'exited', 'exit_code': 0}]
            self.assertFalse(self.module._poll_background_once())
            self.assertEqual(self.events, [('hermes_background_snapshot', {'session_id': sid, 'items': []})])
        # Without a registry (older Hermes) nothing is claimed at all.
        self.events.clear()
        self.emit('pre_llm_call', user_message='again')
        self.emit('pre_tool_call', tool_name='terminal', task_id='task-2', tool_call_id='c2', args={})
        with patch.dict('sys.modules', {'tools.process_registry': None}):
            self.emit('on_session_end', completed=True, interrupted=False)
        self.assertNotIn('hermes_background_snapshot', [e for e, _ in self.events])

    def test_running_observer_follows_atomic_receiver_port_changes_without_registry(self):
        import threading
        received = []
        class Handler(BaseHTTPRequestHandler):
            def log_message(self, *args): pass
            def do_GET(self):
                body = json.dumps({'mode': 'daemon', 'hermesObserver': 1}).encode()
                self.send_response(200); self.send_header('Content-Length', str(len(body)))
                self.end_headers(); self.wfile.write(body)
            def do_POST(self):
                received.append((self.server.server_port, self.path))
                self.rfile.read(int(self.headers['Content-Length']))
                self.send_response(200); self.send_header('Content-Length', '0'); self.end_headers()
        servers = [loopback_server(Handler) for _ in range(2)]
        workers = [threading.Thread(target=s.serve_forever, daemon=True) for s in servers]
        for worker in workers: worker.start()
        try:
            with tempfile.TemporaryDirectory() as home, patch.object(self.module, '__file__', str(Path(home) / '__init__.py')):
                with patch.dict(os.environ, {'AGENTDECK_DATA_DIR': home}), patch.object(
                    self.module.Path, 'home', side_effect=AssertionError('must not consult registry'),
                ):
                    for server, event in zip(servers, ['hermes_session_start', 'hermes_stop']):
                        pending = Path(home) / 'connection.pending'
                        pending.write_text(json.dumps({'port': server.server_port, 'future': {'keep': True}}))
                        pending.replace(Path(home) / 'connection.json')
                        self.module._deliver(event, {'session_id': 'same-running-observer'})
                self.assertEqual(received, [(servers[0].server_port, '/hooks/hermes_session_start'),
                                            (servers[1].server_port, '/hooks/hermes_stop')])
        finally:
            for server in servers: server.shutdown(); server.server_close()
            for worker in workers: worker.join(timeout=2)

    def test_observer_can_post_via_the_private_unix_socket(self):
        import socketserver
        import threading
        from http.server import BaseHTTPRequestHandler

        if os.name == "nt" or not hasattr(socketserver, "UnixStreamServer"):
            self.skipTest("Unix sockets are unavailable")
        received = []

        class Handler(BaseHTTPRequestHandler):
            def log_message(self, *args): pass

            def do_POST(self):
                received.append((self.path, self.rfile.read(int(self.headers["Content-Length"]))))
                self.send_response(204)
                self.end_headers()

        with tempfile.TemporaryDirectory(dir="/tmp") as directory:
            path = Path(directory) / "owner.sock"
            with socketserver.UnixStreamServer(str(path), Handler) as server:
                worker = threading.Thread(target=server.serve_forever, daemon=True)
                worker.start()
                try:
                    reply = self.module._observer_request(9120, "/hooks/hermes_stop", 1, 1024, path, b"{}")
                    self.assertEqual(reply, b"")
                    self.assertEqual(received, [("/hooks/hermes_stop", b"{}")])
                finally:
                    server.shutdown()
                    worker.join(timeout=2)

    def test_real_loopback_export_requires_receiver_capability(self):
        import threading
        received = []
        supported = [False]
        class Handler(BaseHTTPRequestHandler):
            def log_message(self, *args): pass
            def do_GET(self):
                body = json.dumps({'mode': 'daemon', 'hermesObserver': 1 if supported[0] else 0}).encode()
                self.send_response(200); self.send_header('Content-Length', str(len(body))); self.end_headers(); self.wfile.write(body)
            def do_POST(self):
                received.append((self.path, json.loads(self.rfile.read(int(self.headers['Content-Length'])))))
                self.send_response(200); self.send_header('Content-Length', '0'); self.end_headers()
        server = loopback_server(Handler)
        worker = threading.Thread(target=server.serve_forever, daemon=True); worker.start()
        try:
            with tempfile.TemporaryDirectory() as home, patch.dict(os.environ, {'AGENTDECK_DATA_DIR': ''}), patch.object(self.module.Path, 'home', return_value=Path(home)):
                registry = Path(home) / '.agentdeck'; registry.mkdir()
                (registry / 'daemon.json').write_text(json.dumps({'port': server.server_port}))
                self.module._deliver('hermes_session_start', {'session_id': 'opaque'})
                self.assertEqual(received, [])
                supported[0] = True
                self.module._deliver('hermes_session_start', {'session_id': 'opaque'})
                self.assertEqual(received, [('/hooks/hermes_session_start', {'session_id': 'opaque'})])
                with patch.dict(os.environ, {'AGENTDECK_DATA_DIR': str(registry)}):
                    with patch.object(self.module.Path, 'home', side_effect=AssertionError('explicit directory wins')):
                        self.module._deliver('hermes_stop', {'session_id': 'opaque'})
                self.assertEqual(received[-1][0], '/hooks/hermes_stop')
                # Installed-profile selection reaches Swift without any registry.
                (registry / 'daemon.json').unlink()
                with patch.object(self.module, '__file__', str(Path(home) / '__init__.py')):
                    (Path(home) / 'connection.json').write_text(json.dumps({'port': server.server_port}))
                    self.module._deliver('hermes_user_prompt_submit', {'session_id': 'opaque'})
                    self.assertEqual(received[-1][0], '/hooks/hermes_user_prompt_submit')
                    before = len(received)
                    supported[0] = False
                    self.module._deliver('hermes_stop', {'session_id': 'opaque'})
                    self.assertEqual(len(received), before)
        finally:
            server.shutdown(); server.server_close(); worker.join(timeout=2)

if __name__ == '__main__': unittest.main()
