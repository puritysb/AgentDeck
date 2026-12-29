import { fetchLocalOperator } from './local-peer.js';
import type { Command } from 'commander';
import { readFileSync, writeFileSync } from 'node:fs';
import { isAbsolute } from 'node:path';
import { networkInterfaces } from 'node:os';
import { inspectDeviceTLS } from './device-tls-identity.js';
export { inspectDeviceTLS } from './device-tls-identity.js';
import { getLanIp, DEVICE_SECURITY, DEVICE_CONTROL, deviceCredentialId } from '@agentdeck/shared';
import { findDaemonPortAsync } from './session-registry.js';

async function ownerRequest(path:string,body?:unknown):Promise<any>{
  const owner=await findDaemonPortAsync();if(!owner)throw new Error('No local daemon is available');
  const port=owner.httpPort??owner.port;
  const response=await fetchLocalOperator(port,`/device-security/${path}`,{
    method:body===undefined?'GET':'POST',headers:body===undefined?{}:{'Content-Type':'application/json'},
    body:body===undefined?undefined:JSON.stringify(body),signal:AbortSignal.timeout(30000),redirect:'error',
  });
  if(!response.ok)throw new Error(`Device security operation failed (HTTP ${response.status})`);
  if(!response.body)throw new Error('Empty device security response');
  const chunks:Uint8Array[]=[];let bytes=0;
  for await(const chunk of response.body){
    bytes+=chunk.length;if(bytes>DEVICE_SECURITY.maxBytes)throw new Error('Device security response is too large');
    chunks.push(chunk);
  }
  return JSON.parse(Buffer.concat(chunks).toString('utf8'));
}
export async function enrollmentProfile(address?: string) {
  const host = address ?? getLanIp();
  const interfaces = Object.values(networkInterfaces()).flat();
  if (!interfaces.some(i => i?.family === 'IPv4' && !i.internal && i.address === host)) {
    throw new Error('Choose a reachable LAN IPv4 address on this host');
  }
  const identity = await ownerRequest('identity');
  const { sha256 } = await inspectDeviceTLS(identity);
  if (identity.sha256 !== undefined && identity.sha256 !== sha256) throw new Error('Active TLS identity changed');
  // Only public fields can leave this function, even if a newer owner sends more.
  return { version: 1, host, hostname: identity.hostname as string, port: identity.port as number,
    ca_der: identity.caDER as string, trust: {version:1, sha256} };
}

export function boardProvision(profile: Awaited<ReturnType<typeof enrollmentProfile>>, token: string): string {
  if (!deviceCredentialId(token) || Buffer.from(profile.ca_der, 'base64').length > DEVICE_CONTROL.maxCaDer
    || profile.hostname.length > DEVICE_CONTROL.maxHostname) throw new Error('Invalid board credential or CA size');
  const frame = JSON.stringify({type: DEVICE_CONTROL.provision, ...profile, token});
  if (Buffer.byteLength(frame) > DEVICE_CONTROL.maxProvisionBytes) throw new Error('USB enrollment frame is too large');
  return frame + '\n';
}

export function registerDeviceSecurityCommands(program:Command):void{
  const command=program.command('device-security').description('Manage TLS and individually revocable device credentials');
  command.command('status').action(async()=>{console.log(JSON.stringify({status:await ownerRequest('status'),...await ownerRequest('devices')},null,2));});
  command.command('install <configuration>').description('Import a local TLS identity configuration without replacing an existing identity').action(async(path:string)=>{
    const bytes=readFileSync(path);if(bytes.length>DEVICE_SECURITY.maxBytes)throw new Error('Identity configuration is too large');
    await ownerRequest('install',JSON.parse(bytes.toString('utf8')));console.log('Device TLS configured.');
  });
  command.command('export').description('Export public TLS trust for dashboard pairing. Transfer it directly to the device.')
    .requiredOption('--output <path>', 'New trust file').option('--host <IPv4>', 'Local LAN IPv4 address')
    .action(async (options: {output:string; host?:string}) => {
      if (!isAbsolute(options.output)) throw new Error('Use an absolute output path');
      const profile = await enrollmentProfile(options.host);
      writeFileSync(options.output, JSON.stringify(profile) + '\n', {flag:'wx', mode:0o600});
      console.log('Public trust file written. Transfer it directly, then open a window with agentdeck pair.');
    });
  command.command('worker <name>').description('Issue a private Node worker profile. Choose one role per file.')
    .requiredOption('--role <role>', 'attach or relay').requiredOption('--output <path>', 'New private file')
    .option('--host <IPv4>', 'Local LAN IPv4 address')
    .action(async (name:string, options:{role:string;output:string;host?:string}) => {
      if (!isAbsolute(options.output)) throw new Error('Use an absolute output path');
      if (options.role !== 'attach' && options.role !== 'relay') throw new Error('Use --role attach or --role relay');
      const role = 'worker.' + options.role;
      const profile = await enrollmentProfile(options.host);
      const issued = await ownerRequest('issue', {name, scopes:[role]});
      try {
        writeFileSync(options.output, JSON.stringify({...profile, role, token:issued.token}) + '\n', {mode:0o600,flag:'wx'});
      } catch (error) {
        const revoked = await ownerRequest('revoke',{id:issued.id}).catch(() => null);
        if (!revoked?.revoked) throw new Error(`Enrollment write failed. Check and revoke credential ${issued.id}.`);
        throw error;
      }
      console.log(`Transfer the private profile directly to the worker. Credential ID: ${issued.id}`);
    });
  command.command('provision <name>').description('Create one private dashboard enrollment frame for USB delivery to one ESP32')
    .requiredOption('--output <path>', 'New private USB input file').option('--host <IPv4>', 'Local LAN IPv4 address')
    .action(async (name:string, options:{output:string; host?:string}) => {
      if (!isAbsolute(options.output)) throw new Error('Use an absolute output path');
      const profile = await enrollmentProfile(options.host);
      const issued = await ownerRequest('issue', {name, scopes:['sessions.read','usage.read','display-state.read',DEVICE_CONTROL.scope]});
      try {
        writeFileSync(options.output, boardProvision(profile,issued.token), {mode:0o600,flag:'wx'});
      } catch (error) {
        const revoked = await ownerRequest('revoke',{id:issued.id}).catch(() => null);
        if (!revoked?.revoked) throw new Error(`Enrollment write failed. Check and revoke credential ${issued.id}.`);
        throw error;
      }
      console.log(`Private enrollment written for one board. Keep the USB input file private. Credential ID: ${issued.id}`);
    });
  command.command('pair <name>').description('Issue a read-only snapshot credential').requiredOption('--output <path>','New private device configuration file').option('--host <IPv4>','This Mac LAN address reachable by the device').action(async(name:string,options:{output:string;host?:string})=>{
    if(!isAbsolute(options.output))throw new Error('Use an absolute output path');
    const host=options.host??getLanIp();const addresses=Object.values(networkInterfaces()).flat().filter(Boolean).map(value=>value!.address);
    if(!addresses.includes(host)||host.includes(':')||host.startsWith('127.'))throw new Error('Choose this host’s reachable LAN IPv4 address');
    const identity=await ownerRequest('identity');const trust=await inspectDeviceTLS(identity);
    const issued=await ownerRequest('issue',{name,scopes:['sessions.read','usage.read','display-state.read']});
    try{
      const config={version:1,host,port:identity.port,hostname:identity.hostname,token:issued.token,ca_der:identity.caDER,trust:{version:1,...trust}};
      writeFileSync(options.output,JSON.stringify(config)+'\n',{mode:0o600,flag:'wx'});
    }catch(error){await ownerRequest('revoke',{id:issued.id}).catch(()=>{});throw error;}
    console.log(`Device configuration written to ${options.output}. Credential: ${issued.id}`);
  });
  command.command('revoke <id>').action(async(id:string)=>{const result=await ownerRequest('revoke',{id});if(!result.revoked)throw new Error('Device credential not found');console.log('Device credential revoked.');});
}
