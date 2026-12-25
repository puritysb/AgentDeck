import { invokePanel, loadPanel, panelCheck, savePanel } from '@agentdeck/shared/dot-panel-mac';
import { DOT_LOCAL_MCP } from '@agentdeck/shared';
import type { Command } from 'commander';
import { readFileSync, mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { getDataDir } from './session-registry.js';
import { importDotAppearance, saveDotAppearance } from './dot-appearance.js';
import { readDotConfiguration } from './dot-host.js';

export function registerDotCommands(program: Command) {
  const dot = program.command('dot').description('Configure the Mac launcher or manage the separate private host');
  dot.command('panel [mode]').description('Show settings or set off or launcher for local Mac decks')
    .option('--shortcut <key>', 'cmd-period or F13', 'cmd-period')
    .option('--appshots', 'Enable window sharing after configuring F14 in ChatGPT')
    .option('--usb', 'Accept panel taps from a USB IPS10 (requires F13)')
    .action((mode, options) => {
      if (!mode && (options.appshots || options.usb || options.shortcut !== 'cmd-period')) {
        dot.error('Specify a panel mode when changing shortcuts.');
      }
      try {
        const value = mode ? savePanel({
          mode, shortcut: options.shortcut, appshots: !!options.appshots, usb: !!options.usb,
        }) : loadPanel();
        console.log(JSON.stringify(value));
      } catch (error) {
        dot.error(error instanceof Error ? error.message : 'Could not save panel settings.');
      }
    });
  dot.command('panel-check').description('Check Mac input permission and ChatGPT process without posting a key')
    .action(async () => { const result = await panelCheck(); console.log(result); if (result !== 'ready') process.exitCode = 1; });
  dot.command('open').description('Open the primary dot using the configured shortcut')
    .action(async () => { if (!await invokePanel('open')) dot.error('Check panel mode, ChatGPT and Accessibility'); });
  dot.command('init-local').description('Create loopback MCP configuration without replacing existing settings').action(() => {
    const directory = getDataDir(); mkdirSync(directory, { recursive: true, mode: 0o700 });
    writeFileSync(join(directory, 'dot-host.json'), JSON.stringify({ enabled: true, mode: 'local',
      port: DOT_LOCAL_MCP.port, controlPort: DOT_LOCAL_MCP.controlPort }, null, 2) + '\n', { flag: 'wx', mode: 0o600 });
    console.log('Local MCP configured. Restart the daemon with agentdeck daemon restart to activate it.');
  });
  const character = dot.command('character').description('Choose the local Dot character; no ChatGPT avatar synchronization');
  character.command('import <file>').description('Import a static character image').action(async (file: string) => {
    const asset = await importDotAppearance(file, getDataDir()); console.log('Dot character imported: ' + asset.id.slice(0, 12));
  });
  character.command('reset').description('Restore the default Dot orb').action(() => { saveDotAppearance(null, getDataDir()); console.log('Dot character restored'); });
  async function request(path: string, value?: unknown) {
    const directory = getDataDir(), config = readDotConfiguration(directory);
    if (!config?.enabled) throw new Error('Configure the private dot-host.json first; see the direct hosting guide.');
    const token = readFileSync(join(directory, 'dot-operator-token'), 'utf8');
    const response = await fetch(`http://127.0.0.1:${config.controlPort}/operator/${path}`, {
      method: value === undefined ? 'GET' : 'POST', redirect: 'error', signal: AbortSignal.timeout(10_000),
      headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
      ...(value === undefined ? {} : { body: JSON.stringify(value) }),
    });
    if (!response.ok) throw new Error(`Dot operation refused (${response.status})`);
    console.log(JSON.stringify(await response.json(), null, 2));
  }
  dot.command('status').description('Show pending local approvals, grants and briefing results').action(() => request('status'));
  dot.command('approve <id>').requiredOption('--code <code>', 'Code displayed in the connecting browser')
    .action((id: string, options: { code: string }) => {
      if (!/^[A-Za-z0-9_-]{43}$/.test(id) || options.code !== id.slice(0, 8)) throw new Error('Connection code does not match');
      return request('consent', { id, approve: true });
    });
  dot.command('deny <id>').action((id: string) => request('consent', { id, approve: false }));
  dot.command('disconnect <grantId>').action((grantId: string) => request('revoke', { grantId }));
  dot.command('request <grantId>').requiredOption('--context-file <path>', 'UTF-8 context to explicitly share')
    .option('--profile <id>', 'Subscribed integration profile', 'desk')
    .action((grantId: string, options: { contextFile: string; profile: string }) => request('request', {
      grantId, integrationId: options.profile, context: readFileSync(options.contextFile, 'utf8'), idempotencyKey: randomUUID(), capturedAt: Date.now(),
    }));
}
