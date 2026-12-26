import { closeSync, constants, fstatSync, lstatSync, mkdirSync, renameSync } from 'node:fs';
import { opendir } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';
import { ensurePrivateDirectory, openPrivateFile } from './private-files.js';

const logNames = ['daemon-stdout.log', 'daemon-stderr.log'] as const;
const append = constants.O_CREAT | constants.O_APPEND | constants.O_WRONLY;

/** launchd opens its paths before executing the CLI. Prepare them before load,
 * and use the same descriptor checks on detached start and restart. */
export function openDaemonLogs(directory: string, rotate = true): [number, number] {
  ensurePrivateDirectory(directory);
  const openLog = (name: string) => {
    const path = join(directory, name);
    const fd = openPrivateFile(path, append);
    try {
      if (!rotate || fstatSync(fd).size <= 5 * 1024 * 1024) return fd;
      renameSync(path, path + '.1');
    } catch (error) {
      closeSync(fd);
      throw error;
    }
    closeSync(fd);
    return openPrivateFile(path, append);
  };
  const out = openLog(logNames[0]);
  try {
    return [out, openLog(logNames[1])];
  } catch (error) {
    closeSync(out);
    throw error;
  }
}

function privateIfPresent(path: string): void {
  try {
    // No content read, truncation or creation. Refuse links and non-regular files.
    closeSync(openPrivateFile(path, constants.O_RDONLY));
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
  }
}

/** Only the conventional profile belongs wholly to us. Never chmod an
 * arbitrary AGENTDECK_DATA_DIR (it could even be the user's home directory). */
export function prepareDaemonData(directory: string): void {
  if (resolve(directory) === join(homedir(), '.agentdeck')) {
    ensurePrivateDirectory(directory);
  } else {
    mkdirSync(directory, { recursive: true, mode: 0o700 });
    const root = lstatSync(directory);
    const uid = process.getuid?.();
    if (!root.isDirectory() || (uid !== undefined && (root.uid !== uid || (root.mode & 0o022) !== 0))) {
      throw new Error('Use an owned, non-shared directory for AGENTDECK_DATA_DIR');
    }
  }
  if (process.platform === 'win32') return; // POSIX mode bits do not represent Windows ACLs.
  // Protect the parent BEFORE walking children. Never descend through a link.
  for (const subdir of ['journal', 'logs', 'apme', join('apme', 'artifacts')]) {
    ensurePrivateDirectory(join(directory, subdir));
  }
  for (const name of logNames) {
    privateIfPresent(join(directory, name));
    privateIfPresent(join(directory, name + '.1'));
  }
  privateIfPresent(join(directory, 'logs', 'agentdeck-debug.log'));
  // Before SQLite opens any handles, including installations with APME disabled.
  for (const suffix of ['', '-wal', '-shm', '-journal']) {
    privateIfPresent(join(directory, 'apme.sqlite' + suffix));
  }
}

/** Run after prepareDaemonData has closed access to the containing directories.
 * Stream the two known layouts in the background so old histories do not hold
 * up daemon handover. Never recurse into unrelated files or user directories. */
export async function repairLegacyHistory(directory: string): Promise<number> {
  if (process.platform === 'win32') return 0;
  let failures = 0;
  const repair = async (folder: string, extension: string) => {
    for await (const entry of await opendir(folder)) {
      if (!entry.name.endsWith(extension)) continue;
      try { privateIfPresent(join(folder, entry.name)); } catch { failures++; }
    }
  };
  await repair(join(directory, 'journal'), '.jsonl');
  const artifacts = join(directory, 'apme', 'artifacts');
  for await (const run of await opendir(artifacts)) {
    if (!run.isDirectory()) continue;
    const folder = join(artifacts, run.name);
    try {
      ensurePrivateDirectory(folder);
      await repair(folder, '.diff');
    } catch { failures++; }
  }
  return failures;
}
