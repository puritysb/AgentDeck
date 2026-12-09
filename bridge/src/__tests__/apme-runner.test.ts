import { withMlxResident } from './mlx-test-server.js';
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'fs';
import { tmpdir } from 'os';
import { dirname, join } from 'path';
import { execSync } from 'child_process';
import { ApmeStore } from '../apme/store.js';
import { ApmeCollector } from '../apme/collector.js';
import {
  ApmeRunner,
  detectLanguage,
  parseJudgeJson,
  buildJudgePrompt,
  runDeterministic,
  effectiveJudgeModelTag,
  clearFoundationModelsAutoCacheForTests,
} from '../apme/runner.js';
import { DEFAULT_APME_CONFIG, shouldJudge, judgeBackendSupported } from '../apme/settings.js';
import { clearFoundationModelsHelperForTests } from '../foundation-models-helper.js';
import { clearMlxSettingsCache } from '@agentdeck/shared';
import type { ApmeConfig } from '../apme/settings.js';
import type { ApmeRunRow } from '../apme/types.js';

function tmpProject(files: Record<string, string>): string {
  const dir = mkdtempSync(join(tmpdir(), 'apme-proj-'));
  for (const [rel, content] of Object.entries(files)) {
    const full = join(dir, rel);
    mkdirSync(dirname(full), { recursive: true });
    writeFileSync(full, content);
  }
  return dir;
}

function initGit(dir: string): void {
  execSync('git init -q', { cwd: dir });
  execSync('git config user.email test@example.com && git config user.name test', { cwd: dir });
  execSync('git add -A && git -c commit.gpgsign=false commit -q -m init', { cwd: dir });
}

async function makeStore(): Promise<ApmeStore | null> {
  const dir = mkdtempSync(join(tmpdir(), 'apme-runner-'));
  const store = new ApmeStore(join(dir, 'apme.sqlite'));
  if (!(await store.init())) { rmSync(dir, { recursive: true, force: true }); return null; }
  (store as unknown as { _tmp: string })._tmp = dir;
  return store;
}

function closeStore(s: ApmeStore) {
  if (!s) return;
  s.close();
  const dir = (s as unknown as { _tmp?: string })._tmp;
  if (dir) rmSync(dir, { recursive: true, force: true });
}

// ─── Pure helpers ──────────────────────────────────────────────────────────────

describe('detectLanguage', () => {
  it('recognizes TypeScript from package.json', async () => {
    const dir = tmpProject({ 'package.json': '{"name":"x"}' });
    try { expect(await detectLanguage(dir)).toBe('typescript'); }
    finally { rmSync(dir, { recursive: true, force: true }); }
  });
  it('recognizes Swift from .xcodeproj', async () => {
    const dir = tmpProject({ 'App.xcodeproj/project.pbxproj': '// fake' });
    try { expect(await detectLanguage(dir)).toBe('swift'); }
    finally { rmSync(dir, { recursive: true, force: true }); }
  });
  it('recognizes Kotlin from build.gradle.kts', async () => {
    const dir = tmpProject({ 'build.gradle.kts': 'plugins {}' });
    try { expect(await detectLanguage(dir)).toBe('kotlin'); }
    finally { rmSync(dir, { recursive: true, force: true }); }
  });
  it('returns null for unknown paths', async () => {
    expect(await detectLanguage('/nonexistent/xyz')).toBeNull();
  });
});

describe('parseJudgeJson', () => {
  it('extracts scores and reasoning from a clean JSON blob', () => {
    const txt = `{"intent":0.9,"correctness":0.8,"style":0.7,"convention":0.85,"overall":0.82,"reasoning":"Good but loose naming."}`;
    const p = parseJudgeJson(txt);
    expect(p).not.toBeNull();
    expect(p?.scores.overall).toBeCloseTo(0.82);
    expect(p?.scores.intent).toBeCloseTo(0.9);
    expect(p?.reasoning).toContain('naming');
  });

  it('rescales 0-10 axis to 0-1', () => {
    const txt = `{"overall": 8}`;
    const p = parseJudgeJson(txt);
    expect(p?.scores.overall).toBeCloseTo(0.8);
  });

  it('tolerates prose wrapping and code fences', () => {
    const txt = 'Sure thing:\n```json\n{"overall": 0.55}\n```\nThat is my take.';
    const p = parseJudgeJson(txt);
    expect(p?.scores.overall).toBeCloseTo(0.55);
  });

  it('repairs trailing commas outside strings from local judge output', () => {
    const txt = '{"overall":0.7,"reasoning":"keep ,} text","done":["fixed",],"missed":[],}';
    const p = parseJudgeJson(txt);
    expect(p?.scores.overall).toBeCloseTo(0.7);
    expect(p?.reasoning).toBe('keep ,} text');
    expect(p?.done).toEqual(['fixed']);
  });

  it('repairs a missing opening quote on an object key without changing string evidence', () => {
    const txt = '{"overall":0.4,"reasoning":"keep {evidence\\\": text","done":[],"missed":[],evidence":"observed"}';
    const p = parseJudgeJson(txt);
    expect(p?.scores.overall).toBeCloseTo(0.4);
    expect(p?.reasoning).toBe('keep {evidence": text');
  });

  // The greedy first-{-to-last-} match spanned into trailing prose and failed,
  // while Swift's balanced scanner stopped at the verdict's own closing brace
  // and scored it. That divergence became load-bearing once a cut body may be
  // accepted, because text after the closing brace is exactly what such a body
  // has. Both scan for a balanced block now.
  it('reads the verdict when the model keeps talking past it, braces included', () => {
    const txt = '{"overall":0.8,"summary":"done"}\n\nFor example {"x":1} and then it was cu';
    expect(parseJudgeJson(txt)?.scores.overall).toBeCloseTo(0.8);
    expect(parseJudgeJson(txt)?.summary).toBe('done');
  });

  it('does not let a brace inside a string close the object early', () => {
    const txt = '{"overall":0.6,"summary":"renders a } and a { literally"}';
    expect(parseJudgeJson(txt)?.summary).toBe('renders a } and a { literally');
  });

  // Scanning balanced blocks makes MORE spans parseable, so "the first one that
  // parses" stops being a safe rule: a local reasoning model emits a scratchpad
  // object before the real verdict, and taking the first turns a loud failure
  // into a silently persisted wrong score. Two spans both carrying `overall`
  // are ambiguous and resolve to null — which is what the old greedy match did
  // here, and the right answer, because a wrong score in `evals` is strictly
  // worse than a skip.
  it.each([
    ['an unstripped thinking block', '<think>Let me score: {"overall":0.5,"summary":"draft"}</think>\n{"overall":0.9,"summary":"final"}'],
    ['a draft above the final answer', 'Draft: {"overall":0.3}\nFinal: {"overall":0.9,"summary":"x"}'],
  ])('refuses to guess which verdict is the verdict: %s', (_name, txt) => {
    expect(parseJudgeJson(txt)).toBeNull();
  });

  // …but a single verdict beside a non-verdict object is not ambiguous.
  it('ignores a non-verdict object beside the verdict', () => {
    const txt = '{"overall":0.8,"summary":"done"}\n\nFor example {"x":1} and then it was cu';
    expect(parseJudgeJson(txt)?.scores.overall).toBeCloseTo(0.8);
    const other = 'Context {"note":"ignore me"} then {"overall":0.2,"summary":"real"}';
    expect(parseJudgeJson(other)?.summary).toBe('real');
  });

  // `effectiveJudgeModelTag` is the provenance stamped onto stored eval rows.
  // The API leg does not necessarily call `cfg.model` — `apiJudgeModel` falls
  // back when the configured id belongs to another backend — so stamping the
  // configured value recorded a verdict as produced by a model that never ran.
  it('stamps the API judge with the model it will actually call', () => {
    const api = (model: string) => effectiveJudgeModelTag({ ...DEFAULT_APME_CONFIG.judge, backend: 'api', model });
    expect(api('mlx-community/gemma-4-26b-a4b-it-4bit')).toBe('api:claude-opus-5');
    expect(api('')).toBe('api:claude-opus-5');
    expect(api('claude-haiku-4-5')).toBe('api:claude-haiku-4-5');
  });

  it('returns null when there is no JSON at all', () => {
    expect(parseJudgeJson('no json here')).toBeNull();
  });

  it('returns null when overall is missing', () => {
    expect(parseJudgeJson('{"intent": 0.9}')).toBeNull();
  });
});

describe('effectiveJudgeModelTag', () => {
  const origDir = process.env.AGENTDECK_DATA_DIR;
  let settingsDir: string;

  beforeEach(() => {
    settingsDir = mkdtempSync(join(tmpdir(), 'apme-settings-'));
    process.env.AGENTDECK_DATA_DIR = settingsDir;
    clearMlxSettingsCache();
  });

  afterEach(() => {
    rmSync(settingsDir, { recursive: true, force: true });
    if (origDir === undefined) delete process.env.AGENTDECK_DATA_DIR;
    else process.env.AGENTDECK_DATA_DIR = origDir;
    clearMlxSettingsCache();
  });

  it('uses cfg.model for MLX when no pin is set', () => {
    const cfg = { ...DEFAULT_APME_CONFIG.judge, backend: 'mlx' as const, model: 'qwen3-30b' };
    expect(effectiveJudgeModelTag(cfg)).toBe('mlx:qwen3-30b');
  });

  it('uses llm.mlx pin over cfg.model for MLX backend', () => {
    writeFileSync(
      join(settingsDir, 'settings.json'),
      JSON.stringify({ llm: { mlx: { model: 'mlx-community/Qwen3-1.7B-4bit' } } }),
    );
    clearMlxSettingsCache();
    const cfg = { ...DEFAULT_APME_CONFIG.judge, backend: 'mlx' as const, model: 'qwen3-30b' };
    expect(effectiveJudgeModelTag(cfg)).toBe('mlx:mlx-community/Qwen3-1.7B-4bit');
  });

  it('ignores llm.mlx pin for non-MLX backends', () => {
    writeFileSync(
      join(settingsDir, 'settings.json'),
      JSON.stringify({ llm: { mlx: { model: 'ignored' } } }),
    );
    clearMlxSettingsCache();
    const cfg = { ...DEFAULT_APME_CONFIG.judge, backend: 'api' as const, model: 'claude-opus-4-6' };
    expect(effectiveJudgeModelTag(cfg)).toBe('api:claude-opus-4-6');
  });

  it('foundationModels uses the Swift-parity judgeModelLabel', () => {
    // Must be byte-identical to ApmeJudgeFoundationModels.judgeModelLabel so
    // analytics queries aggregate FM evals across both stacks.
    const cfg = { ...DEFAULT_APME_CONFIG.judge, backend: 'foundationModels' as const, model: 'unused' };
    expect(effectiveJudgeModelTag(cfg)).toBe('foundationModels:apple-intelligence');
  });
});

describe('callJudge foundationModels routing', () => {
  // Each test stubs global.fetch; restore between runs.
  const origFetch = globalThis.fetch;
  const origDataDir = process.env.AGENTDECK_DATA_DIR;
  const origFmHelper = process.env.AGENTDECK_FM_HELPER;
  let settingsDir: string;

  beforeEach(() => {
    settingsDir = mkdtempSync(join(tmpdir(), 'apme-fm-routing-'));
    process.env.AGENTDECK_DATA_DIR = settingsDir;
    process.env.AGENTDECK_FM_HELPER = join(settingsDir, 'missing-fm-helper');
    clearMlxSettingsCache();
    clearFoundationModelsHelperForTests();
  });

  afterEach(() => {
    globalThis.fetch = origFetch;
    rmSync(settingsDir, { recursive: true, force: true });
    if (origDataDir === undefined) delete process.env.AGENTDECK_DATA_DIR;
    else process.env.AGENTDECK_DATA_DIR = origDataDir;
    if (origFmHelper === undefined) delete process.env.AGENTDECK_FM_HELPER;
    else process.env.AGENTDECK_FM_HELPER = origFmHelper;
    clearMlxSettingsCache();
    clearFoundationModelsAutoCacheForTests();
    clearFoundationModelsHelperForTests();
    vi.resetModules();
    vi.doUnmock('../session-registry.js');
  });

  async function invokeCallJudge(backend: ApmeConfig['judge']['backend'], opts: Partial<ApmeConfig['judge']> = {}) {
    const mod = await import('../apme/runner.js');
    const cfg = { ...DEFAULT_APME_CONFIG.judge, backend, endpoint: 'http://127.0.0.1:9999/apme/judge/foundation-models', ...opts };
    return mod.callJudge('test prompt', cfg);
  }

  it('returns FM text on ok response', async () => {
    globalThis.fetch = (async () => new Response(JSON.stringify({ text: '{"overall":0.8}' }), {
      status: 200, headers: { 'Content-Type': 'application/json' },
    })) as typeof fetch;
    const out = await invokeCallJudge('foundationModels');
    expect(out).toBe('{"overall":0.8}');
  });

  it('throws when FM reports unavailable and fallback is disabled', async () => {
    globalThis.fetch = (async () => new Response(JSON.stringify({ error: 'unavailable', reason: 'macOS 26 or later required' }), {
      status: 200, headers: { 'Content-Type': 'application/json' },
    })) as typeof fetch;
    await expect(invokeCallJudge('foundationModels', { fallbackToMlx: false })).rejects.toThrow(/unavailable/);
  });

  it('falls back to MLX when fallbackToMlx is true', async () => {
    // FM returns unavailable; callJudge must retry via MLX when fallbackToMlx=true.
    // Two distinct URLs so the mock can route each backend independently.
    const fmUrl = 'http://127.0.0.1:9999/apme/judge/foundation-models';
    const mlxUrl = 'http://127.0.0.1:8800/v1/chat/completions';
    let mlxCalled = false;
    globalThis.fetch = (async (url: string | URL | Request) => {
      const href = typeof url === 'string' ? url : String(url);
      if (href.includes('/apme/judge/foundation-models')) {
        return new Response(JSON.stringify({ error: 'unavailable', reason: 'test' }), { status: 200 });
      }
      if (href.includes('chat/completions')) {
        mlxCalled = true;
        return new Response(JSON.stringify({ choices: [{ message: { content: '{"overall":0.5}' } }] }), { status: 200 });
      }
      // Model auto-detect probe (/v1/models) — return a minimal catalog so
      // callMlx doesn't bail out on empty list.
      return new Response(JSON.stringify({ data: [{ id: 'qwen3-test' }] }), { status: 200 });
    }) as typeof fetch;

    const mod = await import('../apme/runner.js');
    const cfg = {
      ...DEFAULT_APME_CONFIG.judge,
      backend: 'foundationModels' as const,
      endpoint: fmUrl,
      fallbackToMlx: true,
    };
    // callJudge currently forwards the same cfg.endpoint into MLX. For the
    // fallback path we need MLX to hit its own endpoint — cfg.endpoint is only
    // valid for the selected backend, so the fallback should use mlxChatUrl().
    // That contract is what we're testing here by observing which URL fetched.
    const out = await mod.callJudge('p', { ...cfg, endpoint: undefined });
    // The assertion above runs the non-endpoint path: FM resolves via the
    // daemon probe (no daemon in tests → throws), then MLX runs against the
    // default chat URL. `mlxCalled` confirms routing reached MLX.
    expect(mlxCalled).toBe(true);
    expect(out).toBe('{"overall":0.5}');
  });

  it('caches auto-resolved FM endpoint failure and routes subsequent calls straight to MLX', async () => {
    vi.resetModules();
    vi.doMock('../session-registry.js', () => ({
      findDaemonPortAsync: vi.fn(async () => ({ port: 9120 })),
    }));
    const mod = await import('../apme/runner.js');
    mod.clearFoundationModelsAutoCacheForTests();

    let fmCalls = 0;
    let mlxCalls = 0;
    globalThis.fetch = (async (url: string | URL | Request) => {
      const href = typeof url === 'string' ? url : String(url);
      if (href.includes('/apme/judge/foundation-models')) {
        fmCalls += 1;
        return new Response(
          JSON.stringify({ error: 'unavailable', reason: 'Node daemon has no FM adapter' }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }
      if (href.includes('chat/completions')) {
        mlxCalls += 1;
        return new Response(
          JSON.stringify({ choices: [{ message: { content: '{"overall":0.5}' } }] }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }
      return new Response(
        JSON.stringify({ data: [{ id: 'qwen3-test' }] }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      );
    }) as typeof fetch;

    const cfg = {
      ...DEFAULT_APME_CONFIG.judge,
      backend: 'foundationModels' as const,
      endpoint: undefined,
      fallbackToMlx: true,
    };

    await mod.callJudgeWithMeta('p1', cfg);
    await mod.callJudgeWithMeta('p2', cfg);

    expect(fmCalls).toBe(1);
    expect(mlxCalls).toBe(2);
  });

  it('compacts and retries once when MLX reports an exact context overflow', async () => {
    const sentPrompts: string[] = [];
    globalThis.fetch = withMlxResident((async (_url: string | URL | Request, init?: RequestInit) => {
      const body = JSON.parse(String(init?.body)) as { messages: Array<{ content: string }> };
      sentPrompts.push(body.messages[1].content);
      if (sentPrompts.length === 1) {
        return new Response(JSON.stringify({
          detail: 'Request needs 16929 context tokens (16129 prompt + 800 max generation), but MAX_KV_SIZE is 16384.',
        }), { status: 400, headers: { 'Content-Type': 'application/json' } });
      }
      return new Response(
        JSON.stringify({ choices: [{ message: { content: '{"overall":0.6}' } }] }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      );
    }) as typeof fetch, 'gemma-test');

    const mod = await import('../apme/runner.js');
    const prompt = `rubric-start\n${'x'.repeat(40_000)}\nlatest-result`;
    const out = await mod.callJudge(prompt, {
      ...DEFAULT_APME_CONFIG.judge,
      backend: 'mlx',
      endpoint: 'http://127.0.0.1:8800/v1/chat/completions',
      model: 'gemma-test',
    });

    expect(out).toBe('{"overall":0.6}');
    expect(sentPrompts).toHaveLength(2);
    expect(sentPrompts[1].length).toBeLessThan(sentPrompts[0].length);
    expect(sentPrompts[1]).toContain('[middle omitted to fit local context]');
    expect(sentPrompts[1]).toMatch(/^rubric-start/);
    expect(sentPrompts[1]).toMatch(/latest-result$/);
  });
});

describe('shouldJudge gating', () => {
  it('never runs when sampleRate is 0', () => {
    const cfg = { ...DEFAULT_APME_CONFIG.judge, sampleRate: 0 };
    expect(shouldJudge(cfg, null)).toBe(false);
    expect(shouldJudge(cfg, false)).toBe(false);
  });

  it('skips clear passes when onlyWhenDisagreement is true', () => {
    const cfg = { ...DEFAULT_APME_CONFIG.judge, sampleRate: 1, onlyWhenDisagreement: true };
    expect(shouldJudge(cfg, true)).toBe(false);
  });

  it('runs on failures when onlyWhenDisagreement is true', () => {
    const cfg = { ...DEFAULT_APME_CONFIG.judge, sampleRate: 1, onlyWhenDisagreement: true };
    expect(shouldJudge(cfg, false)).toBe(true);
  });

  it('runs for clear passes when onlyWhenDisagreement is false', () => {
    const cfg = { ...DEFAULT_APME_CONFIG.judge, sampleRate: 1, onlyWhenDisagreement: false };
    expect(shouldJudge(cfg, true)).toBe(true);
  });
});

describe('ApmeRunner duplicate guard', () => {
  it('does not enqueue the same run while it is already queued or running', async () => {
    const evals: Array<Record<string, unknown>> = [];
    const run: ApmeRunRow = {
      id: 'run-dupe',
      sessionId: 's-dupe',
      agentType: 'claude-code',
      modelId: null,
      projectName: 'proj',
      projectPath: null,
      taskPrompt: 'do work',
      startedAt: 1,
      endedAt: 2,
      gitBefore: null,
      gitAfter: null,
      exitCode: null,
      inputTokens: null,
      outputTokens: null,
      costUsd: null,
      taskSignals: null,
      taskCategory: 'general',
      taskCategorySource: 'rule',
      outcome: null,
      outcomeConfidence: null,
      efficiencyJson: null,
      compositeScore: null,
    };
    const fakeStore = {
      enabled: true,
      getRun: () => run,
      listEvalsForRun: () => evals as never[],
      getCurrentRubric: () => ({ version: 1, prompt: 'score it' }),
      insertEval: (row: Record<string, unknown>) => { evals.push(row); },
    } as unknown as ApmeStore;

    const runner = new ApmeRunner(fakeStore);
    runner._setConfig({
      ...DEFAULT_APME_CONFIG,
      deterministic: { enabled: false, timeoutSec: 30, commands: {} },
      judge: { ...DEFAULT_APME_CONFIG.judge, sampleRate: 1, onlyWhenDisagreement: false },
    });

    let releaseJudge!: () => void;
    const judgeBlocker = new Promise<void>((resolve) => { releaseJudge = resolve; });
    let judgeCalls = 0;
    runner._setJudgeFn(async () => {
      judgeCalls += 1;
      await judgeBlocker;
      return '{"overall":0.8,"accuracy":0.8}';
    });

    runner.enqueue({ runId: run.id });
    await new Promise((resolve) => setImmediate(resolve));
    runner.enqueue({ runId: run.id });
    runner.enqueue({ runId: run.id });

    releaseJudge();
    await runner.drain();

    expect(judgeCalls).toBe(1);
    expect(evals.filter((e) => e.layer === 'llm_judge' && e.metric === 'overall')).toHaveLength(1);
  });
});

// ─── End-to-end runner (mocked det + judge) ───────────────────────────────────

describe('ApmeRunner.runOne', () => {
  let store: ApmeStore = null;
  beforeEach(async () => { store = await makeStore(); });
  afterEach(() => { closeStore(store); store = null; });

  function baseCfg(overrides: Partial<ApmeConfig['judge']> = {}): ApmeConfig {
    return {
      ...DEFAULT_APME_CONFIG,
      deterministic: { ...DEFAULT_APME_CONFIG.deterministic, enabled: true },
      judge: { ...DEFAULT_APME_CONFIG.judge, sampleRate: 1, onlyWhenDisagreement: false, ...overrides },
    };
  }

  it('records deterministic failures and invokes judge with rubric prompt', async () => {
    const collector = new ApmeCollector(store);
    const runId = collector.openRun({
      sessionId: 's-1',
      agentType: 'claude-code',
      projectName: 'proj',
      projectPath: '/tmp/doesnotmatter',
      taskPrompt: 'Fix the null pointer bug in auth',
    });
    collector.closeRun('s-1', 0, '/tmp/doesnotmatter');

    const runner = new ApmeRunner(store);
    runner._setConfig(baseCfg());

    // Inject deterministic results — one pass, one fail.
    runner._setDeterministicFn(async () => [
      { metric: 'lint_clean', score: 1, exitCode: 0, durationMs: 5, outputTail: '', command: 'lint' },
      { metric: 'tests_pass', score: 0, exitCode: 1, durationMs: 12, outputTail: 'FAIL', command: 'test' },
    ]);

    let capturedPrompt = '';
    runner._setJudgeFn(async (prompt) => {
      capturedPrompt = prompt;
      return `{"intent":0.6,"correctness":0.4,"style":0.8,"convention":0.7,"overall":0.55,"reasoning":"tests regressed"}`;
    });

    runner.enqueue({ runId });
    await runner.drain();

    // Evals persisted
    const evals = store.listEvalsForRun(runId);
    const detMetrics = evals.filter((e) => e.layer === 'deterministic').map((e) => e.metric).sort();
    expect(detMetrics).toEqual(['lint_clean', 'tests_pass']);
    const judgeMetrics = evals.filter((e) => e.layer === 'llm_judge').map((e) => e.metric);
    expect(judgeMetrics).toContain('overall');
    expect(judgeMetrics).toContain('correctness');
    const overall = evals.find((e) => e.layer === 'llm_judge' && e.metric === 'overall');
    expect(overall?.score).toBeCloseTo(0.55);
    // Default chain's first leg. `mlx:` + the llm.mlx pin (unset here, so the
    // legacy placeholder) — see effectiveJudgeModelTag.
    expect(overall?.judgeModel).toBe('mlx:qwen3-30b');
    expect(overall?.rubricVer).toBe(1);

    // Judge received the run context + task prompt
    expect(capturedPrompt).toContain('Fix the null pointer bug in auth');
    expect(capturedPrompt).toContain('agent_type: claude-code');
    expect(capturedPrompt).toContain('deterministic_checks: failed');
  });

  it('skips layer 2 on a clean pass when onlyWhenDisagreement is true', async () => {
    const collector = new ApmeCollector(store);
    const runId = collector.openRun({
      sessionId: 's-ok', agentType: 'claude-code', projectName: 'proj',
      projectPath: '/tmp/x', taskPrompt: 'tidy',
    });
    collector.closeRun('s-ok', 0, '/tmp/x');

    const runner = new ApmeRunner(store);
    runner._setConfig(baseCfg({ onlyWhenDisagreement: true }));
    runner._setDeterministicFn(async () => [
      { metric: 'lint_clean', score: 1, exitCode: 0, durationMs: 1, outputTail: '', command: 'lint' },
      { metric: 'build_ok',   score: 1, exitCode: 0, durationMs: 1, outputTail: '', command: 'build' },
      { metric: 'tests_pass', score: 1, exitCode: 0, durationMs: 1, outputTail: '', command: 'test' },
    ]);
    let judgeCalled = false;
    runner._setJudgeFn(async () => { judgeCalled = true; return '{"overall":0.9}'; });

    runner.enqueue({ runId });
    await runner.drain();

    expect(judgeCalled).toBe(false);
    const evals = store.listEvalsForRun(runId);
    expect(evals.filter((e) => e.layer === 'llm_judge').length).toBe(0);
    expect(evals.filter((e) => e.layer === 'deterministic').length).toBe(3);
  });

  it('does not notify onResult for no-op run evals', async () => {
    const collector = new ApmeCollector(store);
    const runId = collector.openRun({
      sessionId: 's-noop',
      agentType: 'openclaw',
      projectName: 'openclaw',
      taskPrompt: 'placeholder',
    });
    collector.closeRun('s-noop');

    const runner = new ApmeRunner(store);
    runner._setConfig({
      ...baseCfg({ sampleRate: 0 }),
      deterministic: { enabled: false, timeoutSec: 30, commands: {} },
    });

    let notified = 0;
    runner.onResult(() => { notified++; });

    runner.enqueue({ runId });
    await runner.drain();

    expect(store.listEvalsForRun(runId)).toHaveLength(0);
    expect(notified).toBe(0);
  });

  it('enqueueTurn skips judge for tool_only and empty turns', async () => {
    const collector = new ApmeCollector(store);
    const runId = collector.openRun({
      sessionId: 's-skip', agentType: 'claude-code', projectName: 'proj',
      projectPath: '/tmp/x',
    });

    // Turn A: tool_only — user prompt + 2 tool calls + empty response
    collector.ingestHook('s-skip', 'UserPromptSubmit', { message: { content: 'read the file' } });
    collector.ingestHook('s-skip', 'PreToolUse', { tool_name: 'Read' });
    collector.ingestHook('s-skip', 'PreToolUse', { tool_name: 'Bash' });
    const turnA = collector.getActiveTurnId('s-skip')!;
    collector.setTurnResponse('s-skip', '');

    // Turn B: empty — user prompt + no tools + no response
    collector.ingestHook('s-skip', 'UserPromptSubmit', { message: { content: 'hello?' } });
    const turnB = collector.getActiveTurnId('s-skip')!;
    collector.setTurnResponse('s-skip', '   ');

    // Turn C: text — real response
    collector.ingestHook('s-skip', 'UserPromptSubmit', { message: { content: 'what is 2+2' } });
    const turnC = collector.getActiveTurnId('s-skip')!;
    collector.setTurnResponse('s-skip', '4');

    const runner = new ApmeRunner(store);
    runner._setConfig(baseCfg());
    let judgeCallCount = 0;
    runner._setJudgeFn(async () => {
      judgeCallCount++;
      return '{"overall":0.7,"accuracy":0.8}';
    });

    runner.enqueueTurn({ runId, turnId: turnA, category: 'conversation' });
    runner.enqueueTurn({ runId, turnId: turnB, category: 'conversation' });
    runner.enqueueTurn({ runId, turnId: turnC, category: 'conversation' });
    // Give fire-and-forget microtasks a chance to resolve.
    await new Promise((r) => setImmediate(r));
    await new Promise((r) => setImmediate(r));

    expect(judgeCallCount).toBe(1);
    expect(store.listEvalsForTurn(turnA).length).toBe(0);
    expect(store.listEvalsForTurn(turnB).length).toBe(0);
    expect(store.listEvalsForTurn(turnC).length).toBeGreaterThan(0);
  });

  it('swallows judge errors without inserting partial rows', async () => {
    const collector = new ApmeCollector(store);
    const runId = collector.openRun({
      sessionId: 's-err', agentType: 'claude-code', projectName: 'proj',
      projectPath: '/tmp/x', taskPrompt: 'crash',
    });
    collector.closeRun('s-err', 1, '/tmp/x');

    const runner = new ApmeRunner(store);
    runner._setConfig(baseCfg());
    runner._setDeterministicFn(async () => [
      { metric: 'tests_pass', score: 0, exitCode: 1, durationMs: 10, outputTail: 'FAIL', command: 'test' },
    ]);
    runner._setJudgeFn(async () => { throw new Error('MLX server down'); });

    runner.enqueue({ runId });
    await runner.drain();

    const evals = store.listEvalsForRun(runId);
    expect(evals.filter((e) => e.layer === 'llm_judge').length).toBe(0);
    expect(evals.filter((e) => e.layer === 'deterministic').length).toBe(1);
  });
});

// ─── Deterministic runner against a real temp project ────────────────────────

describe('runDeterministic (end-to-end spawn)', () => {
  let store: ApmeStore = null;
  let project: string | null = null;

  beforeEach(async () => {
    store = await makeStore();
    project = tmpProject({
      'package.json': JSON.stringify({
        name: 'apme-fixture',
        scripts: { lint: 'true', build: 'true', test: 'true' },
      }),
      'README.md': 'fixture',
    });
    initGit(project);
  });

  afterEach(() => {
    closeStore(store);
    if (project) rmSync(project, { recursive: true, force: true });
    store = null; project = null;
  });

  it.skipIf(process.platform === 'win32')('runs sh-based commands against the project path and reports pass', async () => {
    // Dirty the worktree so hasChanges() returns true.
    writeFileSync(join(project, 'README.md'), 'dirty');

    const run: ApmeRunRow = {
      id: 'r1', sessionId: 's', agentType: 'claude-code',
      modelId: null, projectName: 'apme-fixture', projectPath: project,
      taskPrompt: null, startedAt: Date.now(),
    };
    // Override commands to avoid depending on pnpm/npm.
    const cfg: ApmeConfig = {
      ...DEFAULT_APME_CONFIG,
      deterministic: {
        enabled: true, timeoutSec: 30, trustedProjectRoots: [project],
        commands: { typescript: { lint: 'true', build: 'true', test: 'true' } },
      },
    };

    const results = await runDeterministic(run, cfg);
    expect(results.length).toBe(3);
    expect(results.every((r) => r.score === 1)).toBe(true);
    expect(results.map((r) => r.metric).sort()).toEqual(['build_ok', 'lint_clean', 'tests_pass']);
  });

  it.skipIf(process.platform === 'win32')('captures exit code 1 as tests_pass=0', async () => {
    writeFileSync(join(project, 'README.md'), 'dirty');
    const run: ApmeRunRow = {
      id: 'r2', sessionId: 's', agentType: 'claude-code',
      modelId: null, projectName: 'fx', projectPath: project,
      taskPrompt: null, startedAt: Date.now(),
    };
    const cfg: ApmeConfig = {
      ...DEFAULT_APME_CONFIG,
      deterministic: {
        enabled: true, timeoutSec: 30, trustedProjectRoots: [project],
        commands: { typescript: { lint: 'true', build: 'true', test: 'exit 1' } },
      },
    };
    const results = await runDeterministic(run, cfg);
    const tests = results.find((r) => r.metric === 'tests_pass');
    expect(tests?.score).toBe(0);
    expect(tests?.exitCode).toBe(1);
  });

  it('requires explicit trust for the exact project before evaluating commands', async () => {
    const run = { projectPath: project } as ApmeRunRow;
    const enabled = { ...DEFAULT_APME_CONFIG.deterministic, enabled: true };
    expect(await runDeterministic(run, DEFAULT_APME_CONFIG)).toEqual([]);
    expect(await runDeterministic(run, {
      ...DEFAULT_APME_CONFIG,
      deterministic: { ...enabled, trustedProjectRoots: [join(project, '..')] },
    })).toEqual([]);
  });

  it('skips entirely when the worktree has no changes', async () => {
    const run: ApmeRunRow = {
      id: 'r3', sessionId: 's', agentType: 'claude-code',
      modelId: null, projectName: 'fx', projectPath: project,
      taskPrompt: null, startedAt: Date.now(),
      gitBefore: 'same', gitAfter: 'same',
    };
    const cfg: ApmeConfig = {
      ...DEFAULT_APME_CONFIG,
      deterministic: {
        enabled: true, timeoutSec: 30, trustedProjectRoots: [project],
        commands: { typescript: { lint: 'true', build: 'true', test: 'true' } },
      },
    };
    const results = await runDeterministic(run, cfg);
    expect(results.length).toBe(0);
  });
});

// ─── Task evaluation listener (Step 2: score → timeline pipeline) ────────────

describe('onTaskEvaluated', () => {
  let store: ApmeStore = null;

  beforeEach(async () => { store = await makeStore(); });
  afterEach(() => { closeStore(store); });

  it('fires after enqueueTask resolves and carries the composite score + outcome', async () => {
    const collector = new ApmeCollector(store);
    const runId = collector.openRun({
      sessionId: 's-eval', agentType: 'claude-code', projectName: 'proj', projectPath: '/tmp/p',
    });
    collector.ingestHook('s-eval', 'UserPromptSubmit', { message: { content: 'add a feature' } });
    collector.setTurnResponse('s-eval', 'Added the feature, tests pass.');
    collector.ingestHook('s-eval', 'PostToolUse', {
      tool_name: 'TodoWrite',
      tool_input: { todos: [{ status: 'completed', content: 'a' }] },
    });

    const runner = new ApmeRunner(store);
    runner._setJudgeFn(async () => '{"overall":0.92,"task_completion":0.9,"summary":"feature landed clean"}');

    const events: Array<{ taskId: string; compositeScore: number | null; outcome: string; summary?: string }> = [];
    runner.onTaskEvaluated((e) => events.push({
      taskId: e.taskId, compositeScore: e.compositeScore, outcome: e.outcome, summary: e.summary,
    }));

    const tasks = store.listTasksForRun(runId);
    expect(tasks.length).toBe(1);
    const tid = tasks[0].id;
    runner.enqueueTask({ runId, taskId: tid, category: 'general', boundarySignal: 'todo_complete' });

    // enqueueTask is fire-and-forget; drain microtasks.
    for (let i = 0; i < 8; i++) await new Promise((r) => setImmediate(r));

    expect(events.length).toBeGreaterThanOrEqual(1);
    const e = events[0];
    expect(e.taskId).toBe(tid);
    expect(e.compositeScore).toBeCloseTo(0.92);
    expect(e.outcome).toBe('success');
    expect(e.summary).toContain('feature');

    // Task row should now carry the outcome class persisted from the
    // judge — drives the dashboard badge color + APME export.
    const stored = store.getTask(tid);
    expect(stored?.outcome).toBe('success');
    expect(stored?.compositeScore).toBeCloseTo(0.92);
  });

  it('derives outcome=fail for low composite scores', async () => {
    const collector = new ApmeCollector(store);
    const runId = collector.openRun({
      sessionId: 's-fail', agentType: 'codex-cli', projectName: 'p', projectPath: '/tmp/p',
    });
    collector.ingestHook('s-fail', 'UserPromptSubmit', { message: { content: 'fix the failing build' } });
    collector.setTurnResponse('s-fail', 'I tried, but the build still fails on the linker step.');
    collector.ingestHook('s-fail', 'PostToolUse', {
      tool_name: 'TodoWrite',
      tool_input: { todos: [{ status: 'completed', content: 'a' }] },
    });

    const runner = new ApmeRunner(store);
    runner._setJudgeFn(async () => '{"overall":0.2,"summary":"missed the goal"}');

    const captured: string[] = [];
    runner.onTaskEvaluated((e) => captured.push(e.outcome));

    const tasks = store.listTasksForRun(runId);
    runner.enqueueTask({ runId, taskId: tasks[0].id, boundarySignal: 'todo_complete' });
    for (let i = 0; i < 8; i++) await new Promise((r) => setImmediate(r));

    expect(captured).toContain('fail');
  });

  it('preserves a manually-set outcome — judge does not overwrite `abandoned`', async () => {
    // Bug surfaced by Codex stop-time review: `closeTaskExternal` writes
    // outcome='abandoned' synchronously, then the async judge resolves 5-30s
    // later and `runTaskEval` would overwrite it with the score-derived
    // class, silently losing the user's `agentdeck task cancel` gesture.
    const collector = new ApmeCollector(store);
    const runId = collector.openRun({
      sessionId: 's-manual-runner', agentType: 'openclaw', projectName: 'p', projectPath: '/tmp/p',
    });
    collector.ingestHook('s-manual-runner', 'UserPromptSubmit', { message: { content: 'try this approach again' } });
    collector.setTurnResponse('s-manual-runner', 'partial attempt — gave up halfway.');
    const ok = collector.closeTaskExternal('s-manual-runner', 'manual', 'abandoned');
    expect(ok).toBe(true);

    const tasks = store.listTasksForRun(runId);
    const tid = tasks[0].id;
    expect(store.getTask(tid)?.outcome).toBe('abandoned');

    const runner = new ApmeRunner(store);
    // Score 0.55 → derived outcome would normally be 'partial' and clobber.
    runner._setJudgeFn(async () => '{"overall":0.55,"summary":"some progress but unfinished"}');

    const captured: string[] = [];
    runner.onTaskEvaluated((e) => captured.push(e.outcome));

    runner.enqueueTask({ runId, taskId: tid, category: 'general', boundarySignal: 'manual' });
    for (let i = 0; i < 8; i++) await new Promise((r) => setImmediate(r));

    const final = store.getTask(tid);
    expect(final?.outcome).toBe('abandoned');
    expect(final?.compositeScore).toBeCloseTo(0.55);
    expect(final?.summary).toContain('progress');
    expect(captured).toContain('abandoned');
  });
});

// ─── buildJudgePrompt sanity ─────────────────────────────────────────────────

describe('buildJudgePrompt', () => {
  it('includes rubric prompt + task + context fields', async () => {
    const run: ApmeRunRow = {
      id: 'r', sessionId: 's', agentType: 'openclaw',
      modelId: 'claude-sonnet-4-6', projectName: 'proj', projectPath: null,
      taskPrompt: 'Add dark mode toggle', startedAt: Date.now(), exitCode: 0,
    };
    const out = await buildJudgePrompt(run, 'You are a judge. Score 0-1.', true);
    expect(out).toContain('You are a judge');
    expect(out).toContain('Add dark mode toggle');
    expect(out).toContain('agent_type: openclaw');
    expect(out).toContain('model: claude-sonnet-4-6');
    expect(out).toContain('deterministic_checks: passed');
    expect(out).toContain('Respond with strict JSON only.');
  });

  it('collects the diff with user diff drivers disabled (--no-ext-diff)', async () => {
    // External diff drivers run once per matching file and can be arbitrarily
    // slow (real case: a Java xlsx comparator whose JVM startup alone exceeds
    // collectDiff's 4s budget). The judge diff must therefore never invoke them.
    const dir = tmpProject({ 'a.txt': 'old line\n' });
    try {
      initGit(dir);
      execSync('git config diff.marker.command "echo EXTERNAL_DIFF_DRIVER_RAN #"', { cwd: dir });
      writeFileSync(join(dir, '.gitattributes'), '*.txt diff=marker\n');
      writeFileSync(join(dir, 'a.txt'), 'new line\n');

      // Control: with drivers active, a plain `git diff` emits driver output —
      // proves the fixture driver is actually wired before asserting we skip it.
      const plain = execSync('git diff HEAD', { cwd: dir, encoding: 'utf-8' });
      expect(plain).toContain('EXTERNAL_DIFF_DRIVER_RAN');

      const run: ApmeRunRow = {
        id: 'r', sessionId: 's', agentType: 'claude-code',
        modelId: 'm', projectName: 'proj', projectPath: dir,
        taskPrompt: 'edit a.txt', startedAt: Date.now(), exitCode: 0,
        taskCategory: 'coding',
      };
      const out = await buildJudgePrompt(run, 'You are a judge.', true);
      expect(out).not.toContain('EXTERNAL_DIFF_DRIVER_RAN');
      expect(out).toContain('+new line');
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

// ─── Judge platform gate ─────────────────────────────────────────────────────

describe('judgeBackendSupported', () => {
  const j = (backend: ApmeConfig['judge']['backend']) => ({ ...DEFAULT_APME_CONFIG.judge, backend });

  it('darwin supports every backend', () => {
    for (const b of ['foundationModels', 'mlx', 'openai', 'api', 'openclaw'] as const) {
      expect(judgeBackendSupported(j(b), 'darwin')).toBe(true);
    }
  });

  it('darwin-only backends (foundationModels, mlx) are unsupported elsewhere', () => {
    expect(judgeBackendSupported(j('foundationModels'), 'win32')).toBe(false);
    expect(judgeBackendSupported(j('foundationModels'), 'linux')).toBe(false);
    expect(judgeBackendSupported(j('mlx'), 'win32')).toBe(false);
    expect(judgeBackendSupported(j('mlx'), 'linux')).toBe(false);
  });

  it('portable backends stay supported off-darwin', () => {
    expect(judgeBackendSupported(j('openai'), 'win32')).toBe(true);
    expect(judgeBackendSupported(j('api'), 'linux')).toBe(true);
    expect(judgeBackendSupported(j('openclaw'), 'win32')).toBe(true);
  });
});

// ─── Judge failure backoff ───────────────────────────────────────────────────

describe('judge failure backoff', () => {
  let store: ApmeStore = null;
  beforeEach(async () => { store = await makeStore(); });
  afterEach(() => { closeStore(store); store = null; });

  function cfg(): ApmeConfig {
    return {
      ...DEFAULT_APME_CONFIG,
      deterministic: { enabled: false, timeoutSec: 30, commands: {} },
      judge: { ...DEFAULT_APME_CONFIG.judge, sampleRate: 1, onlyWhenDisagreement: false },
    };
  }

  function closeNewRun(sessionId: string): string {
    const collector = new ApmeCollector(store);
    const runId = collector.openRun({
      sessionId, agentType: 'claude-code', projectName: 'proj', taskPrompt: 'do a thing',
    });
    collector.closeRun(sessionId);
    return runId;
  }

  it('a failed judge blocks immediate re-enqueue and retries after the backoff expires', async () => {
    const runId = closeNewRun('s-backoff');
    const runner = new ApmeRunner(store);
    runner._setConfig(cfg());
    let judgeCalls = 0;
    runner._setJudgeFn(async () => { judgeCalls++; throw new Error('backend down'); });

    runner.enqueue({ runId });
    await runner.drain();
    expect(judgeCalls).toBe(1);
    expect(store.listEvalsForRun(runId)).toHaveLength(0);

    // The daemon's 30s eval timer would re-enqueue right away (the run still
    // has no eval rows) — the backoff must swallow it instead of re-judging.
    runner.enqueue({ runId });
    await runner.drain();
    expect(judgeCalls).toBe(1);

    // After the backoff window passes, the retry goes through again.
    runner._expireJudgeBackoffForTests(runId);
    runner.enqueue({ runId });
    await runner.drain();
    expect(judgeCalls).toBe(2);
  });

  it('a successful judge clears the failure state and persists evals', async () => {
    const runId = closeNewRun('s-recover');
    const runner = new ApmeRunner(store);
    runner._setConfig(cfg());
    let fail = true;
    let judgeCalls = 0;
    runner._setJudgeFn(async () => {
      judgeCalls++;
      if (fail) throw new Error('backend down');
      return '{"intent":0.8,"correctness":0.8,"style":0.8,"convention":0.8,"overall":0.8,"reasoning":"ok"}';
    });

    runner.enqueue({ runId });
    await runner.drain();
    expect(judgeCalls).toBe(1);

    fail = false;
    runner._expireJudgeBackoffForTests(runId);
    runner.enqueue({ runId });
    await runner.drain();
    expect(judgeCalls).toBe(2);
    expect(store.listEvalsForRun(runId).filter((e) => e.layer === 'llm_judge').length).toBeGreaterThan(0);
  });

  it('parks the run after JUDGE_RETRY_MAX_ATTEMPTS failures until restart', async () => {
    const runId = closeNewRun('s-parked');
    const runner = new ApmeRunner(store);
    runner._setConfig(cfg());
    let judgeCalls = 0;
    runner._setJudgeFn(async () => { judgeCalls++; throw new Error('backend down'); });

    for (let i = 0; i < ApmeRunner.JUDGE_RETRY_MAX_ATTEMPTS; i++) {
      runner._expireJudgeBackoffForTests(runId); // no-op before the first failure
      runner.enqueue({ runId });
      await runner.drain();
    }
    expect(judgeCalls).toBe(ApmeRunner.JUDGE_RETRY_MAX_ATTEMPTS);

    // Final failure parks the run at +Infinity — no expiry helper here, and
    // no wall-clock wait can unpark it; only a daemon restart does.
    runner.enqueue({ runId });
    await runner.drain();
    expect(judgeCalls).toBe(ApmeRunner.JUDGE_RETRY_MAX_ATTEMPTS);
  });
});
