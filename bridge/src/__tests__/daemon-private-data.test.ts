import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  chmodSync, closeSync, existsSync, fstatSync, linkSync, mkdirSync, mkdtempSync, openSync, readFileSync,
  rmSync, statSync, symlinkSync, truncateSync, writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { openDaemonLogs, prepareDaemonData, repairLegacyHistory } from '../daemon-private-data.js';

describe.skipIf(process.platform === 'win32')('daemon private profile on POSIX', () => {
  let home: string;
  let data: string;
  const mode = (path: string) => statSync(path).mode & 0o777;
  const oldFile = (name: string) => {
    const path = join(data, name);
    mkdirSync(dirname(path), { recursive: true });
    chmodSync(dirname(path), 0o755);
    writeFileSync(path, 'keep');
    chmodSync(path, 0o644);
    return path;
  };

  beforeEach(() => {
    home = mkdtempSync(join(tmpdir(), 'agentdeck-profile-'));
    vi.stubEnv('HOME', home);
    data = join(home, '.agentdeck');
  });
  afterEach(() => {
    vi.unstubAllEnvs();
    rmSync(home, { recursive: true, force: true });
  });

  it('repairs current and rotated data without reading, replacing or pruning history', async () => {
    const files = ['journal/current.jsonl', 'journal/1234.jsonl', 'apme/artifacts/run/a.diff',
      'logs/agentdeck-debug.log', 'daemon-stderr.log', 'daemon-stdout.log.1',
      'apme.sqlite', 'apme.sqlite-wal', 'apme.sqlite-shm', 'apme.sqlite-journal'].map(oldFile);
    const other = oldFile('apme/artifacts/run/unrelated.txt');
    const ids = files.map(path => statSync(path).ino);
    for (let i = 0; i < 2; i++) {
      prepareDaemonData(data);
      expect(await repairLegacyHistory(data)).toBe(0);
      for (const name of ['', 'journal', 'logs', 'apme', 'apme/artifacts', 'apme/artifacts/run']) {
        expect(mode(join(data, name))).toBe(0o700);
      }
      files.forEach((path, index) => {
        // One descriptor, so mode, identity and content describe the same file.
        const fd = openSync(path, 'r');
        try {
          const info = fstatSync(fd);
          expect(info.mode & 0o777).toBe(0o600);
          expect(info.ino).toBe(ids[index]);
          expect(readFileSync(fd, 'utf8')).toBe('keep');
        } finally { closeSync(fd); }
      });
      expect(mode(other)).toBe(0o644);
    }
  });

  it('does not change permissions on an arbitrary custom root or create missing databases', () => {
    chmodSync(home, 0o755);
    prepareDaemonData(home);
    expect(mode(home)).toBe(0o755);
    expect(existsSync(join(home, 'apme.sqlite'))).toBe(false);
    chmodSync(home, 0o777);
    expect(() => prepareDaemonData(home)).toThrow();
    expect(mode(home)).toBe(0o777);
  });

  it('refuses unsafe parents and log paths and never chmods through links', async () => {
    const target = oldFile('other/secret.diff');
    symlinkSync(dirname(target), join(data, 'apme'));
    expect(() => prepareDaemonData(data)).toThrow();
    expect(existsSync(join(dirname(target), 'artifacts'))).toBe(false);
    rmSync(join(data, 'apme'));
    prepareDaemonData(data);
    symlinkSync(dirname(target), join(data, 'apme/artifacts/linked'));
    symlinkSync(target, join(data, 'journal/a.jsonl'));
    linkSync(target, join(data, 'journal/b.jsonl'));
    expect(await repairLegacyHistory(data)).toBe(2);
    symlinkSync(target, join(data, 'daemon-stderr.log'));
    expect(() => openDaemonLogs(data)).toThrow();
    expect(mode(dirname(target))).toBe(0o755);
    expect(mode(target)).toBe(0o644);
    expect(readFileSync(target, 'utf8')).toBe('keep');
  });

  it('prepares launchd paths before load and rotates detached logs only after tightening them', () => {
    const log = oldFile('daemon-stdout.log');
    truncateSync(log, 5 * 1024 * 1024 + 1);
    for (const fd of openDaemonLogs(data, false)) closeSync(fd);
    expect(mode(log)).toBe(0o600);
    expect(mode(join(data, 'daemon-stderr.log'))).toBe(0o600);
    expect(existsSync(log + '.1')).toBe(false);
    chmodSync(log, 0o644);
    const fds = openDaemonLogs(data);
    try {
      expect(fds.map(fd => fstatSync(fd).mode & 0o777)).toEqual([0o600, 0o600]);
      expect(statSync(log).size).toBe(0);
      expect(mode(log + '.1')).toBe(0o600);
      expect(statSync(log + '.1').size).toBe(5 * 1024 * 1024 + 1);
    } finally {
      fds.forEach(fd => closeSync(fd));
    }
  });
});
