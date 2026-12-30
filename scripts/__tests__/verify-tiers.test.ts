/**
 * scripts/verify.mjs decides what the changed-area tier runs. A wrong path
 * glob or a missed test silently narrows "verified" to "not looked at", so the
 * selection rules are pinned here; the step list itself is gated by
 * verification-catalog.test.ts.
 */
import { describe, expect, it } from 'vitest';
import { execFileSync, spawn, spawnSync } from 'node:child_process';
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { changedAction, executionScope, globToRegExp, macOnlySwift, reuseKeys, skipsSoak, stepTouched, vitestRelatedPlan } from '../verify.mjs';

describe('catalog path globs', () => {
  it('keeps * inside one segment and lets ** cross directories', () => {
    expect(globToRegExp('shared/src/*protocol*.ts').test('shared/src/gateway-protocol.ts')).toBe(true);
    expect(globToRegExp('shared/src/*protocol*.ts').test('shared/src/sub/protocol.ts')).toBe(false);
    expect(globToRegExp('android/**').test('android/app/src/main/Foo.kt')).toBe(true);
    expect(globToRegExp('*/package.json').test('bridge/package.json')).toBe(true);
    expect(globToRegExp('*/package.json').test('package.json')).toBe(false);
  });

  it('lets a leading **/ match a file at the repository root too', () => {
    expect(globToRegExp('**/*.md').test('README.md')).toBe(true);
    expect(globToRegExp('**/*.md').test('docs/testing.md')).toBe(true);
    expect(globToRegExp('**/*.md').test('docs/testing.mdx')).toBe(false);
  });
});

describe('changed-area Vitest selection', () => {
  const noTests = () => '';

  it('runs the whole suite when a package manifest, the lockfile, a tsconfig or the Vitest config changed', () => {
    for (const file of ['package.json', 'bridge/package.json', 'services/dot-relay/package.json', 'services/dot-relay/tsconfig.json', 'pnpm-workspace.yaml', 'pnpm-lock.yaml', 'vitest.config.ts', 'shared/tsconfig.json']) {
      expect(vitestRelatedPlan([file], noTests)?.args, file).toEqual(['vitest', 'run']);
    }
  });

  it('passes changed TypeScript to vitest related and leaves native sources to their own steps', () => {
    const plan = vitestRelatedPlan(['bridge/src/calendar.ts', 'android/app/build.gradle.kts', 'apple/AgentDeck/App.swift'], noTests);
    expect(plan?.args).toEqual(['vitest', 'related', '--run', '--passWithNoTests', 'bridge/src/calendar.ts']);
  });

  it('runs the whole suite for a shared source, which other packages import from dist', () => {
    expect(vitestRelatedPlan(['shared/src/protocol.ts'], noTests)?.args).toEqual(['vitest', 'run']);
    expect(vitestRelatedPlan(['shared/src/__tests__/task-title.test.ts'], noTests)?.args).toContain('related');
  });

  it('adds a test that reads a changed source file as text', () => {
    const plan = vitestRelatedPlan(['bridge/src/calendar.ts'], (test) =>
      test === 'scripts/__tests__/verify-tiers.test.ts' ? "readFileSync('bridge/src/calendar.ts')" : '');
    expect(plan?.args).toContain('scripts/__tests__/verify-tiers.test.ts');
  });

  it('adds a test that reads a changed non-code file by name, which no import graph shows', () => {
    const plan = vitestRelatedPlan(['shared/ci-wait-projection-vectors.json'], (test) =>
      test === 'shared/src/__tests__/ci-wait-sync.test.ts' ? "import projection from '../../ci-wait-projection-vectors.json';" : '');
    expect(plan?.args).toContain('shared/src/__tests__/ci-wait-sync.test.ts');
  });

  it('includes the Hermes subprocess tests for the observer and its Python fixtures', () => {
    for (const path of ['hooks/hermes-agentdeck/__init__.py', 'hooks/hermes-tests/test_observer.py']) {
      expect(vitestRelatedPlan([path])?.args, path).toContain('hooks/src/__tests__/hermes-install.test.ts');
    }
  });

  it('ignores names too generic to identify a reader', () => {
    expect(vitestRelatedPlan(['esp32/README.md'], () => 'README.md everywhere')).toBeNull();
  });

  it('runs nothing when no change is visible to Vitest', () => {
    expect(vitestRelatedPlan([], noTests)).toBeNull();
    expect(vitestRelatedPlan(['deleted/file/that/does-not-exist.ts'], noTests)).toBeNull();
  });
});

const catalog = JSON.parse(readFileSync('scripts/verification-catalog.json', 'utf8'));
const selected = (path: string) => catalog.steps.filter((s: { tiers: string[] }) =>
  s.tiers.includes('changed') && stepTouched(s, [path])).map((s: { id: string }) => s.id);

describe('changed paths across local and hosted gates', () => {
  it('builds and type-checks nested workspaces without rebuilding for an unrelated document', () => {
    const workspace = readFileSync('pnpm-workspace.yaml', 'utf8').split('\n\n')[0];
    const packages = [...workspace.matchAll(/^  - (\S+)$/gm)].map((m) => m[1]);
    expect(packages).toContain('services/dot-relay');
    for (const pkg of packages) {
      for (const file of ['package.json', 'tsconfig.json', 'src/main.ts']) {
        const path = `${pkg}/${file}`;
        expect(selected(path), path).toEqual(expect.arrayContaining(['build', 'typecheck']));
      }
    }
    expect(selected('pnpm-workspace.yaml')).toEqual(expect.arrayContaining(['build', 'typecheck']));
    for (const doc of ['docs/agent-harness.md', 'docs/devlog/entries/example.md']) {
      expect(selected(doc)).toEqual(expect.arrayContaining(['docs', 'design-catalog']));
      expect(selected(doc)).not.toContain('pages-parity');
      expect(selected(doc)).not.toContain('build');
    }
    expect(selected('docs/devlog/entries/example.md')).toContain('devlog');
    expect(selected('docs/esp32.md')).toContain('pages-parity');
  });

  it('runs both native consumers for each Android vector and selects both on unreadable diffs', () => {
    const paths = ['shared/resident-label-vectors.json', 'shared/floor-spacing-vectors.json',
      'shared/credit-balance-vectors.json'];
    const fixtures = execFileSync('git', ['ls-files', '-z', 'android/app/src/test/*.kt'], { encoding: 'utf8' })
      .split('\0').filter(Boolean).flatMap((f) => readFileSync(f, 'utf8').match(/[a-z][a-z0-9-]+-vectors\.json/g) ?? []);
    expect(fixtures.length).toBeGreaterThan(0);
    for (const file of fixtures) expect(selected(`shared/${file}`), file).toContain('android');
    for (const path of paths) expect(selected(path), path).toEqual(expect.arrayContaining(['android', 'apple-macos']));
    const python = [
      'import json,runpy,sys',
      'select = runpy.run_path("scripts/product-ci-scope.py")["select"]',
      'print(json.dumps([list(select({p})) for p in sys.argv[1:]] + [list(select(None))]))',
    ].join('\n');
    const results = JSON.parse(execFileSync('python3', ['-c', python, ...paths, 'README.md', 'integrations/vobot/main.py', 'unknown', '.github/workflows/ci.yml'], { encoding: 'utf8' }));
    const native = ['runtime=true', 'vobot=false', 'apple=true', 'android=true'];
    const all = ['runtime=true', 'vobot=true', 'apple=true', 'android=true'];
    expect(results).toEqual([native, native, native,
      ['runtime=false', 'vobot=false', 'apple=false', 'android=false'],
      ['runtime=true', 'vobot=true', 'apple=false', 'android=false'],
      ['runtime=true', 'vobot=false', 'apple=false', 'android=false'], all, all]);
  });
});

describe('what a small native edit runs locally', () => {
  type Step = { id: string; gate: string; tiers: string[]; paths?: string[]; changed?: { hosted_unless?: string[]; except?: string[]; soak_unless?: string[] } };
  const steps = catalog.steps as Step[];
  const actions = (path: string, macOnly = false) => Object.fromEntries(steps.filter((s) => s.tiers.includes('changed') && s.paths)
    .map((s) => [s.id, changedAction(s, [path], () => macOnly)]).filter(([, action]) => action));

  it('tests one macOS configuration for daemon code and leaves the optimized variants to CI', () => {
    const got = actions('apple/AgentDeck/Daemon/Server/DaemonServer.swift', true);
    expect(got).toMatchObject({ 'apple-macos': 'run', 'apple-macos-release': 'hosted', 'apple-dot-macos': 'hosted', 'apple-dot-ios': 'hosted' });
    expect(got).not.toHaveProperty('apple-ios');
    expect(actions('apple/AgentDeck/UI/Monitor/MonitorView.swift')).toMatchObject({ 'apple-macos': 'run', 'apple-ios': 'run' });
  });

  it('runs every variant when the build settings or the Dot boundary change', () => {
    for (const path of ['apple/project.yml', 'apple/AgentDeck/Resources/AgentDeck.entitlements', 'apple/AgentDeck/Daemon/Dot/DotHost.swift']) {
      expect(actions(path), path).toMatchObject({ 'apple-macos': 'run', 'apple-macos-release': 'run', 'apple-dot-macos': 'run', 'apple-dot-ios': 'run' });
    }
  });

  it('holds a socket open for two minutes only when the connection code changed', () => {
    const macos = steps.find((s) => s.id === 'apple-macos')!;
    expect(skipsSoak(macos, ['apple/AgentDeck/UI/Monitor/MonitorView.swift'])).toBe(true);
    const guarded = execFileSync('git', ['grep', '-lE', '(class|actor) (BridgeConnection|WebSocketServer)( |:|$)', '--', 'apple/AgentDeck'], { encoding: 'utf8' }).trim().split('\n');
    expect(guarded).toHaveLength(2);
    for (const file of guarded) expect(skipsSoak(macos, ['README.md', file]), file).toBe(false);
    expect(skipsSoak(steps.find((s) => s.id === 'android')!, [])).toBe(false);
    // The hosted run never sets the flag, so CI always holds the socket.
    expect(readFileSync('.github/workflows/apple-test.yml', 'utf8')).not.toContain('AGENTDECK_SKIP_SOAK');
  });

  it('validates submission tooling separately from app compilation', () => {
    const validator = 'apple/scripts/validate-appstore-submission.sh';
    expect(Object.keys(actions(validator)).filter(id => id.startsWith('apple-'))).toEqual(['apple-submission']);
    const mac = steps.find(s => s.id === 'apple-macos')!;
    expect(changedAction(mac, [validator, 'apple/AgentDeck/App/App.swift'])).toBe('run');
  });

  it('builds nothing native for a document', () => {
    for (const path of ['esp32/AGENTS.md', 'esp32/sim/README.md', 'apple/APP_REVIEW_NOTES.md', 'apple/appstore-submission/README.md']) {
      const native = Object.keys(actions(path)).filter((id) => /^(?:apple-(?!submission)|esp32-|android)/.test(id));
      expect(native, path).toEqual([]);
    }
    expect(actions('esp32/src/main.cpp')).toMatchObject({ 'esp32-host': 'run', 'esp32-sim': 'run' });
  });

  it('leaves a step to CI only where the pull request job is selected by the same files and builds that variant', () => {
    const ci = steps.find((s) => s.id === 'apple-macos')!.paths!;
    const workflow = readFileSync('.github/workflows/apple-test.yml', 'utf8');
    const deferred = (catalog.steps as Array<Step & { run: string }>).filter((s) => s.changed?.hosted_unless);
    expect(deferred.map((s) => s.id)).toEqual(['apple-macos-release', 'apple-dot-macos', 'apple-dot-ios']);
    for (const step of deferred) {
      const prefix = (glob: string) => glob.replace(/\*\*$/, '');
      expect(step.paths!.filter((p) => !ci.some((c) => c === p || (c.endsWith('/**') && prefix(p).startsWith(prefix(c))))), step.id).toEqual([]);
      const [, platform, configuration] = /verify-build\.sh (\w+) (\w+)$/.exec(step.run)!;
      expect(workflow).toContain(platform === 'macOS' ? `verify_configuration ${configuration} ` : `-configuration ${configuration} `);
    }
  });

  it('has no narrowing pattern that matches no tracked file', () => {
    const tracked = execFileSync('git', ['ls-files'], { encoding: 'utf8' }).split('\n');
    const dead = steps.flatMap((s) => [...(s.changed?.except ?? []), ...(s.changed?.hosted_unless ?? []), ...(s.changed?.soak_unless ?? [])]
      .filter((glob) => !tracked.some((f) => globToRegExp(glob).test(f))).map((glob) => `${s.id}: ${glob}`));
    expect(dead).toEqual([]);
  });

  it('calls a Swift file macOS-only just when nothing sits outside its guard', () => {
    expect(macOnlySwift('// note\n#if os(macOS)\nimport AppKit\n#if DEBUG\nlet a = 1\n#else\nlet a = 2\n#endif\n#endif\n')).toBe(true);
    expect(macOnlySwift('import Foundation\n#if os(macOS)\n#endif\n')).toBe(false);
    expect(macOnlySwift('#if os(macOS)\n#endif\nlet shared = 1\n')).toBe(false);
    expect(macOnlySwift('#if os(macOS)\nlet a = 1\n#else\nlet a = 2\n#endif\n')).toBe(false);
    expect(macOnlySwift('#if os(macOS) || os(iOS)\n#endif\n')).toBe(false);
    expect(macOnlySwift('')).toBe(false);
  });
});

describe('repeating and sharing work', () => {
  it('keys a pass on the whole tree for quick and on the step area for changed', () => {
    const step = { id: 'x', run: 'true', paths: ['bridge/**'] };
    const row = (path: string, oid: string) => `100644 blob ${oid}\t${path}`;
    const rows = [row('bridge/a.ts', '1'), row('docs/a.md', '1')];
    const first = reuseKeys(step, rows, 'env');
    const doc = reuseKeys(step, [rows[0]!, row('docs/a.md', '2')], 'env');
    expect(doc.area).toBe(first.area);
    expect(doc.tree).not.toBe(first.tree);
    expect(reuseKeys(step, [row('bridge/a.ts', '2'), rows[1]!], 'env').area).not.toBe(first.area);
    expect(reuseKeys({ ...step, run: 'false' }, rows, 'env').area).not.toBe(first.area);
    expect(reuseKeys(step, rows, 'other').area).not.toBe(first.area);
  });

  /** A repository whose two steps append to a log, so a test can count real runs. */
  function fixture(command = 'echo ran >> "$LOG"') {
    const dir = mkdtempSync(join(tmpdir(), 'verify-reuse-'));
    const git = (...args: string[]) => execFileSync('git', args, { cwd: dir, encoding: 'utf8' });
    git('init', '-q');
    mkdirSync(join(dir, 'scripts'));
    copyFileSync('scripts/verify.mjs', join(dir, 'scripts/verify.mjs'));
    writeFileSync(join(dir, '.gitignore'), 'coverage\nlog\n');
    writeFileSync(join(dir, 'source.txt'), 'one');
    writeFileSync(join(dir, 'scripts/verification-catalog.json'), JSON.stringify({
      tiers: ['quick', 'full'].map((id) => ({ id, name: id })),
      steps: [{ id: 'a', name: 'a', tiers: ['quick', 'full'], run: command, heavy: true }],
    }));
    const env = { ...process.env, LOG: join(dir, 'log') };
    const args = (tier: string, ...more: string[]) => ['scripts/verify.mjs', '--tier', tier, ...more];
    return {
      dir, env, args,
      run: (tier: string, ...more: string[]) => spawnSync(process.execPath, args(tier, ...more), { cwd: dir, env, encoding: 'utf8' }),
      count: () => (existsSync(env.LOG) ? readFileSync(env.LOG, 'utf8').split('\n').filter(Boolean).length : 0),
      receipt: () => JSON.parse(readFileSync(join(dir, 'coverage/verify/quick.json'), 'utf8')),
    };
  }

  it('skips a repeat on the same content, reruns after an edit, and never reuses for a release', () => {
    const f = fixture();
    try {
      f.run('quick');
      f.run('quick');
      expect(f.count()).toBe(1);
      expect(f.receipt().steps[0]).toMatchObject({ status: 'pass', reused_from: expect.any(String) });
      f.run('quick', '--fresh');
      expect(f.count()).toBe(2);
      writeFileSync(join(f.dir, 'source.txt'), 'two');
      f.run('quick');
      expect(f.count()).toBe(3);
      f.run('full');
      expect(f.count()).toBe(4);
    } finally {
      rmSync(f.dir, { recursive: true, force: true });
    }
  }, 30_000);

  it('does not remember a failure, or a pass on content edited during the run', () => {
    const failing = fixture('echo ran >> "$LOG"; exit 75');
    const edited = fixture('echo ran >> "$LOG"; date >> source.txt; echo "$$" >> source.txt');
    try {
      // 75 is also the status the lock command uses for "busy".
      expect(failing.run('quick').status).toBe(1);
      failing.run('quick');
      expect(failing.count()).toBe(2);
      edited.run('quick');
      edited.run('quick');
      expect(edited.count()).toBe(2);
    } finally {
      for (const f of [failing, edited]) rmSync(f.dir, { recursive: true, force: true });
    }
  }, 30_000);

  const locker = { darwin: 'lockf', linux: 'flock' }[process.platform as string];
  it.runIf(locker && spawnSync('sh', ['-c', `command -v ${locker}`]).status === 0)('runs heavy steps one at a time, and stops waiting at the limit', async () => {
    const f = fixture('echo start >> "$LOG"; sleep 1; echo end >> "$LOG"');
    try {
      const go = (env = {}) => new Promise<void>((done) => {
        spawn(process.execPath, f.args('quick', '--fresh'), { cwd: f.dir, env: { ...f.env, ...env }, stdio: 'ignore' }).on('close', () => done());
      });
      await Promise.all([go(), go(), go()]);
      const order = () => readFileSync(f.env.LOG, 'utf8').trim().split('\n');
      expect(order()).toEqual(['start', 'end', 'start', 'end', 'start', 'end']);
      // A holder that outlasts the limit does not block the check for good.
      const lock = join(f.dir, '.git/agentdeck-verify.lock');
      const holder = spawn(locker!, process.platform === 'darwin' ? ['-k', lock, 'sleep', '20'] : ['-o', lock, 'sleep', '20'], { stdio: 'ignore' });
      await new Promise((done) => setTimeout(done, 300));
      await go({ AGENTDECK_VERIFY_SLOT_WAIT: '1' });
      expect(order()).toHaveLength(8);
      holder.kill('SIGTERM');
    } finally {
      rmSync(f.dir, { recursive: true, force: true });
    }
  }, 40_000);
});

describe('verification scope', () => {
  it('distinguishes omitted checks, an early stop and an explicit skipped result', () => {
    expect(executionScope(['a', 'b', 'c', 'd'], ['a', 'b'], [{ id: 'a', status: 'skip' }], new Set(['c'])).omitted)
      .toEqual([{ id: 'b', reason: 'stopped early' }, { id: 'c', reason: '--skip' }, { id: 'd', reason: '--only' }]);
  });

  it('keeps the full local receipt when a later run selects only some steps', () => {
    const dir = mkdtempSync(join(tmpdir(), 'verify-receipts-'));
    try {
      mkdirSync(join(dir, 'scripts'));
      copyFileSync('scripts/verify.mjs', join(dir, 'scripts/verify.mjs'));
      writeFileSync(join(dir, 'scripts/verification-catalog.json'), JSON.stringify({
        tiers: [{ id: 'full', name: 'Pre-release' }],
        steps: ['a', 'b'].map((id) => ({ id, name: id, tiers: ['full'], manual: true })),
      }));
      const run = (...args: string[]) => execFileSync(process.execPath, ['scripts/verify.mjs', '--tier', 'full',
        '--attest', 'a=pass', '--attest', 'b=pass', ...args], { cwd: dir });
      const read = (name: string) => readFileSync(join(dir, 'coverage/verify', name), 'utf8');
      run();
      const first = read('full.json');
      expect(JSON.parse(first).result).toBe('pass');
      run('--only', 'a');
      expect(read('full.json')).toBe(first);
      expect(JSON.parse(read('full-partial.json'))).toMatchObject({
        schema: 2, result: 'partial', catalog_sha256: expect.stringMatching(/^[a-f0-9]{64}$/),
        scope: { planned: ['a', 'b'], selected: ['a'], omitted: [{ id: 'b', reason: '--only' }] },
      });
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('refuses a filtered release record before running a check or writing a receipt', () => {
    const run = spawnSync(process.execPath, ['scripts/verify.mjs', '--tier', 'full', '--record',
      '--allow-dirty', '--dry-run', '--only', 'docs'], { encoding: 'utf8' });
    expect(run.status).toBe(2);
    expect(run.stderr).toContain('--record requires every full-tier step');
  });
});

it('design lint reads new sources, escapes control characters and ignores local SDK copies', () => {
  const dir = mkdtempSync(join(tmpdir(), 'design-lint-'));
  try {
    execFileSync('git', ['init', '-q'], { cwd: dir });
    mkdirSync(join(dir, 'design'));
    for (const file of ['lint.sh', 'lint-report.mjs']) {
      copyFileSync(join('design', file), join(dir, 'design', file));
    }
    writeFileSync(join(dir, '.gitignore'), 'ignored.js\n');
    const source = 'a { color:\t"#123456"; /* | */ }\n';
    writeFileSync(join(dir, 'ignored.js'), source);
    writeFileSync(join(dir, '새 파일.css'), source);
    const run = spawnSync('bash', ['design/lint.sh', '--json'], { cwd: dir, encoding: 'utf8' });
    expect(run.status, run.stderr).toBe(1);
    expect(JSON.parse(run.stdout).records).toEqual([
      { rule: 'R2_hardcoded_hex', file: './새 파일.css', line: 1, text: source.trim() },
    ]);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

it('limits ESLint to tracked and new source files even with a built local SDK', () => {
  const dir = mkdtempSync(join(tmpdir(), 'eslint-inputs-'));
  try {
    execFileSync('git', ['init', '-q'], { cwd: dir });
    mkdirSync(join(dir, 'scripts'));
    symlinkSync(resolve('node_modules'), join(dir, 'node_modules'), 'junction');
    copyFileSync('scripts/check-eslint-baseline.mjs', join(dir, 'scripts/check-eslint-baseline.mjs'));
    writeFileSync(join(dir, 'scripts/eslint-baseline.json'), '{"errors":0}');
    writeFileSync(join(dir, 'eslint.config.mjs'), 'export default [{ rules: { "no-debugger": "error" } }];');
    writeFileSync(join(dir, '.gitignore'), 'ignored.js\nnode_modules\n');
    for (const name of ['tracked.js', 'new file.js', 'ignored.js']) writeFileSync(join(dir, name), 'debugger;');
    execFileSync('git', ['add', 'tracked.js'], { cwd: dir });
    const run = spawnSync(process.execPath, ['scripts/check-eslint-baseline.mjs'], { cwd: dir, encoding: 'utf8' });
    expect(run.status, run.stderr).toBe(1);
    expect(run.stdout).toContain('ESLint: 2 errors');
    expect(run.stderr).toContain('tracked.js:1');
    expect(run.stderr).toContain('new file.js:1');
    expect(run.stderr).not.toContain('ignored.js');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

it('validates tracked skill link targets and local changes with core.symlinks disabled', () => {
  const dir = mkdtempSync(join(tmpdir(), 'skill-links-'));
  const git = (...args: string[]) => execFileSync('git', args, { cwd: dir, encoding: 'utf8' }).trim();
  const check = () => spawnSync(process.execPath, ['scripts/check-docs.mjs'], { cwd: dir, encoding: 'utf8' });
  try {
    git('init', '-q');
    git('config', 'core.symlinks', 'false');
    mkdirSync(join(dir, 'scripts'));
    copyFileSync('scripts/check-docs.mjs', join(dir, 'scripts/check-docs.mjs'));
    mkdirSync(join(dir, '.agents/skills/demo'), { recursive: true });
    writeFileSync(join(dir, '.agents/skills/demo/SKILL.md'), '# Demo\n');
    mkdirSync(join(dir, '.claude/skills'), { recursive: true });
    const file = '.claude/skills/demo';
    const target = '../../.agents/skills/demo';
    const stageLink = (value: string) => {
      writeFileSync(join(dir, file), value);
      const oid = git('hash-object', '-w', '--no-filters', file);
      git('update-index', '--add', '--cacheinfo', `120000,${oid},${file}`);
    };
    stageLink(target);
    const valid = check();
    expect(valid.status, valid.stderr).toBe(0);
    rmSync(join(dir, file));
    expect(check().stderr).toContain(`${file}: expected a tracked symlink`);
    writeFileSync(join(dir, file), target + '-local');
    expect(check().stderr).toContain(`${file}: expected a tracked symlink`);
    stageLink(target + '-staged');
    expect(check().stderr).toContain(`${file}: expected a tracked symlink`);
    git('update-index', '--force-remove', file);
    writeFileSync(join(dir, file), target);
    git('add', file);
    expect(check().stderr).toContain(`${file}: expected a tracked symlink`);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}, 30_000);

it('loads daemon policy for both the WebSocket entry point and local trust rules', () => {
  const header = readFileSync('.claude/rules/daemon-lifecycle.md', 'utf8').split('---')[1];
  const patterns = [...header.matchAll(/^\s*- "([^"]+)"/gm)].map((m) => globToRegExp(m[1]));
  for (const path of ['bridge/src/ws-server.ts', 'shared/src/local-trust.ts']) {
    expect(patterns.some((re) => re.test(path)), path).toBe(true);
  }
});
