import type { Command } from 'commander';
import { existsSync, lstatSync, mkdirSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { copilotConfig } from './external-task-transport.js';

const name = 'dev.agentdeck.task_tabs';

function shellQuote(text: string) {
  return "'" + text.replaceAll("'", "'\\''") + "'";
}

export function taskHookConfig(entry: string) {
  const words = [process.execPath, resolve(entry)];
  return copilotConfig({
    bash: words.map(shellQuote).join(' '),
    powershell: '& ' + words.map(word => "'" + word.replaceAll("'", "''") + "'").join(' '),
  });
}

export function installCopilotHook(entry: string, directory: string) {
  if (!existsSync(entry)) throw new Error('Build AgentDeck before installing the hooks.');
  const config = taskHookConfig(entry);
  const file = join(directory, 'agentdeck.json');
  mkdirSync(directory, {recursive:true, mode:0o700});
  // A separate personal file keeps repositories and cloud jobs untouched.
  writeFileSync(file, JSON.stringify(config, null, 2) + '\n', {flag:'wx', mode:0o600});
  return file;
}

export function installTaskHost(id: string, entry: string, directory: string) {
  if (!/^[a-p]{32}$/.test(id)) throw new Error('Use the 32-letter ID shown in chrome://extensions.');
  const host = join(directory, name + '.sh');
  const manifest = join(directory,name + '.json');
  // A broken link still reserves a path. Check both destinations before
  // creating either file, then use exclusive writes to prevent overwrites.
  if ([host, manifest].some(path => lstatSync(path, { throwIfNoEntry: false }))) {
    throw new Error('Remove the old ' + name + ' host and manifest first.');
  }
  if (!existsSync(entry)) throw new Error('Build AgentDeck before registering the host.');
  mkdirSync(directory,{recursive:true,mode:0o700});
  writeFileSync(host, '#!/bin/sh\nexec ' + shellQuote(process.execPath) + ' ' + shellQuote(resolve(entry)) +
    ' native ' + id + ' "$@"\n', {flag:'wx',mode:0o700});
  writeFileSync(manifest,JSON.stringify({
    name, description:'AgentDeck selected task tabs', path:host, type:'stdio',
    allowed_origins:['chrome-extension://' + id + '/'],
  },null,2)+'\n',{flag:'wx',mode:0o600});
  return { host, manifest };
}

export function registerTaskCommands(program: Command, entry: string) {
  program.command('copilot-hooks').description('Print GitHub Copilot CLI hook configuration without changing settings')
    .action(() => { console.log(JSON.stringify(taskHookConfig(entry), null, 2)); });
  program.command('install-copilot').description('Install personal Copilot CLI hooks in a new agentdeck.json')
    .action(() => {
      const path = join(process.env.COPILOT_HOME || join(homedir(), '.copilot'), 'hooks');
      try { console.log(installCopilotHook(entry, path)); }
      catch (error) { program.error(error instanceof Error ? error.message : 'Cannot install the hooks'); }
    });
  program.command('browser-path').description('Print the unpacked Chrome extension directory')
    .action(() => { console.log(resolve(dirname(entry),'../assets/task-tabs')); });
  program.command('install-browser <extension-id>').description('Register the selected Chrome extension for this user')
    .action((id: string) => {
      try {
        if (process.platform !== 'darwin' && process.platform !== 'linux') throw new Error('Use Chrome on macOS or Linux.');
        const root = process.platform === 'darwin' ? 'Library/Application Support/Google/Chrome' : '.config/google-chrome';
        console.log(installTaskHost(id,entry,join(homedir(),root,'NativeMessagingHosts')));
      } catch (error) { program.error(error instanceof Error ? error.message : 'Registration failed'); }
    });
}
