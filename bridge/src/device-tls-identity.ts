import { connect, type DetailedPeerCertificate } from 'node:tls';
import { createHash, X509Certificate } from 'node:crypto';

/** Verify the live server, not just a supplied certificate file. Export the
 * intersection of the verified chain's lifetimes for firmware missing that check. */
export function inspectDeviceTLS(identity:{hostname:string;port:number;caDER:string}):Promise<{sha256:string;not_before:number[];not_after:number[];provisioned_at:number[]}>{
  return new Promise((resolve,reject)=>{
    const socket=connect({host:'127.0.0.1',port:identity.port,servername:identity.hostname,ca:new X509Certificate(Buffer.from(identity.caDER,'base64')).toString(),rejectUnauthorized:true,minVersion:'TLSv1.2'});
    const timer=setTimeout(()=>{socket.destroy();reject(new Error('Device TLS handshake timed out'));},5000);
    socket.once('error',error=>{clearTimeout(timer);reject(error);});
    socket.once('secureConnect',()=>{
      try{
        let cert:DetailedPeerCertificate|undefined=socket.getPeerCertificate(true);
        if(!cert?.raw)throw new Error('Device TLS certificate unavailable');
        const sha256=createHash('sha256').update(cert.raw).digest('hex');
        let start=-Infinity,end=Infinity;const seen=new Set<string>();
        for(let depth=0;cert&&depth<8;depth++){
          const fingerprint=createHash('sha256').update(cert.raw).digest('hex');if(seen.has(fingerprint))break;seen.add(fingerprint);
          start=Math.max(start,Date.parse(cert.valid_from));end=Math.min(end,Date.parse(cert.valid_to));cert=cert.issuerCertificate;
        }
        if(cert&&!seen.has(createHash('sha256').update(cert.raw).digest('hex')))throw new Error('Device TLS certificate chain is too long');
        const now=Date.now();if(!Number.isFinite(start)||!Number.isFinite(end)||now<start||now>end)throw new Error('Device TLS certificate is outside its validity window');
        const date=(ms:number)=>{const d=new Date(ms);return [d.getUTCFullYear(),d.getUTCMonth()+1,d.getUTCDate(),d.getUTCHours(),d.getUTCMinutes(),d.getUTCSeconds()];};
        resolve({sha256,not_before:date(start),not_after:date(end),provisioned_at:date(now)});
      }catch(error){reject(error);}finally{clearTimeout(timer);socket.destroy();}
    });
  });
}
