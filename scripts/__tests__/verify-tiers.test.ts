/**
 * scripts/verify.mjs decides what the changed-area tier runs. A wrong path
 * glob or a missed test silently narrows "verified" to "not looked at", so the
 * selection rules are pinned here; the step list itself is gated by
 * verification-catalog.test.ts.
 */
import { describe, expect, it } from 'vitest';
import { execFileSync, spawnSync } from 'node:child_process';
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { executionScope, globToRegExp, stepTouched, vitestRelatedPlan } from '../verify.mjs';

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
    const plan = vitestRelatedPlan(['shared/src/task-title.ts', 'android/app/build.gradle.kts', 'apple/AgentDeck/App.swift'], noTests);
    expect(plan?.args).toEqual(['vitest', 'related', '--run', '--passWithNoTests', 'shared/src/task-title.ts']);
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
