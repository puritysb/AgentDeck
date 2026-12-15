import { describe, it, expect, afterEach, beforeEach, vi } from 'vitest';
import { mkdtempSync, readFileSync, existsSync, rmSync, writeFileSync, statSync } from 'fs';
import { dirname, join } from 'path';
import { tmpdir } from 'os';
import { pathToFileURL } from 'url';
import {
  installOpenCodeHooksIfNeeded,
  uninstallOpenCodeHooks,
  opencodePluginSource,
  opencodePluginPath,
  OPENCODE_PLUGIN_FILENAME,
} from '../opencode-install.js';

/**
 * Schema guard for the OpenCode observer plugin — the counterpart of
 * codex-install.test.ts. The plugin body is consumed by OpenCode's Bun
 * runtime and its POSTs by bridge/src/daemon-server.ts
 * `classifyObservedHookEvent`; these assertions pin the contract fields so
 * a refactor on either side fails loudly here instead of silently dropping
 * standalone OpenCode sessions from the timeline.
 */
describe('opencodePluginSource contract', () => {
  const src = opencodePluginSource();

  it('posts the four lifecycle events the daemon pipeline understands', () => {
    expect(src).toContain('opencode_session_start');
    expect(src).toContain('opencode_user_prompt_submit');
    expect(src).toContain('opencode_tool_start');
    expect(src).toContain('opencode_tool_end');
    expect(src).toContain('opencode_stop');
  });

  it('carries the payload fields the daemon reads', () => {
    // hookSid ← session_id; prompt → chat_start raw; response → chat_response.
    expect(src).toContain('session_id: sessionID');
    expect(src).toContain('prompt: prompt || ""');
    expect(src).toContain('last_assistant_message');
    expect(src).toContain('cwd');
  });

  it('self-disables inside managed agentdeck PTYs (AGENTDECK_PORT marker)', () => {
    expect(src).toContain('process.env.AGENTDECK_PORT');
    expect(src).toMatch(/if \(process\.env\.AGENTDECK_PORT\) return \{\};/);
  });

  it('resolves the daemon port from the canonical daemon.json candidates', () => {
    expect(src).toContain('.agentdeck", "daemon.json');
    expect(src).toContain('bound.serendipity.agent.deck');
    expect(src).toContain('9120');
    expect(src).toContain('/health');
  });

  it('bounds every network call (peer silence is a first-class signal)', () => {
    expect(src).toContain('AbortSignal.timeout(300)');
    expect(src).toContain('AbortSignal.timeout(800)');
  });

  it('separates user prompt parts from assistant response parts by messageID role', () => {
    expect(src).toContain('userMsgs');
    expect(src).toContain('responses.set');
  });
});

/**
 * Behavioural coverage — the contract tests above pin event *names*, but the
 * regression these guard is a *sequence*, so they run the real plugin body.
 * `client: null` keeps the steering long-poll loop from starting.
 */
describe('AgentDeckObserver event sequencing', () => {
  let dir: string | null = null;
  let dispose: (() => Promise<void>) | undefined;
  let posts: Array<{ event: string; body: Record<string, unknown> }> = [];

  beforeEach(() => {
    posts = [];
    delete process.env.AGENTDECK_PORT;
    vi.stubGlobal('fetch', async (url: unknown, init?: { body?: string }) => {
      const u = String(url);
      if (u.endsWith('/health')) return { ok: true };
      const hook = u.match(/\/hooks\/([a-z_]+)$/);
      if (hook && init?.body) {
        posts.push({ event: hook[1], body: JSON.parse(init.body) });
        return { ok: true };
      }
      // The steering long-poll: never answers, so the loop just waits.
      if (u.includes('/opencode/commands')) return new Promise(() => {});
      return { ok: false };
    });
  });

  afterEach(async () => {
    await dispose?.();
    dispose = undefined;
    vi.unstubAllGlobals();
    if (dir) rmSync(dir, { recursive: true, force: true });
    dir = null;
  });

  /** Load a fresh copy of the plugin (module-level port cache resets per file). */
  async function observer(client: unknown = null) {
    dir = mkdtempSync(join(tmpdir(), 'agentdeck-oc-run-'));
    const file = join(dir, 'agentdeck.mjs');
    // Keep both discovery paths in memory. An actual lstat can outlive
    // flush() under load or route a fixture to a real Swift listener.
    writeFileSync(file, opencodePluginSource().replace(
      'import { readFile } from "node:fs/promises";',
      'const readFile = async () => { throw new Error("fixture: no registry"); };',
    ).replace(
      'import { lstat, readdir } from "node:fs/promises";',
      'const lstat = async () => { throw new Error("fixture: no owner socket"); };',
    ), 'utf-8');
    const mod = await import(pathToFileURL(file).href);
    const plugin = await mod.AgentDeckObserver({ directory: '/tmp/proj', client });
    dispose = plugin.dispose;
    return plugin;
  }

  /** post() is fire-and-forget through a promise chain — let it drain. */
  const flush = () => new Promise((r) => setTimeout(r, 20));

  const userMessage = {
    type: 'message.updated',
    properties: { info: { id: 'm1', sessionID: 's1', role: 'user', text: 'hi' } },
  };

  it('forwards bounded shell watch evidence with matching tool IDs and errors', async () => {
    const { event } = await observer();
    for (const status of ['pending', 'running', 'error']) {
      await event({ event: { type: 'message.part.updated', properties: { part: {
        type: 'tool', sessionID: 's1', callID: 'watch-1', tool: 'bash',
        state: { status, input: status === 'pending' ? undefined : { command: 'gh pr checks 460 --watch', secret: 'must-not-forward' } },
      } } } });
    }
    await vi.waitFor(() => {
      expect(posts.some(p => p.event === 'opencode_tool_start')).toBe(true);
      expect(posts.some(p => p.event === 'opencode_tool_end')).toBe(true);
    });
    expect(posts.find(p => p.event === 'opencode_tool_start')?.body).toMatchObject({
      tool_use_id: 'watch-1', tool_input: { command: 'gh pr checks 460 --watch' },
    });
    expect(JSON.stringify(posts)).not.toContain('must-not-forward');
    expect(posts.find(p => p.event === 'opencode_tool_end')?.body).toMatchObject({ tool_use_id: 'watch-1', is_error: true });
  });

  it('routes a correlated device choice through the existing native SDK transport', async () => {
    let releasePoll: ((value: unknown) => void) | undefined;
    const nativePost = vi.fn(async () => ({ data: true }));
    vi.stubGlobal('fetch', async (url: unknown, init?: { body?: string }) => {
      const u = String(url);
      if (u.endsWith('/health')) return { ok: true };
      const hook = u.match(/\/hooks\/([a-z_]+)$/);
      if (hook && init?.body) { posts.push({ event: hook[1], body: JSON.parse(init.body) }); return { ok: true }; }
      if (u.includes('/opencode/commands')) return new Promise(resolve => { releasePoll = resolve; });
      return { ok: false };
    });
    const { event } = await observer({ _client: { post: nativePost } });
    await event({ event: { type: 'question.asked', properties: { sessionID: 's1', id: 'q-native',
      questions: [{ question: 'Choose a target', options: [{ label: ' local ' }, { label: 'Remote' }] }] } } });
    await flush();
    expect(posts.find(p => p.event === 'opencode_question_asked')?.body).toMatchObject({
      question_answerable: true, questions: [{ options: [{ label: ' local ' }, { label: 'Remote' }] }],
    });
    await vi.waitFor(() => expect(releasePoll).toBeTypeOf('function'));
    releasePoll!({ ok: true, json: async () => ({ commands: [{ type: 'question_reply', questionId: 'q-native', answers: [[' local ']] }] }) });
    await flush();
    expect(nativePost).toHaveBeenCalledWith(expect.objectContaining({
      url: '/question/{requestID}/reply', path: { requestID: 'q-native' },
      query: { directory: '/tmp/proj' }, body: { answers: [[' local ']] }, throwOnError: true,
    }));
  });

  it.each([
    { error: new Error('transport timeout'), expected: 'opencode_question_asked', failed: true },
    { error: Object.assign(new Error('gone'), { status: 404 }), expected: 'opencode_question_unavailable', failed: false },
  ])('keeps transport uncertainty distinct from a gone native question: $expected', async ({ error, expected, failed }) => {
    let releasePoll: ((value: unknown) => void) | undefined;
    vi.stubGlobal('fetch', async (url: unknown, init?: { body?: string }) => {
      const u = String(url);
      if (u.endsWith('/health')) return { ok: true };
      const hook = u.match(/\/hooks\/([a-z_]+)$/);
      if (hook && init?.body) { posts.push({ event: hook[1], body: JSON.parse(init.body) }); return { ok: true }; }
      if (u.includes('/opencode/commands')) return new Promise(resolve => { releasePoll = resolve; });
      return { ok: false };
    });
    const { event } = await observer({ _client: { post: async () => { throw error; } } });
    await event({ event: { type: 'question.asked', properties: { sessionID: 's1', id: 'q-native',
      questions: [{ question: 'Target?', options: [{ label: 'Local' }] }] } } });
    await vi.waitFor(() => expect(releasePoll).toBeTypeOf('function'));
    releasePoll!({ ok: true, json: async () => ({ commands: [{ type: 'question_reply', questionId: 'q-native', answers: [['Local']] }] }) });
    await vi.waitFor(() => {
      const last = posts.filter(p => p.event.startsWith('opencode_question_')).at(-1);
      expect(last?.event).toBe(expected);
      expect(last?.body.reply_failed === true).toBe(failed);
    });
    expect(posts.some(p => p.event === 'opencode_question_rejected')).toBe(false);
  });

  it('ignores an older pending-question snapshot when a new event arrives during its read', async () => {
    let releasePoll: ((value: unknown) => void) | undefined;
    let releaseList: ((value: unknown) => void) | undefined;
    vi.stubGlobal('fetch', async (url: unknown, init?: { body?: string }) => {
      const u = String(url);
      if (u.endsWith('/health')) return { ok: true };
      const hook = u.match(/\/hooks\/([a-z_]+)$/);
      if (hook && init?.body) { posts.push({ event: hook[1], body: JSON.parse(init.body) }); return { ok: true }; }
      if (u.includes('/opencode/commands')) return new Promise(resolve => { releasePoll = resolve; });
      return { ok: false };
    });
    const { event } = await observer({ _client: {
      post: async () => ({ data: true }), get: () => new Promise(resolve => { releaseList = resolve; }),
    } });
    const ask = (id: string) => event({ event: { type: 'question.asked', properties: {
      sessionID: 's1', id, questions: [{ question: 'Target?', options: [{ label: 'Local' }] }],
    } } });
    await ask('first');
    await vi.waitFor(() => expect(releasePoll).toBeTypeOf('function'));
    releasePoll!({ ok: true, json: async () => ({ commands: [] }) });
    await vi.waitFor(() => expect(releaseList).toBeTypeOf('function'));
    await ask('newer'); await flush();
    releaseList!({ data: [] }); await flush();
    expect(posts.some(p => p.event === 'opencode_question_unavailable')).toBe(false);
  });

  it('forwards current permission and question request identities', async () => {
    const { event } = await observer();
    for (const wire of [
      { type: 'permission.asked', properties: { sessionID: 's1', id: 'p1', permission: 'bash', patterns: ['node harmless-probe.js'] } },
      { type: 'permission.replied', properties: { sessionID: 's1', requestID: 'p1', reply: 'once' } },
      { type: 'question.asked', properties: { sessionID: 's1', id: 'q1', questions: [{ question: 'Which target?' }] } },
      { type: 'question.rejected', properties: { sessionID: 's1', requestID: 'q1' } },
    ]) await event({ event: wire });
    await flush();
    expect(posts.find(p => p.event === 'opencode_permission_asked')?.body).toMatchObject({ permission_id: 'p1', title: 'bash: node harmless-probe.js', agentdeck_pid: process.pid });
    expect(posts.find(p => p.event === 'opencode_permission_replied')?.body).toMatchObject({ permission_id: 'p1' });
    expect(posts.find(p => p.event === 'opencode_question_asked')?.body).toMatchObject({ question_id: 'q1', title: 'Which target?' });
    expect(posts.find(p => p.event === 'opencode_question_rejected')?.body).toMatchObject({ question_id: 'q1' });
  });

  it('forwards legacy permission replies and header-only questions', async () => {
    const { event } = await observer();
    await event({ event: { type: 'permission.replied', properties: { sessionID: 's1', permissionID: 'legacy', response: 'once' } } });
    await event({ event: { type: 'question.asked', properties: { sessionID: 's1', id: 'q', questions: [{ header: 'Target' }] } } });
    await flush();
    expect(posts.find(p => p.event === 'opencode_permission_replied')?.body.permission_id).toBe('legacy');
    expect(posts.find(p => p.event === 'opencode_question_asked')?.body.title).toBe('Target');
  });

  it('keeps posting when every registry read is stuck awaiting OS access', async () => {
    dir = mkdtempSync(join(tmpdir(), 'agentdeck-oc-blocked-'));
    const file = join(dir, 'agentdeck.mjs');
    writeFileSync(file, opencodePluginSource().replace(
      'import { readFile } from "node:fs/promises";',
      'let reads = 0; const readFile = () => { if (++reads > 3) throw new Error("duplicate read"); return new Promise(() => {}); };',
    ), 'utf8');
    const mod = await import(pathToFileURL(file).href);
    const { event } = await mod.AgentDeckObserver({ directory: '/tmp/proj', client: null });
    await event({ event: userMessage });
    await new Promise((r) => setTimeout(r, 850));
    expect(posts.some((p) => p.event === 'opencode_user_prompt_submit')).toBe(true);
  });

  it('posts one user_prompt_submit per user message, including after the turn settles', async () => {
    const { event } = await observer();

    await event({ event: userMessage });
    await flush();
    await event({ event: { type: 'session.idle', properties: { sessionID: 's1' } } });
    await flush();
    // OpenCode re-emits message.updated for the settled user message. Before
    // the dedup entry survived session.idle this re-posted user_prompt_submit,
    // flipping the row back to processing and opening a phantom turn — with
    // no session.idle left to close it, the row read WORKING for 30 minutes.
    await event({ event: userMessage });
    await flush();

    expect(posts.filter((p) => p.event === 'opencode_user_prompt_submit')).toHaveLength(1);
    expect(posts.filter((p) => p.event === 'opencode_stop')).toHaveLength(1);
    // The daemon's last word on this session must be the stop.
    expect(posts[posts.length - 1].event).toBe('opencode_stop');
  });

  it('names the model that answered on the stop, and forgets it with the turn', async () => {
    // Assistant info shape from OpenCode 1.18.35's own event log: every
    // assistant message.updated carries modelID/providerID, the first one too.
    const assistant = (id: string, sessionID: string, modelID: string, providerID: string) => ({
      type: 'message.updated',
      properties: { info: { id, sessionID, role: 'assistant', parentID: 'm1', modelID, providerID, mode: 'build', agent: 'build', time: { created: 1 } } },
    });
    const { event } = await observer();
    await event({ event: userMessage });
    await event({ event: assistant('a1', 's1', 'glm-5.2', 'zai-coding-plan') });
    await event({ event: assistant('a2', 's1', 'glm-5.3', 'zai-coding-plan') });
    // A child session's model is the child's, not the parent turn's.
    await event({ event: { type: 'session.created', properties: { info: { id: 'c1', parentID: 's1' } } } });
    await event({ event: assistant('ca1', 'c1', 'big-pickle', 'opencode') });
    await event({ event: { type: 'session.idle', properties: { sessionID: 's1' } } });
    // The next turn produced no assistant message: its stop names no model.
    await event({ event: { type: 'message.updated', properties: { info: { id: 'm2', sessionID: 's1', role: 'user', text: 'again' } } } });
    await event({ event: { type: 'session.idle', properties: { sessionID: 's1' } } });
    await flush();
    const stops = posts.filter((p) => p.event === 'opencode_stop');
    expect(stops).toHaveLength(2);
    expect(stops[0].body).toMatchObject({ session_id: 's1', model: 'glm-5.3', model_provider: 'zai-coding-plan' });
    expect(stops[1].body).not.toHaveProperty('model');
    expect(stops[1].body).not.toHaveProperty('model_provider');
  });

  it('still reports a genuine second turn on a new user message', async () => {
    const { event } = await observer();

    await event({ event: userMessage });
    await flush();
    await event({ event: { type: 'session.idle', properties: { sessionID: 's1' } } });
    await flush();
    await event({
      event: {
        type: 'message.updated',
        properties: { info: { id: 'm2', sessionID: 's1', role: 'user', text: 'again' } },
      },
    });
    await flush();

    const submits = posts.filter((p) => p.event === 'opencode_user_prompt_submit');
    expect(submits).toHaveLength(2);
    expect(submits[1].body.prompt).toBe('again');
  });

  it('reports a background task from the task tool metadata and its end from the parent\'s task notice', async () => {
    // Part shapes copied from OpenCode 1.18.35's own store (2026-10-11 probe,
    // OPENCODE_EXPERIMENTAL_BACKGROUND_SUBAGENTS=true); prompt text trimmed.
    const { event } = await observer();
    await event({ event: userMessage });
    const taskPart = {
      type: 'tool', tool: 'task', callID: 'call_2728b0551d2847ec990e3ac4', sessionID: 's1', messageID: 'a1',
      state: {
        status: 'completed',
        input: { background: true, description: 'Run sleep 15 test', prompt: 'Run sleep 15.', subagent_type: 'general' },
        metadata: {
          parentSessionId: 's1', sessionId: 'ses_ed5012000ffey7p3EtFc3y0aOy',
          model: { modelID: 'glm-5.3', providerID: 'zai-coding-plan' },
          background: true, jobId: 'ses_ed5012000ffey7p3EtFc3y0aOy', truncated: false,
        },
        title: 'Run sleep 15 test',
        output: '<task id="ses_ed5012000ffey7p3EtFc3y0aOy" state="running">\n<summary>Background task started</summary>',
      },
    };
    await event({ event: { type: 'message.part.updated', properties: { part: taskPart } } });
    // OpenCode re-emits the same part; the start is posted once.
    await event({ event: { type: 'message.part.updated', properties: { part: taskPart } } });
    await event({ event: { type: 'message.updated', properties: { info: { id: 'u2', sessionID: 's1', role: 'user' } } } });
    await event({ event: { type: 'message.part.updated', properties: { part: {
      type: 'text', sessionID: 's1', messageID: 'u2',
      text: '<task id="ses_ed5012000ffey7p3EtFc3y0aOy" state="completed">\n<summary>Background task completed: Run sleep 15 test</summary>\n<task_result>\nchild done\n</task_result>\n</task>',
    } } } });
    // A foreground task is not background work.
    await event({ event: { type: 'message.part.updated', properties: { part: {
      ...taskPart, callID: 'k2', state: { ...taskPart.state, metadata: { sessionId: 'c2' } },
    } } } });
    await flush();
    const background = posts.filter((p) => p.event.startsWith('opencode_background_'));
    expect(background.map((p) => p.event)).toEqual(['opencode_background_start', 'opencode_background_finish']);
    expect(background[0].body).toMatchObject({ session_id: 's1', item_id: 'ses_ed5012000ffey7p3EtFc3y0aOy' });
    expect(background[1].body).toMatchObject({ session_id: 's1', item_id: 'ses_ed5012000ffey7p3EtFc3y0aOy', status: 'completed' });
  });

  it('reports a Task-tool child session as the parent\'s subagent, never as a session', async () => {
    const { event } = await observer();
    await event({ event: userMessage });
    await event({ event: { type: 'session.created', properties: { info: { id: 'c1', parentID: 's1' } } } });
    await event({ event: { type: 'message.updated', properties: { info: { id: 'cm1', sessionID: 'c1', role: 'user', agent: 'explore', text: 'find the config' } } } });
    await event({ event: { type: 'message.updated', properties: { info: { id: 'cm2', sessionID: 'c1', role: 'assistant', agent: 'explore' } } } });
    await event({ event: { type: 'message.part.updated', properties: { part: {
      type: 'tool', sessionID: 'c1', callID: 'k1', tool: 'read', state: { status: 'running' },
    } } } });
    await event({ event: { type: 'message.part.updated', properties: { part: {
      type: 'text', sessionID: 'c1', messageID: 'cm2', text: 'found 3 files',
    } } } });
    await event({ event: { type: 'permission.asked', properties: { id: 'p1', sessionID: 'c1', permission: 'bash' } } });
    await event({ event: { type: 'session.idle', properties: { sessionID: 'c1' } } });
    await flush();
    const childPosts = posts.filter((p) => p.body.session_id === 'c1' || p.body.agent_id === 'c1');
    expect(childPosts.map((p) => p.event)).toEqual(['opencode_subagent_start', 'opencode_subagent_stop']);
    expect(childPosts[0].body).toMatchObject({ session_id: 's1', agent_id: 'c1', agent_type: 'explore' });
    expect(childPosts[1].body).toMatchObject({ session_id: 's1', last_assistant_message: 'found 3 files' });
    // A child's permission is a real wait: it lands on the parent's row.
    expect(posts.find((p) => p.event === 'opencode_permission_asked')?.body)
      .toMatchObject({ session_id: 's1', permission_id: 'p1' });
    expect(posts.some((p) => p.event === 'opencode_session_start' && p.body.session_id === 'c1')).toBe(false);
    expect(posts.some((p) => p.event === 'opencode_stop' && p.body.session_id === 'c1')).toBe(false);
  });

  it('asks the server for an unseen session\'s parent, and treats no answer as top level', async () => {
    const get = vi.fn(async ({ path }: { path: { id: string } }) => (
      path.id === 'c2' ? { data: { id: 'c2', parentID: 's9' } } : { data: { id: path.id } }
    ));
    const { event } = await observer({ session: { get } });
    await event({ event: { type: 'session.idle', properties: { sessionID: 'c2' } } });
    await flush();
    expect(posts.map((p) => p.event)).toEqual(['opencode_subagent_start', 'opencode_subagent_stop']);
    expect(posts[0].body).toMatchObject({ session_id: 's9', agent_id: 'c2' });
  });

  it('a finished child stays finished when OpenCode re-emits its message, and restarts on a new task prompt', async () => {
    const { event } = await observer();
    await event({ event: { type: 'session.created', properties: { info: { id: 'c1', parentID: 's1' } } } });
    await event({ event: { type: 'message.updated', properties: { info: { id: 'cm1', sessionID: 'c1', role: 'user', agent: 'explore' } } } });
    await event({ event: { type: 'session.idle', properties: { sessionID: 'c1' } } });
    // Trailing re-emit after the turn settled.
    await event({ event: { type: 'message.updated', properties: { info: { id: 'cm1', sessionID: 'c1', role: 'user', agent: 'explore' } } } });
    await flush();
    expect(posts.map((p) => p.event)).toEqual(['opencode_subagent_start', 'opencode_subagent_stop']);
    // The Task tool resumes the child with a new prompt.
    await event({ event: { type: 'message.updated', properties: { info: { id: 'cm9', sessionID: 'c1', role: 'user', agent: 'explore' } } } });
    await flush();
    expect(posts.map((p) => p.event)).toEqual(['opencode_subagent_start', 'opencode_subagent_stop', 'opencode_subagent_start']);
  });

  it('keeps an uncached session\'s events in arrival order although OpenCode does not await handlers', async () => {
    let release!: () => void;
    const gate = new Promise<void>((r) => { release = r; });
    const get = vi.fn(async () => { await gate; return { data: { id: 's7' } }; });
    const { event } = await observer({ session: { get } });
    // Fired back to back without awaiting, as OpenCode does.
    const pending = [
      event({ event: { type: 'message.updated', properties: { info: { id: 'm7', sessionID: 's7', role: 'user', text: 'go' } } } }),
      event({ event: { type: 'session.idle', properties: { sessionID: 's7' } } }),
    ];
    release();
    await Promise.all(pending);
    await flush();
    expect(get).toHaveBeenCalledTimes(1);
    expect(posts.map((p) => p.event)).toEqual(['opencode_session_start', 'opencode_user_prompt_submit', 'opencode_stop']);
  });
});

describe('installOpenCodeHooksIfNeeded', () => {
  let dir: string | null = null;
  afterEach(() => {
    if (dir) rmSync(dir, { recursive: true, force: true });
    dir = null;
    delete process.env.AGENTDECK_NO_OPENCODE_HOOKS;
  });

  const tmpPluginPath = () => {
    dir = mkdtempSync(join(tmpdir(), 'agentdeck-oc-'));
    return join(dir, 'plugins', OPENCODE_PLUGIN_FILENAME);
  };

  it('writes the plugin file (creating parent dirs) and is idempotent', () => {
    const path = tmpPluginPath();
    const first = installOpenCodeHooksIfNeeded({ pluginPath: path });
    expect(first.installed).toBe(true);
    expect(readFileSync(path, 'utf-8')).toBe(opencodePluginSource());

    const mtimeBefore = statSync(path).mtimeMs;
    const second = installOpenCodeHooksIfNeeded({ pluginPath: path });
    expect(second.installed).toBe(true);
    // Content unchanged → no rewrite.
    expect(statSync(path).mtimeMs).toBe(mtimeBefore);
  });

  it('refreshes a stale or edited plugin file', () => {
    const path = tmpPluginPath();
    installOpenCodeHooksIfNeeded({ pluginPath: path });
    writeFileSync(path, '// stale v0\n', 'utf-8');
    const result = installOpenCodeHooksIfNeeded({ pluginPath: path });
    expect(result.installed).toBe(true);
    expect(readFileSync(path, 'utf-8')).toBe(opencodePluginSource());
  });

  it('honours the AGENTDECK_NO_OPENCODE_HOOKS opt-out', () => {
    process.env.AGENTDECK_NO_OPENCODE_HOOKS = '1';
    const path = tmpPluginPath();
    const result = installOpenCodeHooksIfNeeded({ pluginPath: path });
    expect(result.installed).toBe(false);
    expect(result.reason).toContain('AGENTDECK_NO_OPENCODE_HOOKS');
    expect(existsSync(path)).toBe(false);
  });

  it('uninstall removes the plugin file and is idempotent', () => {
    const path = tmpPluginPath();
    installOpenCodeHooksIfNeeded({ pluginPath: path });
    uninstallOpenCodeHooks({ pluginPath: path });
    expect(existsSync(path)).toBe(false);
    uninstallOpenCodeHooks({ pluginPath: path }); // no throw
  });

  it.runIf(process.platform === 'darwin')('preserves edits and neighboring files when removing the window observer', () => {
    const pluginPath = tmpPluginPath();
    expect(installOpenCodeHooksIfNeeded({ pluginPath }).installed).toBe(true);
    const folder = join(dirname(pluginPath), 'agentdeck-window');
    const file = join(folder, 'tui.ts');
    const original = readFileSync(file);
    const neighbor = join(folder, 'notes.txt');
    writeFileSync(neighbor, 'keep');
    writeFileSync(file, '// customized');
    expect(installOpenCodeHooksIfNeeded({ pluginPath }).installed).toBe(false);
    uninstallOpenCodeHooks({ pluginPath });
    expect(readFileSync(file, 'utf8')).toBe('// customized');
    writeFileSync(file, original);
    uninstallOpenCodeHooks({ pluginPath });
    expect(existsSync(file)).toBe(false);
    expect(readFileSync(neighbor, 'utf8')).toBe('keep');
  });

  it('default path lives under the opencode plugins dir', () => {
    expect(opencodePluginPath()).toMatch(/opencode[\\/]+plugins[\\/]+agentdeck\.js$/);
  });
});

/**
 * OpenCode 2.x loads `default.setup(ctx)` once per project directory in one
 * long-lived server, and every instance's `ctx.event.subscribe()` sees every
 * directory's events. Event shapes below are the ones measured on 2.4.1.
 */
describe('AgentDeckObserver on the OpenCode 2.x plugin API', () => {
  let dir: string | null = null;
  let posts: Array<{ event: string; body: Record<string, unknown> }> = [];

  beforeEach(() => {
    posts = [];
    delete process.env.AGENTDECK_PORT;
    delete (globalThis as Record<string, unknown>).__agentdeckObserverV2;
    vi.stubGlobal('fetch', async (url: unknown, init?: { body?: string }) => {
      const u = String(url);
      if (u.endsWith('/health')) return { ok: true };
      const hook = u.match(/\/hooks\/([a-z_]+)$/);
      if (hook && init?.body) { posts.push({ event: hook[1], body: JSON.parse(init.body) }); return { ok: true }; }
      if (u.includes('/opencode/commands')) return new Promise(() => {});
      return { ok: false };
    });
  });
  afterEach(() => {
    vi.unstubAllGlobals();
    delete (globalThis as Record<string, unknown>).__agentdeckObserverV2;
    if (dir) rmSync(dir, { recursive: true, force: true });
    dir = null;
  });

  async function plugin() {
    dir = mkdtempSync(join(tmpdir(), 'agentdeck-oc-v2-'));
    const file = join(dir, 'agentdeck.mjs');
    writeFileSync(file, opencodePluginSource().replace(
      'import { readFile } from "node:fs/promises";',
      'const readFile = async () => { throw new Error("fixture: no registry"); };',
    ), 'utf-8');
    return import(pathToFileURL(file).href);
  }

  /** One process-wide event stream fanned out to every subscriber. */
  function bus() {
    const subscribers: Array<(ev: unknown) => void> = [];
    const subscribe = () => {
      const queue: unknown[] = []; let wake: (() => void) | null = null;
      subscribers.push((ev) => { queue.push(ev); wake?.(); });
      return { async *[Symbol.asyncIterator]() {
        for (;;) { while (queue.length) yield queue.shift(); await new Promise<void>((r) => { wake = r; }); wake = null; }
      } };
    };
    return { subscribe, emit: (ev: unknown) => subscribers.forEach((s) => s(ev)) };
  }
  const flush = () => new Promise((r) => setTimeout(r, 30));

  it('exports both plugin shapes from one file', async () => {
    const mod = await plugin();
    expect(mod.default.id).toBe('agentdeck-observer');
    expect(mod.default.server).toBe(mod.AgentDeckObserver);
    expect(typeof mod.default.setup).toBe('function');
  });

  it('posts each event once across locations, with the session directory, background kinds and CI-readable shell input', async () => {
    const mod = await plugin();
    const events = bus();
    const ctx = (directory: string) => ({
      location: { directory }, event: events,
      session: { get: async () => null, interrupt: async () => ({}), prompt: async () => ({}) },
      permission: { reply: async () => ({}) },
    });
    await mod.default.setup(ctx('/home/me'));
    await mod.default.setup(ctx('/work/toolkit'));
    const loc = { directory: '/work/toolkit' };
    const emit = (type: string, data: Record<string, unknown>) => events.emit({ type, data, location: loc });
    emit('session.created', { sessionID: 'ses_root', location: loc });
    emit('session.inbox.enqueued', { sessionID: 'ses_root', inboxID: 'in1', item: { type: 'user', payload: { text: 'watch ci' } } });
    emit('session.inbox.delivered', { sessionID: 'ses_root', inboxID: 'in1' });
    emit('session.execution.started', { sessionID: 'ses_root' });
    emit('session.step.started', { sessionID: 'ses_root', model: { id: 'gemma', providerID: 'mlx' } });
    emit('session.tool.input.started', { sessionID: 'ses_root', id: 't1', name: 'shell' });
    emit('session.tool.called', { sessionID: 'ses_root', id: 't1', input: { command: 'gh run watch 9 --exit-status', background: true } });
    emit('experimental.job.updated', { info: { kind: 'shell', id: 'sh_1', sessionID: 'ses_root', status: 'running' } });
    emit('session.tool.success', { sessionID: 'ses_root', id: 't1' });
    emit('session.created', { sessionID: 'ses_child', parentID: 'ses_root', location: loc });
    emit('experimental.job.updated', { info: { kind: 'subagent', id: 'ses_child', sessionID: 'ses_root', status: 'running' } });
    emit('experimental.job.updated', { info: { kind: 'subagent', id: 'ses_child', sessionID: 'ses_root', status: 'completed' } });
    emit('session.text.ended', { sessionID: 'ses_root', text: 'launched' });
    emit('session.execution.succeeded', { sessionID: 'ses_root' });
    await vi.waitFor(() => expect(posts).toHaveLength(8), { timeout: 3_000 });

    const names = posts.map((p) => p.event);
    expect(names).toEqual([
      'opencode_session_start', 'opencode_user_prompt_submit', 'opencode_tool_start',
      'opencode_background_start', 'opencode_tool_end', 'opencode_background_start', 'opencode_background_finish', 'opencode_stop',
    ]);
    expect(posts.every((p) => p.body.session_id === 'ses_root' && p.body.cwd === '/work/toolkit')).toBe(true);
    expect(posts[2].body).toMatchObject({ tool_name: 'shell', tool_input: { command: 'gh run watch 9 --exit-status', run_in_background: true } });
    expect(posts[3].body).toMatchObject({ item_id: 'sh_1', item_kind: 'process' });
    expect(posts[5].body).toMatchObject({ item_id: 'ses_child', item_kind: 'job' });
    expect(posts[7].body).toMatchObject({ last_assistant_message: 'launched', model: 'gemma', model_provider: 'mlx' });
  });

  it('preserves v2 terminal outcomes and ignores a duplicate without a new execution', async () => {
    const mod = await plugin();
    const events = bus();
    const loc = { directory: '/work/outcomes' };
    await mod.default.setup({ location: loc, event: events });
    const emit = (type: string) => events.emit({ type, data: { sessionID: 'ses_outcome' }, location: loc });
    for (const outcome of ['failed', 'interrupted', 'succeeded']) {
      emit('session.execution.started');
      emit(`session.execution.${outcome}`);
      emit(`session.execution.${outcome}`);
      await vi.waitFor(() => expect(posts.some(p =>
        p.event === 'opencode_stop' && p.body.session_id === 'ses_outcome' && p.body.execution_outcome === outcome
      )).toBe(true), { timeout: 3_000 });
    }
    expect(posts.filter(p => p.event === 'opencode_stop').map(p => p.body.execution_outcome))
      .toEqual(['failed', 'interrupted', 'succeeded']);
    expect(posts.filter(p => p.event === 'opencode_user_prompt_submit')).toHaveLength(3);

    // Mid-turn attach (e.g. tool observed after execution.started was missed)
    // still delivers its failure stop once without latching processing forever.
    events.emit({ type: 'session.tool.called', data: { sessionID: 'ses_mid', id: 'tool_mid' }, location: loc });
    events.emit({ type: 'session.tool.failed', data: { sessionID: 'ses_mid', id: 'tool_mid' }, location: loc });
    events.emit({ type: 'session.execution.failed', data: { sessionID: 'ses_mid' }, location: loc });
    events.emit({ type: 'session.execution.failed', data: { sessionID: 'ses_mid' }, location: loc });
    const midStops = await vi.waitFor(() => {
      const stops = posts.filter(p => p.event === 'opencode_stop' && p.body.session_id === 'ses_mid');
      expect(stops).toHaveLength(1);
      return stops;
    }, { timeout: 3_000 });
    expect(midStops).toHaveLength(1);
    expect(midStops[0].body.execution_outcome).toBe('failed');
  });

  it('stays out of a managed PTY', async () => {
    const mod = await plugin();
    const events = bus();
    process.env.AGENTDECK_PORT = '9121';
    try {
      await mod.default.setup({ location: { directory: '/w' }, event: events });
      events.emit({ type: 'session.execution.started', data: { sessionID: 's' } });
      await flush();
      expect(posts).toEqual([]);
    } finally { delete process.env.AGENTDECK_PORT; }
  });
});
