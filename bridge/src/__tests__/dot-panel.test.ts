import { expect, it, vi } from 'vitest';
import { handleSerialLine, prepareForSerial, type SerialConnection } from '../esp32-serial.js';

const { invokePanel, settings } = vi.hoisted(() => ({
  invokePanel: vi.fn().mockResolvedValue(true), settings: { mode: 'launcher', shortcut: 'F13', usb: true },
}));
vi.mock('@agentdeck/shared/dot-panel-mac', () => ({ panelSupported: true, invokePanel, loadPanel: () => settings }));

it('limits the shortcut to a live USB IPS10 with explicit host opt-in and ignores input parameters', () => {
  const conn = { port: '/dev/cu.usbmodem-test', deviceInfo: { board: 'ips_10' }, deviceInfoFresh: false } as SerialConnection;
  const tap = () => handleSerialLine(conn, '{"type":"open_dot_panel","key":"F14","context":"untrusted"}');
  const frame = () => prepareForSerial({ type: 'sessions_list', sessions: [] }, conn);
  tap();
  expect(invokePanel).not.toHaveBeenCalled();
  conn.deviceInfoFresh = true;
  expect(frame()).toMatchObject({ dotPanel: true });
  tap();
  expect(invokePanel).toHaveBeenCalledWith('usb');
  settings.usb = false;
  expect(frame()).toMatchObject({ dotPanel: false });
  tap();
  settings.usb = true;
  conn.deviceInfo!.board = 'other';
  expect(frame()).not.toHaveProperty('dotPanel');
  tap();
  expect(invokePanel).toHaveBeenCalledOnce();
});
