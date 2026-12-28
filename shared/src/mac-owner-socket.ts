import { lstatSync, readdirSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';

export const DARWIN_UNIX_SOCKET_PATH_MAX_BYTES = 103;
export const MAC_APP_BUNDLE_ID = 'bound.serendipity.agent.deck';

// One bounded macOS socket-owner lookup, including its retry. The
// daemon and clients share this limit so a reconnect cannot cut it short.
export const MAC_OWNER_LOOKUP_MS = 5_750;

/** Only local TCP on macOS runs the OS owner checks. A private socket
 * or an explicit test deadline keeps the ordinary transport limit. */
export function localHandshakeTimeout(normalMs: number, socketPath: string | undefined, checks: 1 | 2 = 1): number {
  return process.platform === 'darwin' && !socketPath
    ? Math.max(normalMs, checks * MAC_OWNER_LOOKUP_MS + 1_000)
    : normalMs;
}

export function macOwnerSocketDirectories(): string[] {
  const profile = process.env.AGENTDECK_DATA_DIR || join(homedir(), '.agentdeck');
  if (process.env.AGENTDECK_DATA_DIR) return [join(profile, 'adk')];
  return [
    join(profile, 'adk'),
    join(homedir(), 'Library', 'Containers', MAC_APP_BUNDLE_ID, 'Data', 'adk'),
  ];
}

export function swiftOwnerSocketPath(port: number): string | undefined {
  if (process.platform !== 'darwin' || !Number.isInteger(port) || port < 1 || port > 65535) return;
  for (const directory of macOwnerSocketDirectories()) {
    try {
      const folder = lstatSync(directory);
      if (!folder.isDirectory() || folder.uid !== process.getuid?.() || (folder.mode & 0o077) !== 0) continue;
      const prefix = 's-' + port + '-';
      const sockets = readdirSync(directory).flatMap(name => {
        if (!name.startsWith(prefix) || !name.endsWith('.sock')) return [];
        const pid = Number(name.slice(prefix.length, -5));
        if (!Number.isInteger(pid) || pid <= 0) return [];
        const path = join(directory, prefix + pid + '.sock');
        if (Buffer.byteLength(path) > DARWIN_UNIX_SOCKET_PATH_MAX_BYTES) return [];
        try {
          process.kill(pid, 0);
          const socket = lstatSync(path);
          return socket.isSocket() && socket.uid === process.getuid?.() ? [{ path, modified: socket.mtimeMs }] : [];
        } catch { return []; }
      });
      const newest = sockets.sort((a, b) => b.modified - a.modified)[0];
      if (newest) return newest.path;
    } catch { /* This account may have no installation or no access to the app container. */ }
  }
}
