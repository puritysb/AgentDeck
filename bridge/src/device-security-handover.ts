import { randomBytes } from 'node:crypto';
import { request, type IncomingMessage } from 'node:http';
import { DEVICE_SECURITY, DEVICE_CREDENTIALS } from '@agentdeck/shared';
import { localPeerOwnership } from './auth.js';
import { endAfterOwnerCheck, hasVerifiedHealthOwner, socketOwnerProofSupported } from './local-peer.js';
import { DeviceSecurityStore } from './device-security-store.js';
import { getDataDir } from './session-registry.js';
import type { IncumbentHealth } from './daemon-takeover.js';

/** Called only when takeover has been decided, before stopping the incumbent.
 * An old daemon without this capability retains its existing legacy behavior. */
export async function captureDeviceSecurity(port:number,health:IncumbentHealth):Promise<boolean>{
  const status=health.deviceSecurity;
  if(!status||status.state==='disabled')return true;
  if (status.version !== 1 || localPeerOwnership(health.pid) !== 'same-user' ||
      (socketOwnerProofSupported && !hasVerifiedHealthOwner(health))) return false;

  const store = new DeviceSecurityStore(getDataDir());
  try {
    if (health.isSwift && status.state === 'replica') {
      // Swift can serve the main port while Node retains durable TLS custody.
      // A replica has nothing to seal. Require the profile Node will start with
      // to contain the owner identity and to be able to read its credential store.
      if (store.read()?.role !== 'owner') return false;
      store.credentials.snapshot();
      return true;
    }
    if (status.state !== 'listening') return false;

    const nonce = randomBytes(16).toString('hex');
    const body = JSON.stringify({ nonce });
    const response = await new Promise<IncomingMessage>((resolve, reject) => {
      const req = request({
        hostname: '127.0.0.1', port, path: '/device-security/seal', method: 'POST', agent: false,
        headers: { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(body) },
        signal: AbortSignal.timeout(15000),
      }, resolve);
      req.on('error', reject);
      endAfterOwnerCheck(req, body);
    });
    if (response.statusCode !== 200) {
      response.destroy();
      return false;
    }
    const maximum=DEVICE_SECURITY.maxBytes+DEVICE_CREDENTIALS.maxBytes+1024;
    let count=0;const chunks:Uint8Array[]=[];
    // Exiting async iteration cancels its reader; calling body.cancel() here
    // would operate on a locked stream.
    for await(const chunk of response){count+=chunk.length;if(count>maximum)return false;chunks.push(chunk);}
    const receipt=JSON.parse(Buffer.concat(chunks).toString('utf8'));
    if(receipt.pid!==health.pid||localPeerOwnership(receipt.pid)!=='same-user')return false;
    store.adopt(receipt.transfer,nonce);
    return true;
  }catch{return false;}
}
