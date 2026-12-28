import { openWorkerSocket, loadWorkerProfile, type WorkerRole } from '../worker-tls.js';
import { resolveDaemonTarget } from '../session-registry.js';
import { boardProvision } from '../device-security-cli.js';
import { once } from 'node:events';
import { WebSocket } from 'ws';
import { openPairingWindow, resetPairingWindowForTests, getPairingWindowStatus } from '../pairing-window.js';
import { DEVICE_CONTROL as C, deviceCredentialId, type DeviceControlCommand } from '@agentdeck/shared';
import { X509Certificate } from 'node:crypto';
import { createServer as createTCPServer } from 'node:net';
import { createServer as createHTTPServer } from 'node:http';
import { beforeAll, afterAll, describe, it, expect } from 'vitest';
import { execFileSync, spawn } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { request } from 'node:https';
import { DeviceCredentialStore } from '../device-credential-store.js';
import { inspectDeviceTLS } from '../device-security-cli.js';
import { DeviceTLSServer } from '../device-tls-server.js';
import { localTrustOf } from '../auth.js';
import { isCurrentUserTCPPeer } from '../local-peer.js';
import { DeviceSecurityManager } from '../device-security-manager.js';

const commands: DeviceControlCommand[] = [];
const workerFrames: string[] = [];
let dir: string, store: DeviceCredentialStore, server: DeviceTLSServer, port: number, ca: Buffer;
let collect: () => Promise<{sessions:unknown; usage:unknown}>;
const sample = {display:{displayOn:false, dim:{enabled:true,mode:'min',level:25}, hostHm:'private-clock'},sessions:[{id:'session1', agentType:'claude-code', state:'idle', alive:true, projectName:'Project', authToken:'secret', cwd:'/private/project', options:[{text:'secret'}]}],
  usage:{usageStale:false, fiveHourPercent:23, apiKey:'secret', codexRateLimits:{capturedAt:'2026-11-13T15:00:00Z', token:'secret', primary:{usedPercent:10, stale:false, token:'secret'}}}};
function get(token?: string, path = '/device/snapshot', options: {method?:string; origin?:string; hostname?:string; display?:boolean} = {}): Promise<{status:number; body:string}> {
  return new Promise((resolve,reject) => {
    const req = request({host:'127.0.0.1', port, servername:options.hostname ?? 'localhost', ca, path,
      method:options.method ?? 'GET', agent:false, timeout:7000,
      headers:{...(options.display ? {'X-AgentDeck-Display-State':'1'} : {}), ...(token ? {Authorization:`Bearer ${token}`} : {}), ...(options.origin ? {Origin:options.origin} : {})}}, res => {
      let body = ''; res.on('data', chunk => body += chunk); res.on('end', () => resolve({status:res.statusCode!, body}));
    });
    req.on('error',reject); req.on('timeout',()=>req.destroy(new Error('test request timeout'))); req.end();
  });
}
beforeAll(async () => {
  dir = mkdtempSync(join(tmpdir(),'agentdeck-tls-test-'));
  const key = join(dir,'key.pem'), cert = join(dir,'cert.pem'), pfx = join(dir,'identity.p12');
  execFileSync('openssl',['req','-x509','-newkey','rsa:2048','-nodes','-keyout',key,'-out',cert,'-days','1',
    '-subj','/CN=localhost','-sha256','-addext','subjectAltName=DNS:localhost','-addext','extendedKeyUsage=serverAuth'],{timeout:15000,stdio:'pipe'});
  execFileSync('openssl',['pkcs12','-export','-inkey',key,'-in',cert,'-out',pfx,'-passout','pass:test-only','-keypbe','PBE-SHA1-3DES','-certpbe','PBE-SHA1-3DES'],{timeout:15000,stdio:'pipe'});
  ca = readFileSync(cert); store = new DeviceCredentialStore(dir);
  collect = async () => sample;
  server = new DeviceTLSServer({pfx:readFileSync(pfx),passphrase:'test-only'},store,()=>collect(), command => commands.push(command), (role, frame, ws) => {
    workerFrames.push(role + ':' + frame.type);
    ws.send(JSON.stringify({type:'ack'}));
  });
  port = await server.start(0,'127.0.0.1');
});
afterAll(async () => { await server?.stop(); if(dir) rmSync(dir,{recursive:true,force:true}); });
describe('isolated TLS device listener', () => {
  it('requires TLS hostname validation and an independent device credential even on loopback', async () => {
    expect((await get()).status).toBe(401);
    expect((await get('machine-token')).status).toBe(401);
    const {token} = store.issue('Dock',['sessions.read']);
    await expect(get(token,'/device/snapshot',{hostname:'wrong.local'})).rejects.toThrow();
    const response = await get(token); expect(response.status).toBe(200);
    const data = JSON.parse(response.body);
    expect(data.events.map((e:{type:string})=>e.type)).toEqual(['surface_welcome','sessions_list']);
    for(const forbidden of ['secret','cwd','options','usage_update']) expect(response.body).not.toContain(forbidden);
  });
  it('sends display state only to an opted-in client with display authority', async () => {
    const {token} = store.issue('Display dock',['display-state.read']);
    const read = async (secret: string, display: boolean) =>
      JSON.parse((await get(secret, '/device/snapshot', {display})).body).events;
    expect(await read(token,true)).toEqual([
      expect.objectContaining({type:'surface_welcome'}),
      {type:'display_state',displayOn:false,dim:{enabled:true,mode:'min',level:25}},
    ]);
    expect(await read(token,false)).toHaveLength(1);
    const limited = store.issue('Usage dock',['usage.read']);
    expect(await read(limited.token,true)).not.toContainEqual(expect.objectContaining({type:'display_state'}));
  });
  it('derives the pinned firmware policy from a verified live TLS handshake', async () => {
    const trust = await inspectDeviceTLS({hostname:'localhost',port,caDER:new X509Certificate(ca).raw.toString('base64')});
    expect(trust.sha256).toBe(new X509Certificate(ca).fingerprint256.replaceAll(':','').toLowerCase());
    expect(trust.not_before).toHaveLength(6); expect(trust.not_after).toHaveLength(6);
    expect(trust.provisioned_at[0]).toBe(new Date().getUTCFullYear());
  });
  it('exports only allowlisted fields for usage authority', async () => {
    const {token} = store.issue('Quota dock',['usage.read']);
    const response = await get(token); expect(response.status).toBe(200);
    expect(response.body).not.toContain('sessions_list'); expect(response.body).not.toContain('secret');
    expect(JSON.parse(response.body).events[1].codexRateLimits.primary.stale).toBe(false);
  });
  it('has no legacy command, browser or URL-token route', async () => {
    const {token} = store.issue('Dock',['sessions.read']);
    for(const path of ['/health','/shutdown','/pair/open','/hooks/Stop','/device/snapshot?token='+token]) expect((await get(token,path)).status).toBe(400);
    expect((await get(token,'/device/snapshot',{method:'POST'})).status).toBe(401);
    expect((await get(token,'/device/snapshot',{origin:'https://example.org'})).status).toBe(400);
  });
  it('checks revocation again before a delayed snapshot leaves the process', async () => {
    const {token,device} = store.issue('Revoked dock',['sessions.read']);
    let release!: (value:typeof sample)=>void, entered!:()=>void;
    const ready = new Promise<void>(resolve=>entered=resolve);
    collect = () => { entered(); return new Promise(resolve=>release=resolve); };
    try {
      const pending = get(token); await ready;
      store.revoke(device.id); release(sample);
      expect((await pending).status).toBe(401);
      expect((await get(token)).status).toBe(401);
    } finally { collect = async () => sample; }
  });
  it('fails closed when snapshot collection throws synchronously', async () => {
    const {token}=store.issue('Dock',['sessions.read']);
    collect=()=>{throw new Error('collector unavailable');};
    try {expect((await get(token)).status).toBe(503);} finally {collect=async()=>sample;}
  });
  it('runs local installation, individual issue/revoke and sealed handover without exposing owner routes to browsers', async () => {
    const profile=join(dir,'managed');
    const manager=new DeviceSecurityManager(profile,async()=>sample,'127.0.0.1');
    const http=createHTTPServer(async (req,res)=>{
      const owner = localTrustOf(req) === 'trusted' && await isCurrentUserTCPPeer(req.socket);
      if(!manager.handle(req,res,owner)){res.writeHead(404);res.end();}
    });
    await new Promise<void>(resolve=>http.listen(0,'127.0.0.1',resolve));
    const ownerPort=(http.address() as {port:number}).port;
    const probe=createTCPServer();
    await new Promise<void>(resolve=>probe.listen(0,'127.0.0.1',resolve));
    const tlsPort=(probe.address() as {port:number}).port;
    await new Promise<void>(resolve=>probe.close(()=>resolve()));
    const call=(path:string,body?:unknown,origin?:string)=>fetch(`http://127.0.0.1:${ownerPort}/device-security/${path}`,{
      method:body===undefined?'GET':'POST',headers:{'Content-Type':'application/json',...(origin?{Origin:origin}:{})},
      body:body===undefined?undefined:JSON.stringify(body),signal:AbortSignal.timeout(10000),
    });
    const priorPort=port;
    try {
      await manager.start();expect(manager.status().state).toBe('disabled');
      expect((await call('issue',{name:'Browser',scopes:['sessions.read']},'https://evil.example')).status).toBe(403);
      const configuration={version:1,role:'owner',hostname:'localhost',port:tlsPort,
        pfx:readFileSync(join(dir,'identity.p12')).toString('base64'),password:'test-only',caDER:new X509Certificate(ca).raw.toString('base64')};
      expect((await call('install',configuration)).status).toBe(200);
      expect(manager.status().state).toBe('listening');
      const identity = await (await call('identity')).json();
      expect(identity).toEqual({hostname:configuration.hostname, port:tlsPort, caDER:configuration.caDER,
        sha256:new X509Certificate(ca).fingerprint256.replaceAll(':','').toLowerCase()});
      const issued=await (await call('issue',{name:'Managed dock',scopes:['sessions.read']})).json() as {token:string;id:string};
      port=tlsPort;expect((await get(issued.token)).status).toBe(200);
      const listing=await (await call('devices')).text();expect(listing).not.toContain(issued.token);expect(listing).not.toContain('verifier');
      expect((await call('revoke',{id:issued.id})).status).toBe(200);expect((await get(issued.token)).status).toBe(401);
      const receipt=await (await call('seal',{nonce:'a'.repeat(32)})).json() as {pid:number;transfer:unknown};
      expect(receipt.pid).toBe(process.pid);expect(receipt.transfer).toBeTruthy();expect(manager.status().state).toBe('replica');
      expect((await call('issue',{name:'Inactive',scopes:['sessions.read']})).status).toBe(409);
      await manager.start();expect(manager.status().state).toBe('replica');
    } finally {
      port=priorPort;await manager.stop();
      http.closeAllConnections();await new Promise<void>(resolve=>http.close(()=>resolve()));
    }
  }, 30_000); // Several sequential owner checks and TLS handshakes, each request stays bounded.
});

function listenerMode(bootstrap: string, env: NodeJS.ProcessEnv) {
  if (bootstrap === 'present') return 'run';
  if (bootstrap !== 'unavailable') throw new Error('Unexpected Mach bootstrap probe output');
  if (env.CI || env.GITHUB_ACTIONS || env.AGENTDECK_REQUIRE_NATIVE_TLS) {
    throw new Error('Swift TLS requires a live Mach bootstrap port to reach trustd');
  }
  return 'unavailable';
}

it('requires native TLS in CI and pre-release verification and rejects unknown probe output', () => {
  expect(listenerMode('present', {})).toBe('run');
  expect(listenerMode('unavailable', {})).toBe('unavailable');
  for (const key of ['CI', 'GITHUB_ACTIONS', 'AGENTDECK_REQUIRE_NATIVE_TLS']) {
    expect(() => listenerMode('unavailable', { [key]: '1' })).toThrow(/trustd/);
  }
  expect(() => listenerMode('', {})).toThrow(/Unexpected/);
});

it.skipIf(process.platform !== 'darwin')('serves the same device authority over the actual Swift TLS listener', async (ctx) => {
  const binary = join(dir,'native');
  const files = ['DeviceCredentialRules','DeviceCredentialStore','DeviceSnapshotRules','DeviceTLSServer','DeviceTLSIdentity','DeviceSecurityRules','DeviceSecurityStore','PairingCredentialRules.generated']
    .map(name=>'apple/AgentDeck/Daemon/Server/'+name+'.swift');
  execFileSync('swiftc',['-swift-version','6','-module-cache-path',join(dir,'modules'),'-parse-as-library',...files,
    'apple/AgentDeck/App/AgentDeckPaths.swift','apple/AgentDeck/Daemon/Core/DaemonActor.swift',
    'bridge/src/__tests__/fixtures/device-credential-main.swift','-o',binary],{timeout:120000});
  const bootstrap = execFileSync(binary, ['bootstrap-status'], { encoding: 'utf8', timeout: 5000 }).trim();
  if (listenerMode(bootstrap, process.env) === 'unavailable') {
    const reason = 'Swift TLS unavailable: no Mach bootstrap port for trustd. Run from a macOS login session.';
    console.warn(reason);
    ctx.skip(reason);
  }
  const der = join(dir,'ca.der'); writeFileSync(der,new X509Certificate(ca).raw);
  const probe=createTCPServer();
  await new Promise<void>(resolve=>probe.listen(0,'127.0.0.1',resolve));
  const nativePort=(probe.address() as {port:number}).port;
  await new Promise<void>(resolve=>probe.close(()=>resolve()));
  const native=spawn(binary,['serve',dir,join(dir,'identity.p12'),der,String(nativePort)],{stdio:['ignore','pipe','pipe']});
  const priorPort=port;
  try {
    await new Promise<void>((resolve,reject)=>{
      let output='',errors=''; const timer=setTimeout(()=>reject(new Error('native TLS startup timeout: '+errors)),10000);
      native.stderr.on('data',chunk=>errors+=chunk);
      native.once('exit',code=>{clearTimeout(timer);reject(new Error('native TLS exited '+code+': '+errors));});
      native.stdout.on('data',chunk=>{output+=chunk;if(output.includes('READY')){clearTimeout(timer);resolve();}});
    });
    port=nativePort;
    expect((await get()).status).toBe(401);
    const issued=store.issue('Native TLS test',['sessions.read','display-state.read']);
    const response=await get(issued.token); expect(response.status).toBe(200);
    expect(response.body).toContain('native-session'); expect(response.body).not.toContain('must-not-leak');
    expect(JSON.parse(response.body).events).not.toContainEqual(expect.objectContaining({type:'display_state'}));
    const optedIn = await get(issued.token, '/device/snapshot', {display:true});
    expect(JSON.parse(optedIn.body).events).toContainEqual({type:'display_state',displayOn:false});
    expect((await get(issued.token,'/shutdown')).status).toBe(400);
    await expect(get(issued.token,'/device/snapshot',{hostname:'wrong.local'})).rejects.toThrow();
    store.revoke(issued.device.id);expect((await get(issued.token)).status).toBe(401);
  } finally {
    port=priorPort;native.kill('SIGTERM');
    if(native.exitCode===null && native.signalCode===null) await new Promise<void>(resolve=>native.once('exit',()=>resolve()));
  }
},130000);


describe('operator-pinned enrollment and isolated dashboard control', () => {
  function pair(code: string, extra: Record<string,string> = {}, hostname = 'localhost') {
    return new Promise<{status: number; body: Record<string,unknown>}>((resolve, reject) => {
      const body = JSON.stringify({ code, name: 'Test dashboard', kind: 'test', scopes: ['admin'] });
      const req = request({ host:'127.0.0.1', port, servername:hostname, ca, path:C.pairPath,
        method:'POST', agent:false, timeout:7000, headers:{ 'Content-Type':'application/json',
          'Content-Length':Buffer.byteLength(body), ...extra } }, res => {
        let text = '';
        res.on('data', chunk => text += chunk);
        res.on('end', () => resolve({status:res.statusCode!, body:JSON.parse(text || '{}')}));
      });
      req.on('error', reject);
      req.on('timeout', () => req.destroy(new Error('test pairing timeout')));
      req.end(body);
    });
  }

  function dial(token?: string, path: string = C.path, origin?: string) {
    return new WebSocket(`wss://127.0.0.1:${port}${path}`, {
      ca, servername:'localhost', handshakeTimeout:7000, followRedirects:false, origin,
      headers: token ? { Authorization:`Bearer ${token}` } : {},
    });
  }

  async function refused(ws:WebSocket) {
    await expect(once(ws,'open')).rejects.toThrow('401');
  }

  it('never mints a credential for a closed window, failed TLS identity, browser or wrong code', async () => {
    resetPairingWindowForTests();
    const before = store.list();
    expect((await pair('123456')).status).toBe(401);
    const { code } = openPairingWindow();
    try {
      await expect(pair(code, {}, 'wrong.local')).rejects.toThrow();
      expect((await pair(code, {Origin:'https://untrusted.invalid'})).status).toBe(400);
      const wrong = await pair(code === '123456' ? '654321' : '123456');
      expect(wrong.status).toBe(401);
      expect(wrong.body.token).toBeUndefined();
      expect(wrong.body.attemptsRemaining).toBe(4);
      expect(store.list()).toEqual(before);
    } finally { resetPairingWindowForTests(); }
  }, 30000);

  it('issues unique, independently revocable credentials and dispatches only scoped, reconstructed commands', async () => {
    const first = await pair(openPairingWindow().code);
    expect(first.status).toBe(200);
    expect(getPairingWindowStatus().open).toBe(false);
    const code = openPairingWindow().code;
    const second = await pair(code);
    expect(second.status).toBe(200);
    expect((await pair(code)).status).toBe(401);
    const a = first.body.token as string, b = second.body.token as string;
    expect(deviceCredentialId(a)).toBeTruthy();
    expect(deviceCredentialId(b)).not.toBe(deviceCredentialId(a));
    expect(store.authenticate(a)?.scopes).toEqual(['dashboard.control','display-state.read','sessions.read','usage.read']);
    const readOnly = store.issue('Display', ['sessions.read']);
    await refused(dial(readOnly.token));
    await refused(dial('legacy-fleet'));
    await refused(dial(undefined, C.path + '?token=' + a));
    await refused(dial(a, '/'));
    await refused(dial(a, C.path, 'https://untrusted.invalid'));
    const ws = dial(a);
    const frames: any[] = [];
    ws.on('message', data => frames.push(JSON.parse(data.toString())));
    try {
      await once(ws,'open');
      ws.send(JSON.stringify({type:'client_register', clientType:'bridge'}));
      ws.send(JSON.stringify({type:'session_command',sessionId:'s',command:{type:'send_prompt',text:'test'}}));
      ws.send(JSON.stringify({type:'session_command',sessionId:'s',command:{type:'interrupt'}}));
      ws.send(JSON.stringify({type:'select_option', sessionId:'s', index:1}));
      ws.send(JSON.stringify({type:'permission_decision', requestId:'r', decision:'deny'}));
      await expect.poll(() => commands.length,{timeout:6000}).toBe(3);
      expect(commands).toEqual([
        {type:'session_command',sessionId:'s',command:{type:'interrupt'}},
        {type:'session_command',sessionId:'s',command:{type:'select_option',index:1}},
        {type:'permission_decision',requestId:'r',decision:'deny'},
      ]);
      await expect.poll(() => frames.length,{timeout:6000}).toBe(4);
      expect(frames.map(m=>m.type)).toEqual(['connection','sessions_list','usage_update','display_state']);
      expect(frames[1].sessions[0]).toMatchObject({id:'session1',port:0,liveAnswerable:false});
      for(const forbidden of ['secret','/private/project',a,b]) expect(JSON.stringify(frames)).not.toContain(forbidden);
      expect(store.revoke(deviceCredentialId(a)!)).toBe(true);
      const closed = once(ws, 'close');
      ws.send(JSON.stringify({type:'session_command',sessionId:'s',command:{type:'escape'}}));
      expect((await closed)[0]).toBe(4001);
      expect(commands).toHaveLength(3);
      await refused(dial(a));
      const other = dial(b);
      try {
        await once(other,'open');
        const disconnected = once(other, 'close');
        store.revoke(deviceCredentialId(b)!);
        server.disconnect(deviceCredentialId(b)!);
        expect((await disconnected)[0]).toBe(4001);
      } finally { other.terminate(); }
    } finally { ws.terminate(); resetPairingWindowForTests(); }
  }, 60000);
});

describe('private TLS worker credentials', () => {
  function profile(role:WorkerRole) {
    const {token,device} = store.issue(role,[role]);
    const file = join(dir,device.id+'.json');
    const leaf = new X509Certificate(ca);
    const config = {version:1, role, token, host:'127.0.0.1', hostname:'localhost', port,
      ca_der:leaf.raw.toString('base64'),trust:{version:1,sha256:leaf.fingerprint256.replaceAll(':','').toLowerCase()}};
    writeFileSync(file,JSON.stringify(config),{mode:0o600});
    return {file,config,device};
  }
  it.each(['worker.relay','worker.attach'] as const)('binds %s to its own endpoint and never accepts a dashboard command', async role => {
    const {file,config,device}=profile(role);
    const target={host:config.host,port};
    if (role==='worker.attach') {
      expect(await resolveDaemonTarget({remote:true,profilePath:file})).toEqual({...target,profilePath:file,sameSocketControl:true});
    }
    expect(()=>loadWorkerProfile(file,role==='worker.attach'?'worker.relay':'worker.attach')).toThrow();
    expect(()=>openWorkerSocket(file,{...target,host:'192.0.2.10'},role,5000)).toThrow();
    expect((await get(config.token)).status).toBe(401);
    const start=workerFrames.length;
    const ws=openWorkerSocket(file,target,role,7000);
    try {
      await once(ws,'open');
      const ack=once(ws,'message');
      ws.send(JSON.stringify({type:'permission_decision',requestId:'r',decision:'allow'}));
      const register={type:'session_push_register',sessionId:'s',projectName:'p',agentType:'codex-cli',port:9121,remoteAttach:true};
      const hello={type:'relay_hello',host:'test',instanceId:'i',v:1};
      ws.send(JSON.stringify(role==='worker.attach'?hello:register));
      ws.send(JSON.stringify(role==='worker.attach'?register:hello));
      expect(JSON.parse((await ack)[0].toString())).toEqual({type:'ack'});
      expect(workerFrames.slice(start)).toEqual([role+':'+(role==='worker.attach'?register.type:hello.type)]);
      const competing = openWorkerSocket(profile(role).file, target, role, 7000);
      try {
        await once(competing, 'open');
        const denied = once(competing, 'close');
        competing.send(JSON.stringify(role === 'worker.attach' ? register : hello));
        expect((await denied)[0]).toBe(1008);
        expect(ws.readyState).toBe(WebSocket.OPEN);
        expect(workerFrames).toHaveLength(start + 1);
      } finally { competing.terminate(); }
      const closed=once(ws,'close');
      store.revoke(device.id);
      ws.send(JSON.stringify(role==='worker.attach'?{type:'session_push_state',sessionId:'s'}:hello));
      expect((await closed)[0]).toBe(4001);
    } finally {ws.terminate();}
    writeFileSync(file,JSON.stringify({...config,trust:{version:1,sha256:'0'.repeat(64)}}));
    await expect(once(openWorkerSocket(file,target,role,7000),'open')).rejects.toThrow('certificate mismatch');
  },30000);

  it('limits the private USB frame to one board and rejects oversized identities', () => {
    const {config} = profile('worker.attach');
    const {role:_role,token:_worker,...trust}=config;
    const {token} = store.issue('Board',['dashboard.control']);
    expect(JSON.parse(boardProvision(trust,token))).toEqual({...trust,type:'device_provision',token});
    expect(()=>boardProvision(trust,'fleet')).toThrow();
    expect(()=>boardProvision({...trust,ca_der:Buffer.alloc(2049).toString('base64')},token)).toThrow();
  });
});
