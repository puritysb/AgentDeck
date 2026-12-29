import { describe, it, expect } from 'vitest';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DeviceSecurityStore } from '../device-security-store.js';
import { DeviceCredentialStore } from '../device-credential-store.js';
import { DEVICE_CONTROL, deviceControlCommand, DEVICE_SECURITY, DEVICE_SNAPSHOT, buildDeviceSnapshot, DEVICE_CREDENTIALS, parseDeviceCredentialState, mergeDeviceCredentialState, deviceMessageAllowed } from '@agentdeck/shared';

const crowded = {
  operation: 'snapshot', control: true, scopes: ['sessions.read','usage.read','dashboard.control'],
  sessions: Array.from({length:64}, (_,i) => ({
    id: 'device-'+i, state:'awaiting_permission', alive:true, displayName: '이름'.repeat(40),
    liveAnswerable:true, question:'승인/'.repeat(540), requestId:'request-'+i,
    options: [{index:0, label:'허용'}, {index:1, label:'거절'}],
  })),
  usage: {scopedLimits: Array.from({length:64}, (_, i) => ({label:'한글"'.repeat(32),percent:i}))},
};

it('keeps each WSS event within the firmware parser budget and never cuts a choice in half', () => {
  const {events} = buildDeviceSnapshot(crowded.scopes as never, crowded.sessions, crowded.usage, undefined, true);
  for (const event of events) expect(Buffer.byteLength(JSON.stringify(event))).toBeLessThanOrEqual(DEVICE_CONTROL.frameBytes);
  const withheld = buildDeviceSnapshot(['sessions.read','dashboard.control'],
    [{...crowded.sessions[0],questionDetail:'private request context'}],{},undefined,true);
  expect(withheld.events[1].sessions).toEqual([{id:'device-0',displayName:crowded.sessions[0].displayName,
    state:'awaiting_permission',alive:true,liveAnswerable:false,port:0}]);
  // Two complete prompts would exceed the limit. The remaining space
  // should carry stateless rows without a partial second prompt.
  const sessions = events[1].sessions as Record<string,unknown>[];
  expect(sessions.length).toBeGreaterThan(2);
  expect(sessions.length).toBeLessThan(64);
  expect(sessions[0]).toMatchObject({liveAnswerable:true, options:crowded.sessions[0].options});
  for (const row of sessions.filter(s => s.liveAnswerable === false)) {
    for (const key of ['question','options','promptType','requestId']) expect(row).not.toHaveProperty(key);
  }
  expect(sessions.at(-1)?.liveAnswerable).toBe(false);
  expect((events[2].scopedLimits as unknown[]).length).toBeLessThan(64);
  const snapshot = buildDeviceSnapshot(['sessions.read'],crowded.sessions,{});
  expect(snapshot.events[1].sessions).toHaveLength(64);
  const limits = [...readFileSync('esp32/src/config.h','utf8').matchAll(/PROTOCOL_MAX_MSG_BYTES = (\d+)/g)];
  expect(Math.min(...limits.map(m => Number(m[1])))).toBe(DEVICE_CONTROL.frameBytes);
});

it('keeps the native snapshot policy aligned with the shared projection', () => {
  const source = readFileSync('apple/AgentDeck/Daemon/Server/DeviceSnapshotRules.swift','utf8');
  for (const [key,expected] of Object.entries(DEVICE_SNAPSHOT)) {
    const value = source.match(new RegExp(`static let ${key} = ([^\\n]+)`))?.[1];
    expect(value,key).toBeDefined(); expect(JSON.parse(value!),key).toEqual(expected);
  }
});
it('keeps native custody constants aligned with the shared contract', () => {
  const source=readFileSync('apple/AgentDeck/Daemon/Server/DeviceSecurityRules.swift','utf8');
  for(const [key,expected] of Object.entries(DEVICE_SECURITY)) {
    const value=source.match(new RegExp(`static let ${key} = ([^\\n]+)`))?.[1];
    expect(value,key).toBeDefined();expect(JSON.parse(value!),key).toEqual(expected);
  }
});
it('keeps the Vobot response bound aligned with both daemon projections', () => {
  const source=readFileSync('integrations/vobot/AgentDeck/tls_transport.py','utf8');
  expect(Number(source.match(/MAX_BODY = (\d+)/)?.[1])).toBe(DEVICE_SNAPSHOT.maxBytes);
});
const swift = 'apple/AgentDeck/Daemon/Server/DeviceCredentialRules.swift';
it('keeps native credential policy constants aligned with the shared authority', () => {
  const source = readFileSync(swift, 'utf8');
  for (const key of ['version', 'prefix', 'file', 'maxDevices', 'maxBytes', 'maxNameBytes', 'scopes'] as const) {
    const value = source.match(new RegExp(`static let ${key} = ([^\\n]+)`))?.[1];
    expect(value, key).toBeDefined();
    expect(JSON.parse(value!.replace(/(?<=\d)_(?=\d)/g, '')), key).toEqual(DEVICE_CREDENTIALS[key]);
  }
});

it('aligns the transport limits, paths and credential namespace across shipped runtimes', () => {
  const native = readFileSync(swift, 'utf8').split('enum DeviceControlRules')[1];
  for (const [key, expected] of Object.entries(DEVICE_CONTROL)) {
    const raw = native.match(new RegExp(`static let ${key} = ([^\\n]+)`))?.[1];
    expect(JSON.parse(raw!), key).toEqual(expected);
  }
  const firmware = readFileSync('esp32/src/net/device_control.h', 'utf8');
  const {path, provision, tokenLength, maxCaDer, maxHostname, maxProvisionBytes} = DEVICE_CONTROL;
  for (const [key,value] of Object.entries({path, provision, prefix:DEVICE_CREDENTIALS.prefix,
    tokenLength, maxCaDer, maxHostname, maxProvisionBytes})) {
    expect(firmware).toContain(`${key}${typeof value === 'string' ? '[]' : ''} = ${JSON.stringify(value)};`);
  }
  const android = readFileSync('android/app/src/main/kotlin/dev/agentdeck/net/LanPairing.kt','utf8');
  expect(android).toContain(`PAIR_PATH = "${DEVICE_CONTROL.pairPath}"`);
  expect(android).toContain(`CONTROL_PATH = "${DEVICE_CONTROL.path}"`);
});

describe.skipIf(process.platform !== 'darwin')('native device authority', () => {
  it('executes the same validation, conflict, revocation and registration vectors in Swift and Node', () => {
    const record = {id: 'a'.repeat(32), name: 'Vobot', verifier: 'b'.repeat(64), scopes: ['sessions.read'], createdAt: 10, revokedAt: null};
    const state = {version: 1, authority: 'c'.repeat(32), revision: 1, devices: [record]};
    const rows: Record<string, unknown>[] = [{operation: 'parse', value: state}];
    for (const change of [{createdAt: true}, {revokedAt: 9}, {revokedAt: undefined}, {name: 'bad\nname'}, {scopes: ['admin']}, {scopes: ['sessions.read','sessions.read']}, {verifier: 'x'.repeat(64)}]) {
      rows.push({operation: 'parse', value: {...state, devices: [{...record, ...change}]}});
    }
    const retired = {...state, revision: 2, devices: [{...record, revokedAt: 20}]};
    rows.push({operation: 'merge', local: retired, peer: state}, {operation: 'merge', local: state, peer: retired},
      {operation: 'merge', local: state, peer: {...state, authority: 'd'.repeat(32)}},
      {operation: 'merge', local: state, peer: {...state, devices: [{...record, scopes: ['usage.read']}]}});
    const registration = {type: 'client_register', clientType: 'companion', surface: {protocol: 1, profiles: [{id: 'display-only/v1', capabilities: ['sessions.read']}]}};
    for (const value of [registration, {...registration, clientType: 'bridge'}, {type:'session_command'}, {...registration, surface: {...registration.surface, protocol: true}}]) rows.push({operation:'message', value});
    for (const scopes of [['sessions.read'], ['usage.read'], ['sessions.read','usage.read']]) rows.push({operation:'snapshot',scopes,
      sessions:[{id:'s',state:'idle',alive:true,token:'secret',cwd:'/private'}, {id:'bad',state:'idle',alive:1}],
      usage:{usageStale:false,fiveHourPercent:20,token:'secret',scopedLimits:[{label:'Fable',percent:10,key:'secret'}],codexRateLimits:{capturedAt:'now',primary:{usedPercent:40,stale:false,token:'secret'},credits:{balance:'10',hasCredits:true,unlimited:false,token:'secret'}}}});
    for (const display of [{displayOn:false}, {dim:{enabled:false}}, {displayOn:false, dim:{enabled:true, mode:'min', level:25}}, {displayOn:true}]) {
      rows.push({operation:'snapshot', scopes:['display-state.read'], sessions:[], usage:{}, display});
    }
    rows.push({operation:'snapshot',scopes:['sessions.read','dashboard.control'],sessions:[],usage:{}});
    for (const value of [
      {type:'permission_decision', requestId:'r', decision:'allow'},
      {type:'select_option', sessionId:'s', index:0, question:'answer'},
      {type:'select_option', sessionId:'s', index:true},
      {type:'select_option', sessionId:'s', index:256},
      {type:'select_option', sessionId:'s', index:1, extra:1},
      ...[{type:'escape'},{type:'interrupt'},{type:'select_option',index:255},
        {type:'session_command'}, {type:'send_prompt',text:'hidden'}].map(command => ({type:'session_command', sessionId:'s',command})),
    ]) rows.push({operation:'control',value});
    for (const options of [[{label:'ok', index:0, extra:'private'}], [{label:'x'.repeat(257)}], Array(17).fill({label:'x'})]) {
      const item = {id:'row', state:'waiting', alive:true, port:9120, question:'approve', requestId:'r',liveAnswerable:true,options};
      rows.push({operation:'snapshot',control:true,scopes:['sessions.read','dashboard.control'],sessions:[item],usage:{}});
      rows.push({operation:'snapshot',control:true,scopes:['sessions.read'],sessions:[item],usage:{}});
    }
    rows.push(crowded);
    rows.push({...crowded,sessions:[{...crowded.sessions[0],questionDetail:'private context'}]});
    const expected = rows.map(row => {
      if (row.operation === 'control') return deviceControlCommand(row.value);
      try {
        if (row.operation === 'snapshot') return buildDeviceSnapshot(row.scopes as never,row.sessions,row.usage,row.display,row.control === true);
        if (row.operation === 'parse') return parseDeviceCredentialState(row.value);
        if (row.operation === 'message') return deviceMessageAllowed(row.value);
        return mergeDeviceCredentialState(row.local as never, row.peer as never);
      } catch { return null; }
    });
    const dir = mkdtempSync(join(tmpdir(), 'device-credential-native-'));
    try {
      const binary = join(dir, 'native');
      execFileSync('swiftc', ['-swift-version','6','-module-cache-path',join(dir,'modules'),'-parse-as-library', swift,
        'apple/AgentDeck/Daemon/Core/DaemonActor.swift','apple/AgentDeck/Daemon/Server/DeviceCredentialStore.swift','apple/AgentDeck/Daemon/Server/DeviceSnapshotRules.swift',
        'apple/AgentDeck/Daemon/Server/DeviceTLSServer.swift','apple/AgentDeck/Daemon/Server/DeviceTLSIdentity.swift',
        'apple/AgentDeck/Daemon/Server/DeviceSecurityRules.swift','apple/AgentDeck/Daemon/Server/DeviceSecurityStore.swift',
        'apple/AgentDeck/Daemon/Server/PairingCredentialRules.generated.swift','apple/AgentDeck/App/AgentDeckPaths.swift',
        'bridge/src/__tests__/fixtures/device-credential-main.swift','-o',binary], {timeout:120000});
      expect(JSON.parse(execFileSync(binary, [], {input: JSON.stringify(rows), encoding:'utf8', timeout:15000}))).toEqual(expected);
      const profile = join(dir, 'profile'), store = new DeviceCredentialStore(profile);
      const native = JSON.parse(execFileSync(binary, ['issue', profile], {encoding:'utf8', timeout:15000}));
      expect(store.authenticate(native.token)?.id).toBe(native.id);
      const node = store.issue('Node dock', ['usage.read']);
      expect(execFileSync(binary, ['authenticate', profile], {input:node.token, encoding:'utf8', timeout:15000}).trim()).toBe('true');
      execFileSync(binary, ['revoke', profile, node.device.id], {timeout:15000});
      expect(store.authenticate(node.token)).toBeNull();
      expect(store.authenticate(native.token)).not.toBeNull();
      store.revoke(native.id);
      const custody = new DeviceSecurityStore(profile), peerProfile=join(dir,'native-profile');
      custody.install({version:1,role:'owner',hostname:'agentdeck-test.local',port:9443,pfx:'dGVzdA==',password:'test-only',caDER:'dGVzdA=='});
      const sealed=custody.seal('1'.repeat(32));
      execFileSync(binary,['security-adopt',peerProfile,'1'.repeat(32)],{input:JSON.stringify(sealed),timeout:15000});
      const peerIssue=JSON.parse(execFileSync(binary,['issue',peerProfile],{encoding:'utf8',timeout:15000}));
      const peerSeal=JSON.parse(execFileSync(binary,['security-seal',peerProfile,'2'.repeat(32)],{encoding:'utf8',timeout:15000}));
      custody.adopt(peerSeal,'2'.repeat(32));
      expect(custody.read()?.role).toBe('owner');
      expect(store.authenticate(peerIssue.token)).not.toBeNull();
      expect(store.authenticate(native.token)).toBeNull();

      expect(execFileSync(binary, ['authenticate', profile], {input:native.token, encoding:'utf8', timeout:15000}).trim()).toBe('false');

    } finally { rmSync(dir, {recursive:true, force:true}); }
  }, 130000);
});
