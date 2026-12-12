import { readFileSync } from 'node:fs';
// Hook-derived OpenCode rows: the Node daemon's parity with the Swift daemon's
// `opencode:<id>` rows. Before this module the Node daemon classified
// `opencode_*` hooks for the timeline and dropped them for session state, so
// an OpenCode session blocked on a permission read `idle` while Swift showed
// PERM with an answerable requestId.
import { describe, expect, it } from 'vitest';
import { HookOpenCodeSessions, openCodePermissionRequestId } from '../hook-opencode-sessions.js';
import type { ObservedSession } from '../passive-observer.js';

const SID = 'ses_7f3c2a1b';
const CWD = '/Users/dev/github/epoch-of-tech';

function pidRow(pid: number, cwd?: string): ObservedSession {
  return {
    id: `observed:opencode:${pid}`,
    port: 0,
    pid,
    projectName: 'epoch-of-tech',
    agentType: 'opencode',
    alive: true,
    state: 'idle',
    controlMode: 'observed',
    cwd,
  };
}

describe('HookOpenCodeSessions', () => {
  it('native observation-only permissions carry attention without an answerable request', () => {
    const hooks = new HookOpenCodeSessions();
    hooks.note('opencode_permission_asked', { sessionId: SID, permissionId: 'p1', title: 'Read file', observerOnly: true }, 1000);
    const [row] = hooks.applyTo([], 1100);
    expect(row.state).toBe('awaiting_permission');
    expect(row.question).toBe('Read file');
    expect(row.requestId).toBeUndefined();
    expect(row.liveAnswerable).toBe(false);
    expect(row.controllerInput).toBe(false);
  });

  it('surfaces a session from its hooks with the turn state the process scan cannot see', () => {
    const hooks = new HookOpenCodeSessions();
    hooks.note('opencode_session_start', { sessionId: SID, cwd: CWD }, 1_000);
    hooks.note('opencode_user_prompt_submit', { sessionId: SID, cwd: CWD }, 1_100);
    hooks.note('opencode_tool_start', { sessionId: SID, cwd: CWD, toolName: 'bash' }, 1_200);

    const rows = hooks.applyTo([], 1_300);
    expect(rows).toHaveLength(1);
    expect(rows[0].id).toBe(`observed:opencode:${SID}`);
    expect(rows[0].state).toBe('processing');
    expect(rows[0].currentTask).toBe('bash');
    expect(rows[0].agentType).toBe('opencode');
  });

  it('PERM: permission.asked is a genuine wait with an answerable requestId, cleared by the reply', () => {
    const hooks = new HookOpenCodeSessions();
    hooks.note('opencode_session_start', { sessionId: SID, cwd: CWD }, 1_000);
    hooks.note('opencode_permission_asked', {
      sessionId: SID, cwd: CWD, permissionId: 'perm_1', title: 'Run  bash: rm -rf build',
    }, 1_100);

    let [row] = hooks.applyTo([], 1_200);
    expect(row.state).toBe('awaiting_permission');
    expect(row.question).toBe('Run bash: rm -rf build');
    expect(row.requestId).toBe(openCodePermissionRequestId(SID, 'perm_1'));
    expect(row.requestId).toBe(`ocperm:${SID}:perm_1`);

    hooks.note('opencode_permission_replied', { sessionId: SID, permissionId: 'perm_1' }, 1_300);
    [row] = hooks.applyTo([], 1_400);
    expect(row.state).toBe('processing');
    expect(row.question).toBeUndefined();
    expect(row.requestId).toBeUndefined();
  });

  it('a permission without an id is not a wait anyone can answer (no PERM)', () => {
    const hooks = new HookOpenCodeSessions();
    hooks.note('opencode_session_start', { sessionId: SID, cwd: CWD }, 1_000);
    hooks.note('opencode_permission_asked', { sessionId: SID, cwd: CWD, title: 'x' }, 1_100);
    expect(hooks.applyTo([], 1_200)[0].state).toBe('idle');
  });

  it('unrelated tool traffic preserves a wait; terminal stop clears it', () => {
    const hooks = new HookOpenCodeSessions();
    hooks.note('opencode_session_start', { sessionId: SID, cwd: CWD }, 1_000);
    hooks.note('opencode_permission_asked', { sessionId: SID, permissionId: 'p', title: 't' }, 1_100);
    hooks.note('opencode_tool_start', { sessionId: SID, toolName: 'bash' }, 1_200);
    expect(hooks.applyTo([], 1_300)[0].state).toBe('awaiting_permission');
    hooks.note('opencode_permission_asked', { sessionId: SID, permissionId: 'p2', title: 't' }, 1_400);
    hooks.note('opencode_stop', { sessionId: SID }, 1_500);
    const [row] = hooks.applyTo([], 1_600);
    expect(row.state).toBe('idle');
    expect(row.requestId).toBeUndefined();
  });

  it('the PID row for the same working directory yields to the hook row (one TUI, one creature)', () => {
    const hooks = new HookOpenCodeSessions();
    hooks.note('opencode_session_start', { sessionId: SID, cwd: CWD }, 1_000);
    const rows = hooks.applyTo([pidRow(4242, CWD), pidRow(4343, '/elsewhere')], 1_100);
    expect(rows.map((r) => r.id).sort()).toEqual([
      'observed:opencode:4343',
      `observed:opencode:${SID}`,
    ].sort());
  });

  it('a PID row with no cwd is kept (nothing proves it is the same session)', () => {
    const hooks = new HookOpenCodeSessions();
    hooks.note('opencode_session_start', { sessionId: SID, cwd: CWD }, 1_000);
    expect(hooks.applyTo([pidRow(4242)], 1_100)).toHaveLength(2);
  });

  it('a hook on an unknown session is ignored unless it opens one', () => {
    const hooks = new HookOpenCodeSessions();
    expect(hooks.note('opencode_tool_end', { sessionId: SID }, 1_000)).toBe(false);
    expect(hooks.applyTo([], 1_100)).toHaveLength(0);
  });

  it('session_end removes the row; silence reaps it after the TTL', () => {
    const hooks = new HookOpenCodeSessions();
    hooks.note('opencode_session_start', { sessionId: SID, cwd: CWD }, 1_000);
    hooks.note('opencode_session_end', { sessionId: SID }, 1_100);
    expect(hooks.applyTo([], 1_200)).toHaveLength(0);

    hooks.note('opencode_session_start', { sessionId: SID, cwd: CWD }, 2_000);
    expect(hooks.applyTo([], 2_000 + 31 * 60_000)).toHaveLength(0);
  });
});

it('replays the shared identity-scoped wait contract', () => {
  const rows = JSON.parse(readFileSync(new URL('../../../shared/opencode-wait-vectors.json', import.meta.url), 'utf8'));
  const hooks = new HookOpenCodeSessions();
  for (const [index, row] of rows.entries()) {
    hooks.note(`opencode_${row.event}`, { sessionId: SID, title: row.title,
      permissionId: row.event.startsWith('permission') ? row.id : undefined,
      questionId: row.event.startsWith('question') ? row.id : undefined }, index);
    const [session] = hooks.snapshot();
    expect(session.state, row.event).toBe(row.state);
    expect(session.requestId).toBe(row.state === 'awaiting_permission' ? `ocperm:${SID}:${row.pending}` : undefined);
    if (row.state === 'awaiting_option') expect(hooks.applyTo([], index)[0].options).toEqual([]);
  }
});

it('publishes real choices and correlates a device reply to the live question', () => {
  const hooks = new HookOpenCodeSessions();
  const payload = { sessionId: SID, questionId: 'q-live', title: 'Choose target', questionAnswerable: true,
    questions: [{ question: 'Choose target', options: [{ label: ' local ' }, { label: 'Remote' }] }] };
  hooks.note('opencode_question_asked', payload, 1000);
  expect(hooks.applyTo([], 1001)[0]).toMatchObject({ liveAnswerable: true,
    options: [{ index: 0, label: ' local ' }, { index: 1, label: 'Remote' }] });
  const sent: unknown[] = [];
  const enqueue = (id: string, answers: string[][]) => { sent.push({ id, answers }); return true; };
  expect(hooks.answerQuestion(SID, 0, 'unrelated prompt', enqueue)).toBe(false);
  expect(hooks.answerQuestion(SID, -1, 'Choose target', enqueue)).toBe(false);
  expect(hooks.answerQuestion(SID, 0, undefined, enqueue)).toBe(false);
  expect(hooks.answerQuestion(SID, 0, 'Choose target', () => false)).toBe(false);
  expect(hooks.answerQuestion(SID, 0, 'Choose target', enqueue)).toBe(true);
  expect(sent).toEqual([{ id: 'q-live', answers: [[' local ']] }]);
  expect(hooks.answerQuestion(SID, 0, 'Choose target', enqueue)).toBe(false);
  hooks.note('opencode_question_asked', { ...payload, replyFailed: true }, 1100);
  expect(hooks.answerQuestion(SID, 1, 'Choose target', enqueue)).toBe(true);
  hooks.note('opencode_question_unavailable', { sessionId: SID, questionId: 'q-live' }, 1200);
  expect(hooks.applyTo([], 1201)[0]).toMatchObject({ state: 'processing', liveAnswerable: false, options: [] });
});

it('does not convert multiple-choice groups or missing transport into a binary permission', () => {
  for (const multiple of [true, false]) {
    const hooks = new HookOpenCodeSessions();
    hooks.note('opencode_question_asked', { sessionId: SID, questionId: 'q',
      questionAnswerable: multiple, questions: [{ question: 'Choose', multiple,
        options: [{ label: 'A' }, { label: 'B' }] }] }, 1000);
    const row = hooks.applyTo([], 1001)[0];
    expect(row.liveAnswerable).toBe(false);
    expect(row.requestId).toBeUndefined();
    expect(row.options).toHaveLength(2);
    expect(hooks.answerQuestion(SID, 0, 'Choose', () => true)).toBe(false);
  }
});

it('renders one-time permission choices and routes each transport to the current native permission', () => {
  const hooks = new HookOpenCodeSessions();
  hooks.note('opencode_permission_asked', { sessionId: SID, cwd: CWD, permissionId: 'p1', title: 'bash: harmless probe' }, 1000);
  const row = hooks.applyTo([], 1001)[0];
  expect(row).toMatchObject({ liveAnswerable: true, options: [{ index: 0, label: 'Allow once' }, { index: 1, label: 'Deny' }] });
  const replies: unknown[] = [];
  const enqueue = (permissionId: string, decision: 'allow' | 'deny') => { replies.push({ permissionId, decision }); return true; };
  const first = hooks.currentPrompt(SID);
  expect(first?.instance).toBeTruthy();
  expect(hooks.answerOption(SID, 0, 'bash: harmless probe', () => false, () => false)).toBe(false);
  expect(hooks.currentPrompt(SID)).toEqual(first);
  expect(hooks.answerOption(SID, 0, 'bash: harmless probe', () => { throw Error('permission is not a question'); }, enqueue)).toBe(true);
  expect(hooks.answerOption(SID, 1, 'bash: harmless probe', () => false, enqueue)).toBe(false);
  expect(hooks.currentPrompt(SID)).toBeUndefined();
  expect(hooks.answerOption(SID, 2, 'bash: harmless probe', () => false, enqueue)).toBe(false);
  expect(hooks.answerOption(SID, 0, 'previous command', () => false, enqueue)).toBe(false);
  expect(hooks.answerPermission(SID, `ocperm:${SID}:old`, 'allow', enqueue)).toBe(false);
  expect(hooks.answerPermission(SID, `ocperm:${SID}:p1`, 'allow', () => false)).toBe(false);
  hooks.note('opencode_permission_replied', { sessionId: SID, permissionId: 'p1' }, 1002);
  expect(hooks.answerPermission(SID, `ocperm:${SID}:p1`, 'allow', enqueue)).toBe(false);
  expect(replies).toEqual([{ permissionId: 'p1', decision: 'allow' }]);
});


it('removes a permission wait after its owning OpenCode process is confirmed exited', () => {
  let alive: boolean | undefined = true;
  const hooks = new HookOpenCodeSessions(() => alive);
  hooks.note('opencode_permission_asked', { sessionId: SID, pid: 1234, permissionId: 'p', title: 'bash' }, 1000);
  expect(hooks.applyTo([], 1001)[0]).toMatchObject({ state: 'awaiting_permission', pid: 1234 });
  alive = undefined;
  expect(hooks.applyTo([], 1002)[0].state).toBe('awaiting_permission');
  alive = false;
  expect(hooks.applyTo([], 1003)).toEqual([]);
  // A delayed callback from that dead process must not resurrect its prompt.
  hooks.note('opencode_permission_asked', { sessionId: SID, pid: 1234, permissionId: 'p' }, 1004);
  expect(hooks.applyTo([], 1005)).toEqual([]);
});

it('retains legacy unknown-PID sessions and updates the owner when a session resumes', () => {
  const dead = new Set([1234]);
  const hooks = new HookOpenCodeSessions(pid => !dead.has(pid));
  hooks.note('opencode_permission_asked', { sessionId: SID, permissionId: 'p' }, 1000);
  expect(hooks.applyTo([], 1001)).toHaveLength(1);
  hooks.note('opencode_user_prompt_submit', { sessionId: SID, pid: 1234 }, 1002);
  hooks.note('opencode_user_prompt_submit', { sessionId: SID, pid: 4321 }, 1003);
  expect(hooks.applyTo([], 1004)[0]).toMatchObject({ state: 'processing', pid: 4321 });
});

// Native folder-installed observers never poll the response queue. A structured
// question is still useful for display, but must not grant a response channel.
it('keeps observer-only structured choices read-only even if the SDK supports replies', () => {
  const hooks = new HookOpenCodeSessions();
  hooks.note('opencode_question_asked', { sessionId: SID, questionId: 'native-q',
    observerOnly: true, questionAnswerable: true, questions: [{ question: 'Target?',
      options: [{ label: 'Local' }, { label: 'Remote' }] }] }, 1000);
  expect(hooks.applyTo([], 1001)[0]).toMatchObject({ state: 'awaiting_option', liveAnswerable: false, controllerInput: false,
    options: [{ index: 0, label: 'Local' }, { index: 1, label: 'Remote' }] });
  expect(hooks.answerQuestion(SID, 0, 'Target?', () => true)).toBe(false);
});

describe('how long a quiet session stays listed', () => {
  const MINUTE = 60_000;

  it('keeps an unanswered wait for hours, and drops plain silence after 30 minutes', () => {
    const hooks = new HookOpenCodeSessions();
    hooks.note('opencode_permission_asked', { sessionId: SID, permissionId: 'p', title: 'Run?' }, 0);
    hooks.note('opencode_session_start', { sessionId: 'ses_quiet' }, 0);
    expect(hooks.applyTo([], 31 * MINUTE).map((s) => s.id)).toEqual([`observed:opencode:${SID}`]);
    expect(hooks.applyTo([], 361 * MINUTE)).toEqual([]);
  });

  it('keeps the latest session of a running terminal, but nothing for a shared server', () => {
    const hooks = new HookOpenCodeSessions(() => true);
    hooks.note('opencode_session_start', { sessionId: 'ses_old', cwd: CWD, pid: 42 }, 0);
    hooks.note('opencode_session_start', { sessionId: 'ses_new', cwd: CWD, pid: 42 }, 1);
    hooks.note('opencode_session_start', { sessionId: 'ses_served', cwd: CWD, pid: 43 }, 1);
    expect(hooks.applyTo([pidRow(42, CWD)], 31 * MINUTE).map((s) => s.id)).toEqual(['observed:opencode:ses_new']);
  });
});
