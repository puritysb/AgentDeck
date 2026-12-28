import { afterEach, expect, it, vi } from 'vitest';
import { SessionSlotButtonAction, setAgentKeys, setPanelMode, setDaemonConnected, setDaemonStale, setExternalTasks, updateSessionSlotSessions } from '../actions/session-slot-button.js';
import { LauncherDialAction, setLauncherPanel } from '../actions/launcher-dial.js';

const { invokePanel, offline } = vi.hoisted(() => ({
  invokePanel: vi.fn().mockResolvedValue(true), offline: vi.fn().mockResolvedValue(undefined),
}));
vi.mock('@agentdeck/shared/dot-panel-mac', () => ({ invokePanel }));
vi.mock('../system/index.js', () => ({ openAgentDeckAppOrGitHub: offline }));
vi.mock('../log.js', () => ({ dlog: vi.fn(), dinfo: vi.fn(), dwarn: vi.fn() }));
vi.mock('@elgato/streamdeck', () => ({
  action: () => () => {}, SingletonAction: class {},
  default: { actions: { getActionById: vi.fn() } },
}));

afterEach(() => {
  setDaemonConnected(false);
  setAgentKeys([]);
  setPanelMode('off');
  setLauncherPanel(false);
  vi.useRealTimers();
  vi.clearAllMocks();
});

it('short press, hold, disappearance and off mode route once on the first offline key', async () => {
  vi.useFakeTimers();
  const slot = new SessionSlotButtonAction();
  const event = { action: { id: 'key', isKey: () => true, setImage: vi.fn() }, payload: { settings: {} } } as any;
  setPanelMode('launcher');
  await slot.onWillAppear(event);
  await slot.onKeyDown(event);
  expect(invokePanel).not.toHaveBeenCalled();
  await slot.onKeyUp(event);
  expect(invokePanel).toHaveBeenCalledWith('open', []);
  await slot.onKeyDown(event);
  vi.advanceTimersByTime(650);
  await slot.onKeyUp(event);
  expect(invokePanel).toHaveBeenLastCalledWith('menu', []);
  await slot.onKeyDown(event);
  slot.onWillDisappear(event);
  await slot.onKeyUp(event);
  expect(invokePanel).toHaveBeenCalledTimes(2);
  expect(offline).not.toHaveBeenCalled();
  setPanelMode('off');
  await slot.onWillAppear(event);
  await slot.onKeyDown(event);
  expect(offline).toHaveBeenCalledOnce();
  slot.onWillDisappear(event);
});

it('adds Dot after the existing E4 entries and restores offline behavior on disable', async () => {
  const dial = new LauncherDialAction();
  const event = { action: { id: 'dial' }, payload: { ticks: -1 } } as any;
  setLauncherPanel(true);
  await dial.onDialRotate(event);
  await dial.onDialDown(event);
  expect(invokePanel).toHaveBeenCalledWith('open');
  setLauncherPanel(false);
  await dial.onDialDown(event);
  expect(offline).toHaveBeenCalledOnce();
});

it('opens the chat on DONE even across expiry, holds RUN to chat, and ignores waiting presses', async () => {
  vi.useFakeTimers();
  const slot = new SessionSlotButtonAction();
  const event = { action: { id: 'dot', isKey: () => true, setImage: vi.fn() }, payload: { settings: {} } } as any;
  setPanelMode('launcher','DONE');
  await slot.onWillAppear(event);
  await slot.onKeyDown(event);
  setPanelMode('launcher','RUN');
  await slot.onKeyUp(event);
  await slot.onKeyDown(event);
  vi.advanceTimersByTime(650);
  await slot.onKeyUp(event);
  await slot.onKeyDown(event);
  await slot.onKeyUp(event);
  setPanelMode('launcher','WAIT');
  await slot.onKeyDown(event);
  setPanelMode('launcher','DONE');
  await slot.onKeyUp(event);
  expect(invokePanel.mock.calls.map(args => args[0])).toEqual(['open','open','tap']);
  slot.onWillDisappear(event);
});

it('keeps Dot first and drops a release if the second offline key changed agents', async () => {
  const slot = new SessionSlotButtonAction();
  const event = { action: { id: 'agent', coordinates:{ column:1, row:0 }, isKey: () => true, setImage: vi.fn(), showAlert: vi.fn() }, payload: { settings: {} } } as any;
  setPanelMode('launcher','RUN');
  setAgentKeys([{id:'muse',badge:'RUN',revision:'1'}]);
  await slot.onWillAppear(event);
  await slot.onKeyDown(event);
  setAgentKeys([{id:'pickle',badge:'RUN',revision:'2'}]);
  await slot.onKeyUp(event);
  expect(invokePanel).not.toHaveBeenCalled();
  expect(event.action.showAlert).not.toHaveBeenCalled();
  expect(offline).not.toHaveBeenCalled();
  slot.onWillDisappear(event);
});

it('drops a TEST release after a binding change and keeps UNKNOWN read-only across expiry', async () => {
  vi.useFakeTimers();
  const slot = new SessionSlotButtonAction();
  const event = { action: { id: 'change', isKey: () => true, setImage: vi.fn() }, payload: { settings: {} } } as any;
  setPanelMode('launcher', 'TEST', 'dot/old');
  await slot.onWillAppear(event);
  await slot.onKeyDown(event);
  setPanelMode('launcher', 'RUN', 'dot/new');
  await slot.onKeyUp(event);
  expect(invokePanel).not.toHaveBeenCalled();
  setPanelMode('launcher', 'TIMEOUT', 'dot/new/id');
  await slot.onKeyDown(event);
  setPanelMode('launcher', 'RUN', 'dot/new/id');
  await slot.onKeyUp(event);
  expect(invokePanel).toHaveBeenCalledExactlyOnceWith('check', [], 'dot/new/id');
  slot.onWillDisappear(event);
});

it('routes a current tab press only, drops stale, replaced and disconnected task keys', async () => {
  const slot = new SessionSlotButtonAction();
  const event = { action: { id:'task', isKey:() => true, setImage:vi.fn(), showAlert:vi.fn() }, payload:{settings:{}} } as any;
  const focus = vi.fn();
  const task = { id:'0011223344556677', provider:'claude-duet', state:'watching', revision:1, canFocus:true };
  function publish(row: typeof task) {
    setExternalTasks({version:1,items:[row]},focus);
    updateSessionSlotSessions([]);
  }
  setDaemonConnected(true);
  publish(task);
  await slot.onWillAppear(event);
  await slot.onKeyDown(event);
  await slot.onKeyUp(event);
  expect(focus).toHaveBeenCalledWith({type:'external_task_focus',version:1,id:task.id,revision:1});
  for (const changed of [{...task,revision:2}, {...task,id:'2222222222222222'}, {...task,provider:'copilot-cli',state:'working',canFocus:false}]) {
    await slot.onKeyDown(event);
    publish(changed);
    await slot.onKeyUp(event);
  }
  await slot.onKeyDown(event);
  await slot.onKeyUp(event);
  publish(task);
  await slot.onKeyDown(event);
  setDaemonStale(true);
  await slot.onKeyUp(event);
  setDaemonStale(false);
  await slot.onKeyDown(event);
  setDaemonConnected(false);
  await slot.onKeyUp(event);
  expect(focus).toHaveBeenCalledOnce();
  expect(invokePanel).not.toHaveBeenCalled();
  expect(offline).not.toHaveBeenCalled();
  slot.onWillDisappear(event);
});
