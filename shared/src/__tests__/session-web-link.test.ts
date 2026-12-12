import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { HERMES_DASHBOARD_SESSIONS_URL, openClawControlUiUrl } from '../session-web-link.js';

const root = fileURLToPath(new URL('../../..', import.meta.url));
const vectors = JSON.parse(readFileSync(`${root}shared/session-web-link-vectors.json`, 'utf8'));

describe('session web links', () => {
  for (const c of vectors.openClaw) {
    it(c.name, () => expect(openClawControlUiUrl(c.gateway, c.key)).toBe(c.expected));
  }

  it('Hermes dashboard link matches the vectors', () => {
    expect(HERMES_DASHBOARD_SESSIONS_URL).toBe(vectors.hermesDashboardSessionsUrl);
  });

  it('the Swift mirror carries the same constant and replays the vectors', () => {
    const swift = readFileSync(`${root}apple/AgentDeck/App/SessionWebLinkRules.swift`, 'utf8');
    expect(swift).toContain(`"${HERMES_DASHBOARD_SESSIONS_URL}"`);
    const test = readFileSync(`${root}apple/AgentDeckTests/SessionWebLinkRulesTests.swift`, 'utf8');
    expect(test).toContain('shared/session-web-link-vectors.json');
  });
});
