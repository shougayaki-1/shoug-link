import { inspectOutboundChain } from '@shoug-link/outbound-policy';
export type Failure='blocked'|'invalid-response'|'unsupported-content'|'oversize'|'empty'|'upstream'|'timeout';
export type Outcome<T>={ok:true;data:T}|{ok:false;reason:Failure};
export type Capture = {
  protectedHosts:readonly string[];
  responses:readonly Response[];
};
export const rejected=(reason:Failure):Outcome<never>=>({ok:false,reason});
const redirect=new Set([301,302,303,307,308]);

export type CaptureReader=(jobId:string,signal:AbortSignal)=>Promise<Capture>;
export async function inspect<T>(id:string,source:string,read:CaptureReader,
    inspectCapture:(source:string,capture:Capture,signal:AbortSignal)=>Promise<Outcome<T>>) {
  const abort=new AbortController();
  let timer:ReturnType<typeof setTimeout>|undefined;
  const timeout=new Promise<Outcome<T>>(resolve=>{
    timer=setTimeout(()=>{abort.abort();resolve({ok:false,reason:'timeout'});},10_000);
  });
  try {
    return await Promise.race([timeout,read(id,abort.signal).then(capture=>inspectCapture(source,capture,abort.signal))]);
  } catch {return {ok:false,reason:'upstream'} as const;}
  finally {clearTimeout(timer);}
}

/**
 * Inspect an existing capture only. No location or destination is passed to
 * any transport. "connection-unverified" remains a prohibition on sending.
 */
export async function walkCapture<T>(purpose:'ogp'|'health',source:string,capture:Capture,
    signal:AbortSignal,finish:(response:Response)=>Promise<Outcome<T>>):Promise<Outcome<T>> {
  const {responses,protectedHosts}=capture;
  const locations:string[]=[];
  try {
    for (let hop=0;;hop++) {
      if (signal.aborted) return rejected('timeout');
      if (inspectOutboundChain(purpose,source,locations,protectedHosts).status==='blocked') return rejected('blocked');
      const response=responses[hop];
      if (!response || response.redirected) return rejected('invalid-response');
      if (redirect.has(response.status)) {
        const location=response.headers.get('location');
        if (!location) return rejected('invalid-response');
        locations.push(location);
        continue;
      }
      if (hop+1!==responses.length) return rejected('invalid-response');
      return await finish(response);
    }
  } finally {
    for (const response of responses) {
      if (response.body && !response.body.locked) void response.body.cancel().catch(()=>{});
    }
  }
}
