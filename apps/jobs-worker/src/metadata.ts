import { inspectOutboundChain } from '@shoug-link/outbound-policy';
import { extractHtml, type Metadata } from './html.js';
export type { Metadata };

export type Failure='blocked'|'invalid-response'|'unsupported-content'|'oversize'|'empty'|'upstream'|'timeout';
export type Outcome={ok:true;data:Metadata}|{ok:false;reason:Failure};
export type Capture = {
  protectedHosts:readonly string[];
  responses:readonly Response[];
};
const rejected=(reason:Failure):Outcome=>({ok:false,reason});
const maxBytes=512*1024;
const redirect=new Set([301,302,303,307,308]);

async function boundedHtml(response:Response,signal:AbortSignal):Promise<Outcome> {
  const mime=response.headers.get('content-type') ?? '';
  if (!/^text\/html(?:\s*;\s*charset\s*=\s*(?:"utf-8"|utf-8))?\s*$/i.test(mime) ||
      (response.headers.get('content-encoding') ?? 'identity').toLowerCase()!=='identity') {
    return rejected('unsupported-content');
  }
  const length=response.headers.get('content-length');
  if (length!==null && (!/^\d+$/.test(length) || Number(length)>maxBytes)) return rejected('oversize');
  const reader=response.body?.getReader();
  if (!reader) return rejected('empty');
  const cancel=()=>{void reader.cancel().catch(()=>{});};
  signal.addEventListener('abort',cancel,{once:true});
  try {
    const decoder=new TextDecoder('utf-8',{fatal:true});
    let bytes=0,html='';
    for (;;) {
      const chunk=await reader.read();
      if (signal.aborted) return rejected('timeout');
      if (chunk.done) break;
      bytes+=chunk.value.byteLength;
      if (bytes>maxBytes) return rejected('oversize');
      html+=decoder.decode(chunk.value,{stream:true});
    }
    if (length!==null && bytes!==Number(length)) return rejected('invalid-response');
    const data=await extractHtml(html+decoder.decode());
    if (signal.aborted) return rejected('timeout');
    if (!data.title && !data.description && !data.siteName) return rejected('empty');
    return {ok:true,data};
  } catch {return rejected(signal.aborted?'timeout':'invalid-response');}
  finally {
    signal.removeEventListener('abort',cancel);
    cancel();
  }
}

/**
 * Inspect an existing capture only. No location or destination is passed to
 * any transport. "connection-unverified" remains a prohibition on sending.
 */
export async function inspectCapture(source:string,capture:Capture,signal:AbortSignal):Promise<Outcome> {
  const {responses,protectedHosts}=capture;
  const locations:string[]=[];
  try {
    for (let hop=0;;hop++) {
      if (signal.aborted) return rejected('timeout');
      if (inspectOutboundChain('ogp',source,locations,protectedHosts).status==='blocked') return rejected('blocked');
      const response=responses[hop];
      if (!response || response.redirected) return rejected('invalid-response');
      if (redirect.has(response.status)) {
        const location=response.headers.get('location');
        if (!location) return rejected('invalid-response');
        locations.push(location);
        continue;
      }
      if (hop+1!==responses.length) return rejected('invalid-response');
      if (response.status===408 || response.status===429 || response.status>=500) return rejected('upstream');
      if (response.status!==200) return rejected('invalid-response');
      return await boundedHtml(response,signal);
    }
  } finally {
    for (const response of responses) {
      if (response.body && !response.body.locked) void response.body.cancel().catch(()=>{});
    }
  }
}
