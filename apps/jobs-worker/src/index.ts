import type { CoreD1 } from '@shoug-link/core-db';
import { MetadataStore, validId, maxAttempts } from './storage.js';
import { inspectCapture, type Capture, type Outcome } from './metadata.js';
export { readMetadata } from './storage.js';

export type JobNotice={schemaVersion:1;type:'metadata';jobId:string};
type Producer={send:(notice:JobNotice)=>Promise<void>};
type Message={body:unknown;ack:()=>void;retry:(options:{delaySeconds:number})=>void};
type CaptureReader=(jobId:string,signal:AbortSignal)=>Promise<Capture>;
const limit=5;

// No HTTP handler, scheduler, producer binding or network client is configured.
// Both boundaries must be explicitly supplied by the caller.
export async function dispatchMetadata(db:CoreD1,queue:Producer) {
  const store=new MetadataStore(db);
  let staged=0,sent=0,deferred=0;
  for (let n=0;n<limit;n++) {
    const changed=await store.stage();
    if (changed===null) break;
    if (changed) staged++;
  }
  for (let n=0;n<limit;n++) {
    const job=await store.reserveDispatch();
    if (!job) break;
    try {
      await queue.send({schemaVersion:1,type:'metadata',jobId:job.id});
      sent++;
    } catch {deferred++;}
  }
  return {staged,sent,deferred};
}

function jobId(value:unknown) {
  if (!value || typeof value!=='object') return null;
  const notice=value as Partial<JobNotice>;
  return Object.keys(notice).length===3 && notice.schemaVersion===1 &&
    notice.type==='metadata' && validId(notice.jobId) ? notice.jobId : null;
}

async function inspect(id:string,source:string,read:CaptureReader) {
  const abort=new AbortController();
  let timer:ReturnType<typeof setTimeout>|undefined;
  const timeout=new Promise<Outcome>(resolve=>{
    timer=setTimeout(()=>{abort.abort();resolve({ok:false,reason:'timeout'});},10_000);
  });
  try {
    return await Promise.race([timeout,read(id,abort.signal).then(capture=>inspectCapture(source,capture,abort.signal))]);
  } catch {return {ok:false,reason:'upstream'} as const;}
  finally {clearTimeout(timer);}
}

async function handle(store:MetadataStore,body:unknown,read:CaptureReader) {
  const id=jobId(body);
  if (!id) return 0;
  const claim=await store.claim(id);
  if (!claim) return 0;
  const target=await store.target(claim);
  if (!target) {
    await store.supersede(claim);
    return 0;
  }
  const result=await inspect(id,target.source,read);
  if (result.ok) {
    await store.complete(target,result.data);
    return 0;
  }
  const transient=result.reason==='upstream' || result.reason==='timeout';
  const delay=transient && claim.attempts<maxAttempts ? 30*4**(claim.attempts-1) : 0;
  const changed=await store.fail(claim,result.reason,delay);
  return changed ? delay : 0;
}

// Per-message outcomes protect successful siblings from a failed D1 transaction.
// D1 remains responsible for recovery even if the broker exhausts its own retries.
export async function consumeMetadata(db:CoreD1,messages:readonly Message[],read:CaptureReader) {
  const store=new MetadataStore(db);
  for (const message of messages) {
    let delay:number;
    try {delay=await handle(store,message.body,read);}
    catch {delay=60;}
    if (delay) message.retry({delaySeconds:delay});
    else message.ack();
  }
}
