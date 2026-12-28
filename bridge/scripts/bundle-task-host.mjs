// A hook runs on the user's critical path. Load one file, including the local
// socket client, instead of evaluating the bridge and all dashboard exports.
import { build } from 'esbuild';
import { chmodSync, readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../', import.meta.url));
const require = createRequire(import.meta.url);
const licenses = ['commander', 'ws'].map(name => {
  const file = join(dirname(require.resolve(name)), 'LICENSE');
  return name + '\n' + readFileSync(file, 'utf8');
});
const outfile = join(root, 'dist/agentdeck-tasks.mjs');
await build({
  absWorkingDir: root,
  entryPoints: ['src/external-task-host.ts'],
  outfile,
  bundle: true,
  minify: true,
  platform: 'node',
  target: 'node22',
  format: 'esm',
  // Node 22+ can use ws's portable implementation without optional add-ons.
  define: {
    'process.env.WS_NO_BUFFER_UTIL': 'true',
    'process.env.WS_NO_UTF_8_VALIDATE': 'true',
  },
  banner: { js: 'import {createRequire as __agentRequire} from "node:module";const require=__agentRequire(import.meta.url);' },
  footer: { js: '/*\n' + licenses.join('\n') + '\n*/' },
});
chmodSync(outfile, 0o755);
