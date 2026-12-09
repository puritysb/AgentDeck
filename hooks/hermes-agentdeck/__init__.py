"""AgentDeck Hermes observer v2. No hook changes Hermes execution.

v2 reports background processes (terminal background=true) through
`hermes_background_snapshot`, read from Hermes' own process registry at each
run end and every few seconds while any of the session's processes run.

Contract: NousResearch/hermes-agent@0a374d167, hermes.observer.v1.
Network work is serialized by one bounded daemon worker, never in a callback.
Only an AgentDeck daemon advertising hermesObserver is eligible (older/native
receivers must not misclassify these hooks as Claude). No default-port probing.
"""
import atexit
import hashlib
import http.client
import json
import os
from pathlib import Path
import queue
import re
import shlex
import socket
import stat
import sys
import threading
import time
import urllib.request
from collections import OrderedDict
from hermes_constants import get_hermes_home

_QUEUE = queue.Queue(maxsize=128)
_LOCK = threading.RLock()
_WORKER = None
_CHILDREN = OrderedDict()
_TURNS = OrderedDict()
_CONTEXT = OrderedDict()
_ATTENTION = OrderedDict()
_ATTENTION_POLL_SECONDS = 3
_ATTENTION_SNAPSHOT = "hermes_human_input_snapshot"
_MAX_TRACKED = 512
_CI_RULES = json.loads((Path(__file__).parent / "ci-wait-rules.json").read_text())
# Ignore proxy env vars and redirects: observation must stay on loopback.
class _NoRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, *args, **kwargs):
        return None

_HTTP = urllib.request.build_opener(urllib.request.ProxyHandler({}), _NoRedirect())


def _owner_socket(port):
    if sys.platform != "darwin":
        return None
    profile = os.environ.get("AGENTDECK_DATA_DIR")
    if profile:
        directories = [Path(profile) / "adk"]
    else:
        home = Path.home()
        directories = [
            home / ".agentdeck" / "adk",
            home / "Library/Containers/bound.serendipity.agent.deck/Data/adk",
        ]
    for directory in directories:
        try:
            parent = directory.lstat()
            if not stat.S_ISDIR(parent.st_mode) or parent.st_uid != os.getuid() or parent.st_mode & 0o077:
                continue
            for candidate in directory.glob(f"s-{port}-*.sock"):
                name = candidate.name.removeprefix(f"s-{port}-").removesuffix(".sock")
                if not name.isascii() or not name.isdecimal() or int(name) < 1:
                    continue
                try:
                    os.kill(int(name), 0)
                    info = candidate.lstat()
                    if stat.S_ISSOCK(info.st_mode) and info.st_uid == os.getuid():
                        return candidate
                except (OSError, OverflowError):
                    continue
        except OSError:
            continue
    return None


class _OwnerHTTPConnection(http.client.HTTPConnection):
    def __init__(self, path, port, timeout):
        super().__init__("127.0.0.1", port, timeout=timeout)
        self._path = path

    def connect(self):
        self.sock = socket.socket(socket.AF_UNIX, socket.SOCK_STREAM)
        self.sock.settimeout(self.timeout)
        self.sock.connect(os.fspath(self._path))


def _observer_request(port, path, timeout, limit, owner_socket, payload=None):
    method = "GET" if payload is None else "POST"
    headers = {} if payload is None else {"Content-Type": "application/json"}
    if owner_socket is not None:
        connection = _OwnerHTTPConnection(owner_socket, port, timeout)
        try:
            connection.request(method, path, body=payload, headers=headers)
            with connection.getresponse() as response:
                if not 200 <= response.status < 300:
                    raise OSError("AgentDeck rejected the request")
                return response.read(limit)
        finally:
            connection.close()
    request = urllib.request.Request(
        f"http://127.0.0.1:{port}{path}", data=payload, headers=headers, method=method,
    )
    with _HTTP.open(request, timeout=timeout) as response:
        return response.read(limit)


def _identity(sid):
    if not isinstance(sid, str) or not sid.strip():
        return None
    home = str(get_hermes_home().expanduser().resolve())
    return "hermes-" + hashlib.sha256((home + "\0" + sid).encode()).hexdigest()[:32]


def _remember(mapping, key, value):
    mapping[key] = value
    mapping.move_to_end(key)
    while len(mapping) > _MAX_TRACKED:
        mapping.popitem(last=False)


def _text(value, limit=8192):
    return value[:limit] if isinstance(value, str) else ""


def _payload(kwargs, sid=None):
    if kwargs.get("parent_session_id"):
        return None
    identity = _identity(sid or kwargs.get("session_id"))
    if not identity or identity in _CHILDREN:
        return None
    # Real Gateway tool callbacks omit platform. Missing context must not
    # relabel a Gateway conversation as CLI or leak its host's working directory.
    platform = _text(kwargs.get("platform"), 40)
    if platform:
        _remember(_CONTEXT, identity, {
            "cwd": os.getcwd() if platform.lower() == "cli" else "",
            # ASCII only: small board fonts lack U+00B7.
            "project_name": "Hermes (" + platform + ")",
            "platform": platform.lower(),
        })
    return {
        "session_id": identity,
        **_CONTEXT.get(identity, {}),
        "model": _text(kwargs.get("model"), 200),
        # Lets the daemon close the row when this process is gone. One-shot
        # mode (`hermes -z`) hard-exits through os._exit without firing
        # on_session_finalize or atexit, so no event can carry that end.
        "pid": os.getpid(),
    }


def _tool_id(sid, value):
    # Upstream ids can be model-controlled. Never export the original string.
    if not isinstance(value, str) or not value or len(value) > _CI_RULES["maxCommandChars"]:
        return None
    return "hermes-tool-" + hashlib.sha256((sid + "\0" + value).encode()).hexdigest()[:32]


def _attention_id(sid, value):
    # Correlate a wait without exporting a native request ID, prompt or answer.
    if not isinstance(value, str) or not value.strip() or len(value) > 256:
        return None
    return "hermes-input-" + hashlib.sha256((sid + "\0" + value).encode()).hexdigest()[:32]


def _ci_intent(tool, args):
    # Deliberately narrower than the daemon shell grammar: one explicit gh
    # watch only. Shell chains, substitutions, env wrappers and polling loops
    # are not forwarded. Everything is classified locally and then discarded.
    if tool != "terminal" or not isinstance(args, dict):
        return None
    command = args.get("command")
    if not isinstance(command, str) or len(command) > _CI_RULES["maxCommandChars"]:
        return None
    if any(c in command for c in _CI_RULES["forbidden"] + ";|&<>\n\r"):
        return None
    try:
        argv = shlex.split(command, comments=True)
    except ValueError:
        return None
    if not argv or argv.pop(0).split("/")[-1] != "gh":
        return None
    intent = {"kind": "ci", "provider": "github-actions", "mode": "watch"}
    def repository(value):
        return isinstance(value, str) and len(value) <= _CI_RULES["maxIdentityChars"] and re.fullmatch(_CI_RULES["repoPattern"], value)
    def number(value):
        return isinstance(value, str) and re.fullmatch(_CI_RULES["numberPattern"], value) and len(value) <= 16 and int(value) <= _CI_RULES["maxId"]
    def take_repo():
        if argv and argv[0] in ("-R", "--repo"):
            argv.pop(0)
            value = argv.pop(0) if argv else None
        elif argv and argv[0].startswith("--repo="):
            value = argv.pop(0)[7:]
        else:
            return False
        if not repository(value):
            raise ValueError("invalid repository")
        intent["repo"] = value
        return True
    try:
        while take_repo():
            pass
        if len(argv) < 2:
            return None
        group, action = argv.pop(0), argv.pop(0)
        if (group, action) not in (("run", "watch"), ("pr", "checks")):
            return None
        grammar = _CI_RULES["runWatch" if group == "run" else "prChecks"]
        watch = group == "run"
        identity = None
        while argv:
            if take_repo():
                continue
            arg = argv.pop(0)
            if arg == "--watch" and group == "pr":
                watch = True
                continue
            option, equal, value = arg.partition("=")
            if option in grammar["values"]:
                value = value if equal else (argv.pop(0) if argv else None)
                if not value:
                    return None
            elif arg in grammar["switches"]:
                continue
            elif arg.startswith("-") or identity is not None:
                return None
            else:
                identity = arg
        if not watch:
            return None
        if group == "run":
            if not number(identity):
                return None
            intent["runId"] = int(identity)
        elif identity is not None:
            url = re.fullmatch(_CI_RULES["urlPattern"], identity)
            if url:
                if not repository(url[1]) or not number(url[2]) or intent.get("repo", url[1]) != url[1]:
                    return None
                intent.update(repo=url[1], pr=int(url[2]))
            elif number(identity):
                intent["pr"] = int(identity)
            elif (re.fullmatch(_CI_RULES["digitsPattern"], identity) or len(identity) > _CI_RULES["maxIdentityChars"] or
                  not re.fullmatch(_CI_RULES["branchPattern"], identity)):
                return None
            else:
                intent["ref"] = identity
        return intent
    except ValueError:
        return None


def _deliver(event, payload):
    # Resolve every delivery: a daemon restart can move the port.
    connection = Path(__file__).parent / "connection.json"
    try:
        selection = connection.read_text()
    except FileNotFoundError:
        selection = None
    if selection is not None:
        # User-selected loopback port supports sandboxed Swift without reading
        # its container. Invalid/unreadable explicit selection never falls back.
        port = json.loads(selection).get("port")
    else:
        data_dir = os.environ.get("AGENTDECK_DATA_DIR")
        registry = (Path(data_dir).expanduser() if data_dir else Path.home() / ".agentdeck") / "daemon.json"
        info = json.loads(registry.read_text())
        port = info.get("httpPort") or info.get("port")
    if type(port) is not int or not 1 <= port <= 65535:
        return
    owner_socket = _owner_socket(port)
    health = json.loads(_observer_request(port, "/health", 0.2, 65536, owner_socket))
    if health.get("mode") != "daemon" or health.get("hermesObserver") != 1:
        return
    snapshot_cap = health.get("hermesAttentionSnapshot")
    supports_snapshot = type(snapshot_cap) is int and snapshot_cap == 1
    if event == _ATTENTION_SNAPSHOT:
        if not supports_snapshot:
            return
        sid = payload["session_id"]
        # Queue only an identity. An outage must never replay an old wait.
        with _LOCK:
            waits = list(_ATTENTION.get(sid, {}).items())
        payload = {"session_id": sid, "inputs": [
            {"attention_id": request_id, "kind": kind} for request_id, kind in waits
        ]}
    elif event in ("hermes_human_input_request", "hermes_human_input_resolved"):
        capability = health.get("hermesAttention")
        if supports_snapshot or type(capability) is not int or capability != 1:
            return  # Snapshot receivers use one source of truth; Swift gets neither.
    _observer_request(port, "/hooks/" + event, 0.8, 1024, owner_socket, json.dumps(payload).encode())


def _run():
    next_refresh = time.monotonic() + _ATTENTION_POLL_SECONDS
    while True:
        now = time.monotonic()
        if now >= next_refresh:
            next_refresh = now + _ATTENTION_POLL_SECONDS
            with _LOCK:
                for sid in _ATTENTION:
                    if _QUEUE.qsize() >= 64:
                        break  # Leave room for real lifecycle callbacks.
                    _post(_ATTENTION_SNAPSHOT, {"session_id": sid})
        try:
            created, event, payload = _QUEUE.get(timeout=max(0, next_refresh - time.monotonic()))
        except queue.Empty:
            continue
        try:
            # A congested/dead daemon must not replay old working states later.
            if time.monotonic() - created < 5:
                _deliver(event, payload)
        except Exception:
            pass  # Observation never breaks Hermes or retries an old turn.
        finally:
            _QUEUE.task_done()


def _flush():
    # CLI teardown may exit immediately after finalize. Give the worker one
    # bounded second; never keep a broken daemon holding Hermes open.
    deadline = time.monotonic() + 1.0
    while _QUEUE.unfinished_tasks and time.monotonic() < deadline:
        time.sleep(0.01)


def _post(event, payload):
    global _WORKER
    if payload is None or os.environ.get("AGENTDECK_NO_HERMES_HOOKS") == "1":
        return
    with _LOCK:
        if _WORKER is None or not _WORKER.is_alive():
            _WORKER = threading.Thread(target=_run, name="agentdeck-observer", daemon=True)
            _WORKER.start()
            atexit.register(_flush)
        try:
            _QUEUE.put_nowait((time.monotonic(), event, payload))
        except queue.Full:
            pass  # Bounded best effort; daemon expires abandoned state.


_TASKS = OrderedDict()       # identity -> Hermes task_id (tool hooks carry it)
_BACKGROUND = OrderedDict()  # identity -> background process ids last posted
_POLLER = None
_BACKGROUND_POLL_SECONDS = 3


def _clear_attention(sid):
    if _ATTENTION.pop(sid, None):
        _post(_ATTENTION_SNAPSHOT, {"session_id": sid})


def _background_items(task_id):
    """Running background processes this task spawned, read from Hermes' own
    process registry (the same live call its status bar makes). None means
    "could not look", never "none running"."""
    if not task_id:
        return None
    try:
        from tools.process_registry import process_registry
        entries = process_registry.list_sessions(task_id=task_id)
    except Exception:
        return None
    if not isinstance(entries, list):
        return None
    return sorted({e["session_id"] for e in entries
                   if isinstance(e, dict) and e.get("status") == "running"
                   and isinstance(e.get("session_id"), str) and 0 < len(e["session_id"]) <= 256})


def _poll_background_once():
    """Re-read every session that last reported running work; post changes.
    Returns whether any session still has work. Registry reads happen outside
    the observer lock, so a registry call can never wait on a hook callback."""
    with _LOCK:
        watched = [(identity, _TASKS.get(identity)) for identity, items in _BACKGROUND.items() if items]
    still = False
    for identity, task_id in watched:
        items = _background_items(task_id)
        if items is None:
            still = True  # unknown: keep the last report and look again
            continue
        with _LOCK:
            if tuple(items) != _BACKGROUND.get(identity, ()):
                _remember(_BACKGROUND, identity, tuple(items))
                _post("hermes_background_snapshot", {"session_id": identity, "items": items})
        still = still or bool(items)
    return still


def _poll_background():
    global _POLLER
    while True:
        time.sleep(_BACKGROUND_POLL_SECONDS)
        try:
            if _poll_background_once():
                continue
        except Exception:
            pass
        with _LOCK:
            if not any(_BACKGROUND.values()):
                _POLLER = None
                return


def _report_background(identity):
    """At a turn end: post the session's running background processes when
    they differ from the last report, and keep watching while any run."""
    global _POLLER
    items = _background_items(_TASKS.get(identity))
    if items is None:
        return
    with _LOCK:
        if tuple(items) != _BACKGROUND.get(identity, ()):
            _remember(_BACKGROUND, identity, tuple(items))
            _post("hermes_background_snapshot", {"session_id": identity, "items": items})
        if items and (_POLLER is None or not _POLLER.is_alive()):
            _POLLER = threading.Thread(target=_poll_background, name="agentdeck-background", daemon=True)
            _POLLER.start()


def _handle(event, **kwargs):
    if event == "on_session_end":
        _handle_locked(event, **kwargs)
        # Outside the lock: the registry read takes Hermes' own lock.
        payload = _payload(kwargs)
        if payload is not None:
            _report_background(payload["session_id"])
        return
    _handle_locked(event, **kwargs)


def _handle_locked(event, **kwargs):
    # Serialize concurrent callbacks too. A callback has no network I/O and
    # always returns None (pre_llm/pre_tool return values can change behavior).
    with _LOCK:
        if event == "subagent_start":
            child = _identity(kwargs.get("child_session_id"))
            if child:
                _remember(_CHILDREN, child, True)
            return
        if event == "on_session_reset":
            # Gateway reset carries NEW session_id; only old_session_id may
            # close a row here. CLI already emits finalize for the old one.
            old = kwargs.get("old_session_id")
            if old:
                _clear_attention(_identity(old))
                _post("hermes_session_end", _payload(kwargs, old))
                _CONTEXT.pop(_identity(old), None)
                _TASKS.pop(_identity(old), None)
                _BACKGROUND.pop(_identity(old), None)
            return
        payload = _payload(kwargs)
        if payload is None:
            return
        sid = payload["session_id"]
        if event in ("on_human_input_request", "on_human_input_resolved"):
            kind = kwargs.get("kind")
            attention_id = _attention_id(sid, kwargs.get("request_id"))
            if kind not in ("clarify", "approval", "sudo") or attention_id is None:
                return
            # Status only: no prompt, options, command, response or outcome.
            payload.update(kind=kind, attention_id=attention_id)
            _post("hermes_" + event.removeprefix("on_"), payload)
            if event == "on_human_input_request":
                if sid not in _ATTENTION and len(_ATTENTION) >= 32:
                    return
                waits = _ATTENTION.setdefault(sid, {})
                if len(waits) >= 32 and attention_id not in waits:
                    return
                waits[attention_id] = kind
            else:
                waits = _ATTENTION.get(sid)
                if waits is None or waits.get(attention_id) != kind:
                    return
                del waits[attention_id]
                if not waits:
                    del _ATTENTION[sid]
            _post(_ATTENTION_SNAPSHOT, {"session_id": sid})
        elif event == "on_session_start":
            _post("hermes_session_start", payload)
        elif event == "pre_llm_call":
            _clear_attention(sid)
            _remember(_TURNS, sid, {"response": ""})
            payload["prompt"] = _text(kwargs.get("user_message"))
            _post("hermes_user_prompt_submit", payload)
        elif event in ("pre_tool_call", "post_tool_call"):
            task_id = kwargs.get("task_id")
            if isinstance(task_id, str) and task_id:
                _remember(_TASKS, sid, task_id)
            payload["tool_name"] = _text(kwargs.get("tool_name"), 120)
            call_id = _tool_id(sid, kwargs.get("tool_call_id"))
            if call_id:
                payload["tool_call_id"] = call_id
                if event == "pre_tool_call":
                    intent = _ci_intent(kwargs.get("tool_name"), kwargs.get("args"))
                    if intent:
                        payload["ci_wait_intent"] = intent
                        payload["ci_wait_background"] = kwargs["args"].get("background") is True
                else:
                    # Pinned upstream emits an authoritative terminal status.
                    # A tool error clears the wait, never invents a CI failure.
                    payload["is_error"] = kwargs.get("status") in ("error", "blocked", "cancelled", "timeout")
            _post("hermes_tool_start" if event == "pre_tool_call" else "hermes_tool_end", payload)
        elif event == "post_llm_call":
            # Final output also fires on some abnormal exits. Wait for the
            # authoritative run outcome before claiming a successful Stop.
            _remember(_TURNS, sid, {"response": _text(kwargs.get("assistant_response"))})
        elif event == "on_session_end":
            _clear_attention(sid)
            # RUN scoped, never session teardown. Exactly one Stop with the
            # actual final response AND authoritative interrupted/failed flag.
            turn = _TURNS.pop(sid, None)
            if turn is not None:
                payload["last_assistant_message"] = turn["response"]
                payload["interrupted"] = bool(kwargs.get("interrupted"))
                payload["aborted"] = bool(kwargs.get("failed")) or (not kwargs.get("completed", False) and not payload["interrupted"])
                _post("hermes_stop", payload)
        elif event == "on_session_finalize":
            _clear_attention(sid)
            _TURNS.pop(sid, None)
            _post("hermes_session_end", payload)
            _CONTEXT.pop(sid, None)
            _TASKS.pop(sid, None)
            _BACKGROUND.pop(sid, None)


def register(ctx):
    for event in (
        "on_session_start", "pre_llm_call", "post_llm_call", "on_session_end",
        "on_session_finalize", "on_session_reset", "pre_tool_call", "post_tool_call",
        "subagent_start",
        "on_human_input_request", "on_human_input_resolved",
    ):
        def callback(_event=event, **kwargs):
            try:
                _handle(_event, **kwargs)
            except Exception:
                pass
            return None
        ctx.register_hook(event, callback)
