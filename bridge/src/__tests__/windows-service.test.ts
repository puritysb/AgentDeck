/**
 * Unit tests for the Windows Scheduled Task XML builder (pure, cross-platform).
 *
 * The schtasks /Create|/Run|/Query|/Delete calls in windows-service.ts are
 * integration-only — they require a real Windows host and mutate the Task
 * Scheduler — and are exercised manually per docs/daemon.md, not here.
 */
import { describe, it, expect, vi, afterEach, beforeEach } from 'vitest';
import {
  TASK_NAME,
  xmlEscape,
  buildScheduledTaskXml,
  getDaemonNodeTarget,
  installWindowsTask,
} from '../windows-service.js';
import { userInfo } from 'os';
vi.mock('os', async original => {
  const actual = await original<typeof import('os')>();
  return { ...actual, userInfo: vi.fn(actual.userInfo) };
});
import { isAbsolute } from 'path';
import { existsSync, readFileSync } from 'node:fs';
const command = vi.hoisted(() => vi.fn());
vi.mock('child_process', async (original) => ({ ...await original<typeof import('child_process')>(), execFileSync: command }));

// Cross-platform XML fixtures must not query the runner's account directory.
beforeEach(() => {
  vi.stubEnv('USERNAME', 'fixture-account');
  vi.stubEnv('USERDOMAIN', 'FIXTURE');
});
afterEach(() => vi.unstubAllEnvs());

describe('scheduled task registration', () => {
  afterEach(() => command.mockReset());
  it('does not invoke schtasks when the account cannot be resolved', () => {
    vi.stubEnv('USERNAME', undefined);
    vi.mocked(userInfo).mockImplementationOnce(() => { throw new Error('account lookup failed'); });
    expect(() => installWindowsTask()).toThrow('account lookup failed');
    expect(command).not.toHaveBeenCalled();
  });

  it('passes a private UTF-16 XML file as one argument and cleans it afterwards', () => {
    let path = '';
    command.mockImplementation((file, args, options) => {
      expect(file).toBe('schtasks.exe');
      expect(args.slice(0, 4)).toEqual(['/Create', '/TN', TASK_NAME, '/XML']);
      path = args[4];
      const xml = readFileSync(path);
      expect([...xml.subarray(0, 2)]).toEqual([0xff, 0xfe]);
      expect(xml.toString('utf16le')).toContain('<Task');
      expect(xml.toString('utf16le').match(/<UserId>.*?<\/UserId>/g)).toEqual([
        '<UserId>FIXTURE\\fixture-account</UserId>',
        '<UserId>FIXTURE\\fixture-account</UserId>',
      ]);
      expect(options).toMatchObject({ windowsHide: true, timeout: 15_000 });
      return Buffer.alloc(0);
    });
    installWindowsTask();
    expect(command).toHaveBeenCalledOnce();
    expect(existsSync(path)).toBe(false);
  });
});

describe('getDaemonNodeTarget', () => {
  // The task must not depend on PATH: @agentdeck/setup may have installed the
  // CLI into a per-user prefix only that setup run had on PATH.
  it('resolves the running node and the cli.js beside this module as absolute paths', () => {
    const { node, cliJs } = getDaemonNodeTarget();
    expect(node).toBe(process.execPath);
    expect(isAbsolute(node)).toBe(true);
    expect(isAbsolute(cliJs)).toBe(true);
    expect(cliJs).toMatch(/cli\.js$/);
  });
});

describe('xmlEscape', () => {
  it('escapes XML metacharacters', () => {
    expect(xmlEscape('a & b < c > d "e"')).toBe('a &amp; b &lt; c &gt; d &quot;e&quot;');
  });
});

describe('buildScheduledTaskXml', () => {
  const node = 'C:\\Program Files\\nodejs\\node.exe';
  const cliJs = 'C:\\Users\\Test User\\AppData\\agentdeck\\cli.js';

  it('produces a well-formed v1.2 task with a logon trigger', () => {
    const xml = buildScheduledTaskXml({ node, cliJs, user: 'CORP\\alice' });
    expect(xml).toContain('<?xml version="1.0" encoding="UTF-16"?>');
    expect(xml).toContain('<Task version="1.2"');
    expect(xml).toContain('<LogonTrigger>');
    expect(xml).toContain(`<URI>\\${TASK_NAME}</URI>`);
    expect(xml).toContain('<LogonType>InteractiveToken</LogonType>');
    expect(xml).toContain('<RunLevel>LeastPrivilege</RunLevel>');
  });

  it('mirrors LaunchAgent KeepAlive / no-stop semantics', () => {
    const xml = buildScheduledTaskXml({ node, cliJs });
    expect(xml).toContain('<MultipleInstancesPolicy>IgnoreNew</MultipleInstancesPolicy>');
    expect(xml).toContain('<StopIfGoingOnBatteries>false</StopIfGoingOnBatteries>');
    expect(xml).toContain('<StopOnIdleEnd>false</StopOnIdleEnd>');
    expect(xml).toContain('<ExecutionTimeLimit>PT0S</ExecutionTimeLimit>');
    expect(xml).toMatch(/<RestartOnFailure>\s*<Interval>PT1M<\/Interval>\s*<Count>3<\/Count>/);
  });

  it('uses node as unquoted Command and quotes the cli.js path in Arguments', () => {
    const xml = buildScheduledTaskXml({ node, cliJs });
    expect(xml).toContain(`<Command>${node}</Command>`);
    // cli.js path has a space — must be wrapped in quotes inside Arguments.
    expect(xml).toContain(`<Arguments>&quot;${cliJs}&quot; daemon autostart</Arguments>`);
  });

  it('runs the detached launcher, never the daemon itself', () => {
    // An action that IS the daemon gets a console attached by Task Scheduler
    // and leaves a terminal window on the desktop for the daemon's whole life,
    // which no task setting suppresses (measured 2026-09-14).
    const xml = buildScheduledTaskXml({ node, cliJs });
    expect(xml).toContain('daemon autostart');
    expect(xml).not.toContain('--foreground');
  });

  it('carries the network posture in Arguments — Task Scheduler has no env element', () => {
    // An enterprise install IS an autostart install: a posture that only
    // applies when the flag is typed by hand never reaches the logon-started
    // daemon, which is the only one that ever runs.
    const xml = buildScheduledTaskXml({ node, cliJs, extraArgs: ['--loopback'] });
    expect(xml).toContain(`<Arguments>&quot;${cliJs}&quot; daemon autostart --loopback</Arguments>`);
  });

  it('emits no trailing space when there is no posture to carry', () => {
    const xml = buildScheduledTaskXml({ node, cliJs, extraArgs: [] });
    expect(xml).toContain(`<Arguments>&quot;${cliJs}&quot; daemon autostart</Arguments>`);
  });

  it('XML-escapes special characters in the user id and paths', () => {
    const xml = buildScheduledTaskXml({
      node: 'C:\\n&ode.exe',
      cliJs: 'C:\\c<li>.js',
      user: 'DOM&AIN\\b<ob>',
    });
    expect(xml).toContain('<Command>C:\\n&amp;ode.exe</Command>');
    expect(xml).toContain('c&lt;li&gt;.js');
    expect(xml).not.toMatch(/<UserId>[^<]*&(?!amp;|lt;|gt;|quot;)/);
    expect(xml).toContain('DOM&amp;AIN\\b&lt;ob&gt;');
  });

  it('places both UserId fields (trigger + principal) with the same user', () => {
    const xml = buildScheduledTaskXml({ node, cliJs, user: 'CORP\\alice' });
    const matches = xml.match(/<UserId>CORP\\alice<\/UserId>/g);
    expect(matches).toHaveLength(2);
  });
});
