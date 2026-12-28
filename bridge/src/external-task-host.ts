#!/usr/bin/env node
import { realpathSync } from 'node:fs';
import { Command } from 'commander';
import { registerTaskCommands } from './external-tasks-cli.js';
import { nativeHost, sendHook } from './external-task-transport.js';

const [, , mode, source, detail] = process.argv;
if (mode === 'native') {
  if (/^[a-p]{32}$/.test(source) && detail === 'chrome-extension://' + source + '/') {
    nativeHost().catch(() => process.exit(0));
  }
} else if (mode === 'hook') {
  // Unix has already handed off stdin to the background reporter. Keep the
  // foreground Windows reporter inside the CLI's own timeout.
  const stop = () => process.exit(0);
  setTimeout(stop, process.platform === 'win32' ? 3000 : 15_000).unref();
  if (source === 'copilot') sendHook(detail).then(stop, stop);
} else {
  const cli = new Command().name('agentdeck-tasks');
  registerTaskCommands(cli, realpathSync(process.argv[1]));
  cli.parse(process.argv);
}
