// Behaviour gate for the OpenClaw exec-approval SSOT.
//
// Every fixture below is the shape OpenClaw's own gateway bundle produces
// (`buildRequestedApprovalEvent` → `{ id, request, createdAtMs, expiresAtMs }`,
// `resolveExecApprovalRequestAllowedDecisions` for the decision set). Fixtures
// invented from what the code happens to read are how this surface shipped
// broken in the first place — a test written against `payload.command` would
// have passed for the entire time no user could see a command.
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  isApprovalGoneError,
  openClawOperatorScopes,
  parseExecApprovalRequest,
  summarizeApprovalCommand,
  decisionForOptionIndex,
  decisionForRespondValue,
  execApprovalAllows,
  EXEC_APPROVAL_DECISIONS,
} from '../openclaw-approval.js';

/** The real event shape: everything renderable is nested under `request`. */
const gatewayEvent = {
  id: 'aa2318a0-dfdb-40e2-8238-c09e7905f95e',
  createdAtMs: 1_786_940_704_797,
  expiresAtMs: 1_786_940_764_797,
  request: {
    command: 'rg --files-with-matches TODO src',
    cwd: '/Users/dev/project',
    ask: 'on-miss',
    security: 'full',
    warningText: 'Reads every file under src.',
    allowedDecisions: ['allow-once', 'allow-always', 'deny'],
    sessionKey: 'agent:main:eval-a03',
  },
};

describe('parseExecApprovalRequest', () => {
  it('reads the command out of the nested request', () => {
    const prompt = parseExecApprovalRequest(gatewayEvent, 0)!;
    expect(prompt.command).toBe('rg --files-with-matches TODO src');
    // The headline IS the command — this is the whole point of the fix. The
    // previous code produced the literal "Approve tool execution?" here.
    expect(prompt.question).toBe('rg --files-with-matches TODO src');
    expect(prompt.question).not.toContain('Approve tool execution');
  });

  it('never renders `ask` as if it were the question', () => {
    // `ask` is the POLICY ("on-miss" / "always"). It used to be concatenated
    // onto the command as though it were a human-readable prompt.
    const prompt = parseExecApprovalRequest(gatewayEvent, 0)!;
    expect(prompt.question).not.toContain('on-miss');
    expect(prompt.detail ?? '').not.toContain('on-miss');
  });

  it('carries cwd and warning as supporting detail', () => {
    const prompt = parseExecApprovalRequest(gatewayEvent, 0)!;
    expect(prompt.cwd).toBe('/Users/dev/project');
    expect(prompt.detail).toContain('cwd: /Users/dev/project');
    expect(prompt.detail).toContain('Reads every file under src.');
  });

  it('offers exactly the decisions the request allows', () => {
    const prompt = parseExecApprovalRequest(gatewayEvent, 0)!;
    expect(prompt.options.map((o) => o.decision)).toEqual([
      'allow-once', 'allow-always', 'deny',
    ]);
    expect(prompt.options.map((o) => o.index)).toEqual([0, 1, 2]);
  });

  it('drops allow-always when the policy withholds it', () => {
    // `ask: "always"` narrows the set — offering allow-always anyway comes back
    // as "allow-always is unavailable because the effective policy requires
    // approval every time".
    const prompt = parseExecApprovalRequest({
      ...gatewayEvent,
      request: { ...gatewayEvent.request, allowedDecisions: ['allow-once', 'deny'] },
    }, 0)!;
    expect(prompt.options.map((o) => o.decision)).toEqual(['allow-once', 'deny']);
  });

  it('honors unavailableDecisions on top of the allowed set', () => {
    const prompt = parseExecApprovalRequest({
      ...gatewayEvent,
      request: { ...gatewayEvent.request, unavailableDecisions: ['allow-always'] },
    }, 0)!;
    expect(prompt.options.map((o) => o.decision)).toEqual(['allow-once', 'deny']);
  });

  it('always keeps a deny — a prompt you can only accept is not a prompt', () => {
    const prompt = parseExecApprovalRequest({
      ...gatewayEvent,
      request: { ...gatewayEvent.request, allowedDecisions: [], unavailableDecisions: [...EXEC_APPROVAL_DECISIONS] },
    }, 0)!;
    expect(prompt.options.map((o) => o.decision)).toEqual(['deny']);
  });

  it('still produces an answerable prompt when no command was reported', () => {
    // Degraded, not broken: the user must keep the ability to deny something
    // the Gateway declined to describe.
    const prompt = parseExecApprovalRequest({ id: 'x', request: {} }, 0)!;
    expect(prompt.command).toBe('');
    expect(prompt.question).toContain('command not reported');
    expect(prompt.options.length).toBeGreaterThan(0);
  });

  it('falls back to flat fields if a Gateway ever inlines them', () => {
    const prompt = parseExecApprovalRequest({ id: 'x', command: 'ls -la' }, 0)!;
    expect(prompt.question).toBe('ls -la');
  });

  it('falls back to argv when only that is present', () => {
    const prompt = parseExecApprovalRequest(
      { id: 'x', request: { commandArgv: ['git', 'status'] } }, 0)!;
    expect(prompt.question).toBe('git status');
  });

  it('returns null only when there is no usable id', () => {
    expect(parseExecApprovalRequest({ request: { command: 'ls' } }, 0)).toBeNull();
    expect(parseExecApprovalRequest({ id: '  ' }, 0)).toBeNull();
    expect(parseExecApprovalRequest(null, 0)).toBeNull();
  });

  it('carries the expiry so a stale prompt can be swept', () => {
    const prompt = parseExecApprovalRequest(gatewayEvent, 0)!;
    expect(prompt.expiresAtMs).toBe(1_786_940_764_797);
  });
});

describe('answering', () => {
  const prompt = parseExecApprovalRequest(gatewayEvent, 0)!;

  it('maps an option index to the decision that option carries', () => {
    expect(decisionForOptionIndex(prompt, 0)).toBe('allow-once');
    expect(decisionForOptionIndex(prompt, 1)).toBe('allow-always');
    expect(decisionForOptionIndex(prompt, 2)).toBe('deny');
  });

  it('refuses an out-of-range index instead of guessing', () => {
    expect(decisionForOptionIndex(prompt, 9)).toBeNull();
    expect(decisionForOptionIndex(prompt, -1)).toBeNull();
  });

  it('accepts shortcuts, decision names, and the y/n/a spellings', () => {
    expect(decisionForRespondValue(prompt, 'y')).toBe('allow-once');
    expect(decisionForRespondValue(prompt, 'a')).toBe('allow-always');
    expect(decisionForRespondValue(prompt, 'n')).toBe('deny');
    expect(decisionForRespondValue(prompt, 'allow')).toBe('allow-once');
    expect(decisionForRespondValue(prompt, 'allow-always')).toBe('allow-always');
    expect(decisionForRespondValue(prompt, 'Deny')).toBe('deny');
  });

  it('never turns an unrecognized press into an approval', () => {
    expect(decisionForRespondValue(prompt, 'maybe')).toBeNull();
    expect(decisionForRespondValue(prompt, '')).toBeNull();
  });

  it('refuses "always" when the request forbids allow-always', () => {
    // Downgrading it to a one-shot allow would silently answer a different
    // question than the user asked.
    const narrow = parseExecApprovalRequest({
      ...gatewayEvent,
      request: { ...gatewayEvent.request, allowedDecisions: ['allow-once', 'deny'] },
    }, 0)!;
    expect(decisionForRespondValue(narrow, 'always')).toBeNull();
    expect(decisionForRespondValue(narrow, 'y')).toBe('allow-once');
  });

  it('classifies which decisions let the command run', () => {
    expect(execApprovalAllows('allow-once')).toBe(true);
    expect(execApprovalAllows('allow-always')).toBe(true);
    expect(execApprovalAllows('deny')).toBe(false);
    // The label bug: comparing the real decision to 'allow' marked every
    // approval as denied.
    expect(execApprovalAllows('allow')).toBe(false);
  });
});

// Ordering, not membership. A surface with room for ONE supporting line takes
// the head of `detail`, so which line leads decides what the user is told.
describe('parseExecApprovalRequest — detail is most-decisive-first', () => {
  const payload = {
    id: 'a1',
    request: {
      command: "sed -n '20,35p' ~/a/config.py",
      cwd: '/Users/x/.openclaw/workspace',
      warningText: 'strict inline-eval mode requires reviewer or explicit approval for sed inline program.',
      commandAnalysis: 'reads a file range',
    },
  };

  it('leads with WHY approval was demanded, not with the cwd', () => {
    const prompt = parseExecApprovalRequest(payload, 0)!;
    const lines = prompt.detail!.split('\n');
    // cwd is identical for every request from a given agent, so leading with it
    // spent the one line a small surface has on the part carrying no
    // information — which is exactly what the deck showed.
    expect(lines[0]).toContain('strict inline-eval');
    expect(lines[lines.length - 1]).toBe('cwd: /Users/x/.openclaw/workspace');
  });

  it('still carries every part — this is a reorder, not a drop', () => {
    const prompt = parseExecApprovalRequest(payload, 0)!;
    expect(prompt.detail!.split('\n')).toHaveLength(3);
    expect(prompt.detail).toContain('reads a file range');
  });

  it('degrades to whatever the Gateway did send', () => {
    const bare = parseExecApprovalRequest({ id: 'a2', request: { command: 'ls' } }, 0)!;
    expect(bare.detail).toBeUndefined();
    const cwdOnly = parseExecApprovalRequest({ id: 'a3', request: { command: 'ls', cwd: '/tmp' } }, 0)!;
    expect(cwdOnly.detail).toBe('cwd: /tmp');
  });
});


// ===== "this approval is gone" =====

const repoRoot = join(dirname(fileURLToPath(import.meta.url)), '..', '..', '..');

interface ApprovalErrorVector {
  name: string;
  error: Record<string, unknown>;
  gone: boolean;
}

describe('isApprovalGoneError — vectors shared with the Swift suite', () => {
  // The strings are the Gateway's own (`src/infra/approval-errors.ts` plus the
  // two `errorShape(...)` call sites in `approval-shared`), read out of the
  // installed openclaw package. A fixture written from what this predicate
  // happens to match would agree with it forever.
  const { vectors } = JSON.parse(
    readFileSync(join(repoRoot, 'shared', 'openclaw-approval-error-vectors.json'), 'utf8'),
  ) as { vectors: ApprovalErrorVector[] };

  it('covers both directions', () => {
    expect(vectors.some((v) => v.gone)).toBe(true);
    expect(vectors.some((v) => !v.gone)).toBe(true);
  });

  for (const v of vectors) {
    it(v.name, () => {
      expect(isApprovalGoneError(v.error)).toBe(v.gone);
    });
  }

  it('reads a real Error with the fields the adapter attaches', () => {
    // The Node adapter rejects with an Error carrying the frame's own `code`
    // and `details`; a plain `new Error(message)` must still classify off the
    // legacy message alone.
    const structured = Object.assign(new Error('unknown or expired approval id'), {
      gatewayCode: 'INVALID_REQUEST',
      details: { reason: 'APPROVAL_NOT_FOUND' },
    });
    expect(isApprovalGoneError(structured)).toBe(true);
    expect(isApprovalGoneError(new Error('unknown or expired approval id'))).toBe(true);
    expect(isApprovalGoneError(new Error('Gateway disconnected'))).toBe(false);
  });

  it('claims nothing about what it cannot read', () => {
    // The safe direction: a wrong "gone" discards a live approval the agent is
    // still blocked on, a wrong "not gone" costs one more press.
    expect(isApprovalGoneError(null)).toBe(false);
    expect(isApprovalGoneError(undefined)).toBe(false);
    expect(isApprovalGoneError(42)).toBe(false);
    expect(isApprovalGoneError([])).toBe(false);
  });
});

describe('Gateway approval observation scopes', () => {
  it('can observe approvals created by another Gateway connection', () => {
    expect(openClawOperatorScopes()).toEqual(['operator.admin', 'operator.approvals', 'operator.read']);
    expect(openClawOperatorScopes(null)).toEqual(openClawOperatorScopes());
  });

  it('retains an existing restricted device grant without adding privileges', () => {
    expect(openClawOperatorScopes([])).toEqual([]);
    const grant = ['operator.read'];
    const scopes = openClawOperatorScopes(grant);
    expect(scopes).toEqual(grant);
    scopes.push('local-test');
    expect(grant).toEqual(['operator.read']);
    expect(openClawOperatorScopes()).not.toContain('local-test');
  });
});

describe('the plain-language headline', () => {
  const { vectors } = JSON.parse(readFileSync(
    new URL('../../openclaw-approval-summary-vectors.json', import.meta.url), 'utf8',
  )) as { vectors: Array<{ name: string; command: string; cwd?: string; summary: string }> };

  it.each(vectors)('$name', ({ command, cwd, summary }) => {
    expect(summarizeApprovalCommand(command, cwd)).toBe(summary);
  });

  it('never replaces the command a press echoes: two commands can share a headline', () => {
    const a = parseExecApprovalRequest({ id: 'a', request: { command: 'python3 -c "a"' } }, 0)!;
    const b = parseExecApprovalRequest({ id: 'b', request: { command: 'python3 -c "b"' } }, 0)!;
    expect(a.summary).toBe(b.summary);
    expect(a.question).not.toBe(b.question);
  });
});
