import { userInfo } from 'node:os';
import { mdnsUserTag } from '@agentdeck/shared';

/** Discovery hint only. A UID without its directory entry cannot identify
 * the same account across machines. Do not substitute environment variables. */
export function currentMdnsUserTag(): string {
  let username: string;
  try {
    username = userInfo().username;
  } catch {
    return '';
  }
  return username ? mdnsUserTag(process.getuid?.() ?? 0, username) : '';
}
