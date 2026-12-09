import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const loginScript = fileURLToPath(new URL('../codex-shared-login.sh', import.meta.url));
const socketUrl = 'ws+unix://localhost/fixture/.codex/app-server-control/app-server-control.sock:/rpc';

function login(scenario: string) {
  const fixture = [
    'HOME=/fixture',
    'source "$1"',
    'scenario=$2',
    'ready=false',
    'login_env() {',
    '  if [[ "$1" == getenv ]]; then return 0; fi',
    '  printf "%s\\n" "$*"',
    '}',
    'start_app_server() {',
    '  echo start',
    '  [[ "$scenario" != start-failed ]] || return 1',
    '  if [[ "$scenario" != socket-unready ]]; then ready=true; fi',
    '}',
    'shared_server_ready() { echo probe; $ready; }',
    'find_desktop_pid() {',
    '  if [[ "$scenario" != no-desktop ]]; then echo 123; fi',
    '}',
    'desktop_environment() {',
    '  if [[ "$scenario" == connected ]]; then echo "$mode_key=1 $url_key=$shared_url"; fi',
    '}',
    'restart_desktop() { echo "restart $1"; }',
    'if [[ "$scenario" == connected ]]; then ready=true; fi',
    'run_shared_login',
  ].join('\n');
  const result = spawnSync('/bin/bash', ['-c', fixture, 'login-fixture', loginScript, scenario], { encoding: 'utf8', timeout: 5000 });
  if (result.error) throw result.error;
  return { code: result.status, actions: result.stdout.trim().split('\n'), error: result.stderr };
}

const publish = [
  'setenv CODEX_APP_SERVER_WS_URL ' + socketUrl,
  'setenv CODEX_APP_SERVER_USE_LOCAL_DAEMON 1',
];

describe.skipIf(process.platform === 'win32')('macOS shared App Server login runner', () => {
  it('reopens an early Desktop only after starting the server and publishing its settings', () => {
    expect(login('early-desktop')).toEqual({
      code: 0, actions: ['probe', 'start', 'probe', ...publish, 'restart 123'], error: '',
    });
  });

  it('leaves an already-connected Desktop and ready server running', () => {
    expect(login('connected')).toEqual({
      code: 0, actions: ['probe', ...publish], error: '',
    });
  });

  it.each([
    ['start-failed', ['probe', 'start']],
    ['socket-unready', ['probe', 'start', 'probe']],
  ])('leaves Desktop and the login environment alone on %s', (scenario, actions) => {
    const result = login(scenario);
    expect(result.code).toBe(1);
    expect(result.actions).toEqual(actions);
    expect(result.error).toContain('Shared Codex App Server did not become ready.');
  });

  it('prepares the next Desktop launch when login restores no Desktop process', () => {
    expect(login('no-desktop')).toEqual({
      code: 0, actions: ['probe', 'start', 'probe', ...publish], error: '',
    });
  });
});

describe.skipIf(process.platform !== 'darwin')('macOS shared App Server login setup', () => {
  it('installs, upgrades and removes the Aqua job in a temporary home', () => {
    const home = mkdtempSync(join(tmpdir(), 'ad-login-'));
    const setupScript = fileURLToPath(new URL('../codex-shared-login-setup.sh', import.meta.url));
    const label = 'dev.agentdeck.codex-shared-login';
    const plist = join(home, 'Library/LaunchAgents', label + '.plist');
    const runner = join(home, 'Library/Application Support/AgentDeck/CodexShared/app-server-login.zsh');
    const fixture = [
      'HOME="$2"',
      'source "$1"',
      'desktop_cli_available() { return 0; }',
      'login_env() {',
      '  case "$1" in',
      '    print) [[ -f "$HOME/loaded" ]] ;;',
      '    bootstrap) touch "$HOME/loaded" ;;',
      '    bootout) rm "$HOME/loaded" ;;',
      '    getenv) case "$2" in',
      '      "$mode_key") echo 1 ;;',
      '      "$url_key") echo "$shared_url" ;;',
      '    esac ;;',
      '    unsetenv) echo "unset $2" ;;',
      '  esac',
      '}',
      'configure_login "$3"',
    ].join('\n');
    function setup(action: 'install' | 'uninstall') {
      const result = spawnSync('/bin/bash', ['-c', fixture, 'setup-fixture', setupScript, home, action],
        { encoding: 'utf8', timeout: 5000 });
      expect(result.status, result.stderr).toBe(0);
      return result.stdout;
    }

    try {
      setup('install');
      expect(existsSync(join(home, 'loaded'))).toBe(true);
      const contents = execFileSync('/usr/bin/plutil', ['-convert', 'json', '-o', '-', plist], { encoding: 'utf8' });
      expect(JSON.parse(contents)).toMatchObject({
        Label: label,
        ProgramArguments: ['/bin/bash', runner],
        LimitLoadToSessionType: 'Aqua',
        RunAtLoad: true,
      });

      // Reuse the file paths from the original standalone zsh login job.
      execFileSync('/usr/bin/plutil', [
        '-replace', 'ProgramArguments', '-json', JSON.stringify(['/bin/zsh', runner]), plist,
      ]);
      writeFileSync(runner, '# legacy runner\n');
      setup('install');
      expect(readFileSync(runner, 'utf8')).toBe(readFileSync(loginScript, 'utf8'));

      expect(setup('uninstall')).toContain('unset CODEX_APP_SERVER_USE_LOCAL_DAEMON\nunset CODEX_APP_SERVER_WS_URL');
      expect([plist, runner, join(home, 'loaded')].some(path => existsSync(path))).toBe(false);
      expect(setup('uninstall')).toBe('');
    } finally {
      rmSync(home, { force: true, recursive: true });
    }
  });
});
