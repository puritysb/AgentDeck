import { readFileSync } from 'node:fs';
import { describe, it, expect, vi } from 'vitest';
import { PROMPT_DECISION_HISTORY_LIMIT, type PromptDecisionCommand } from '@agentdeck/shared';
import { PromptDecisions } from '../prompt-decisions.js';

const cmd: PromptDecisionCommand = {
  type: 'prompt_decision', sessionId: 'observed:claude:test', promptInstanceId: 'group1',
  decisionId: 'a', question: 'Continue?', index: 0,
};

describe('held question receipts', () => {
  it('replays only the same binding on the issuing connection', () => {
    const history = new PromptDecisions();
    const consume = vi.fn(() => 'recorded' as const);
    expect(history.decide(cmd, consume)).toBe('recorded');
    expect(history.decide(cmd, consume)).toBe('recorded');
    for (const change of [{ index: 1 }, { question: 'Again?' }, { promptInstanceId: 'group2' },
      { sessionId: 'observed:claude:other' }]) {
      expect(history.decide({ ...cmd, ...change }, consume)).toBe('rejected');
    }
    expect(consume).toHaveBeenCalledExactlyOnceWith(cmd.sessionId);
    expect(new PromptDecisions().decide(cmd, () => 'expired')).toBe('expired');
  });
  it('does not dispatch malformed or untargeted decisions', () => {
    const history = new PromptDecisions();
    const consume = vi.fn(() => 'recorded' as const);
    for (const change of [{ index: NaN }, { index: 1.1 }, { decisionId: '' }, { promptInstanceId: '' },
      { sessionId: 'test' }, { question: '' }]) {
      expect(history.decide({ ...cmd, ...change }, consume)).toBe('rejected');
    }
    expect(consume).not.toHaveBeenCalled();
  });
  it('bounds history on both runtimes and checks the live gate again after eviction', () => {
    const swift = readFileSync(new URL('../../../apple/AgentDeck/Daemon/Server/DaemonServer.swift', import.meta.url), 'utf8');
    expect(swift).toContain('if receipts.count >= ' + PROMPT_DECISION_HISTORY_LIMIT + ' { receipts.removeFirst() }');
    const history = new PromptDecisions();
    history.decide(cmd, () => 'recorded');
    for (let i = 0; i < PROMPT_DECISION_HISTORY_LIMIT; i++) {
      history.decide({ ...cmd, decisionId: String(i) }, () => 'expired');
    }
    expect(history.decide(cmd, () => 'expired')).toBe('expired');
  });
});

it.each(['openclaw-gateway', 'observed:opencode:session'])('preserves the exact async target %s', sessionId => {
  const history = new PromptDecisions();
  const send = vi.fn(() => 'submitted' as const);
  const selection = { ...cmd, sessionId };
  expect(history.decide(selection, send)).toBe('submitted');
  expect(history.decide(selection, send)).toBe('submitted');
  expect(send).toHaveBeenCalledExactlyOnceWith(sessionId);
  expect(history.decide({ ...selection, sessionId: cmd.sessionId }, send)).toBe('rejected');
});
