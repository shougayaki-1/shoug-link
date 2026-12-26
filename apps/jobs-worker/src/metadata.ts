import { extractHtml, type Metadata } from './html.js';
export type { Metadata };

import { walkCapture, rejected, type Capture, type Outcome as Result } from './capture.js';
export type Outcome=Result<Metadata>;
const maxBytes=512*1024;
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

export function inspectCapture(source:string,capture:Capture,signal:AbortSignal):Promise<Outcome> {
  return walkCapture('ogp',source,capture,signal,async response=>{
    if (response.status===408 || response.status===429 || response.status>=500) return rejected('upstream');
    if (response.status!==200) return rejected('invalid-response');
    return boundedHtml(response,signal);
  });
}
