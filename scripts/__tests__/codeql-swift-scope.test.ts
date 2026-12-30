import { execFileSync } from 'node:child_process';
import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { expect, it } from 'vitest';

it('only omits Swift for known unrelated regular files', () => {
  const dir = mkdtempSync(join(tmpdir(), 'codeql-scope-'));
  const git = (...args: string[]) => execFileSync('git', args, { cwd: dir });
  const decision = (base: string) => execFileSync('python3', [
    resolve('scripts/codeql-swift-scope.py'), base, 'HEAD',
  ], { cwd: dir, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
  const commit = () => {
    git('add', '-A');
    git('-c', 'user.name=test', '-c', 'user.email=test@example.com', '-c', 'commit.gpgsign=false',
      'commit', '-qm', 'fixture');
  };
  try {
    git('init', '-q');
    mkdirSync(join(dir, 'docs'));
    writeFileSync(join(dir, 'README.md'), 'original');
    commit();
    expect(decision('HEAD')).toBe('unaffected=false');
    expect(decision('unknown-revision')).toBe('unaffected=false');
    writeFileSync(join(dir, 'README.md'), 'updated');
    commit();
    expect(decision('HEAD^')).toBe('unaffected=true');
    writeFileSync(join(dir, 'docs/appstore-metadata-draft.md'), 'release input');
    commit();
    expect(decision('HEAD~2')).toBe('unaffected=false');
    git('mv', 'docs/appstore-metadata-draft.md', 'SECURITY.md');
    commit();
    expect(decision('HEAD^')).toBe('unaffected=false');
    chmodSync(join(dir, 'SECURITY.md'), 0o755);
    git('update-index', '--chmod=+x', 'SECURITY.md');
    commit();
    expect(decision('HEAD^')).toBe('unaffected=false');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

it('distinguishes unrelated changes from Swift build inputs and unknown files', () => {
  const files = [
    'bridge/src/server.ts', 'android/app/build.gradle.kts', 'esp32/src/main.cpp',
    '.github/workflows/apple-release.yml', 'scripts/verification-catalog.json',
    'apple/AgentDeck/Main.swift', 'shared/glance-raster/include/header.h',
    'generated/protocol/AgentCommand.swift', 'bridge/assets/fonts/font.ttf',
    'bridge/src/glance-frame.ts', 'design/brand/antigravity-color.png',
    'scripts/codeql-swift-scope.py', '.github/workflows/codeql.yml', 'unknown/file.ts',
  ];
  const result = execFileSync('python3', ['-c', [
    'import runpy, sys, json',
    'unrelated = runpy.run_path("scripts/codeql-swift-scope.py")["unrelated"]',
    'print(json.dumps([p for p in sys.argv[1:] if unrelated(p.encode())]))',
  ].join('\n'), ...files], { encoding: 'utf8' });
  expect(JSON.parse(result)).toEqual(files.slice(0, 5));
});
