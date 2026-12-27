import type { CoreD1 } from '@shoug-link/core-db';
import { inspect, rejected, walkCapture, type Capture, type CaptureReader, type Outcome } from './capture.js';
import { HealthStore } from './health-store.js';
import { validId } from './storage.js';

export type Observation = 'healthy'|'missing'|'unconfirmed'|'timeout'|'transient';
type Sample={observation:Observation; statusCode:number|null};
type Budget={usagePercent:number; remaining:number};
type HealthNotice={schemaVersion:1;type:'health';jobId:string};
type Producer={send:(notice:HealthNotice)=>Promise<void>};
type Message={body:unknown;ack:()=>void;retry:(options:{delaySeconds:number})=>void};
const maxBytes=256*1024;

// The caller allocates a slice of the remaining account budget. Do not guess
// missing values, or consume that slice for several parallel batches.
function allowance(budget?:Budget) {
  return budget && Number.isFinite(budget.usagePercent) && budget.usagePercent>=0 &&
    budget.usagePercent<85 && Number.isSafeInteger(budget.remaining) && budget.remaining>0
    ? Math.min(5,budget.remaining) : 0;
}

function classify(response:Response):Observation {
  if (response.headers.get('cf-mitigated')?.trim().toLowerCase()==='challenge') return 'unconfirmed';
  const code=response.status;
  if (code>=200 && code<300) return 'healthy';
  if (code===404 || code===410) return 'missing';
  if (code===408) return 'timeout';
  if (code===429 || code>=500) return 'transient';
  return 'unconfirmed';
}

export function inspectHealth(source:string,capture:Capture,signal:AbortSignal):Promise<Outcome<Sample>> {
  return walkCapture<Sample>('health',source,capture,signal,async response=>{
    // Discard every byte. A misleading length or a partial body cannot prove
    // that a page is missing. Captures represent GET (not HEAD) responses.
    const length=response.headers.get('content-length');
    if (length!==null && (!/^\d+$/.test(length) || Number(length)>maxBytes)) return rejected('oversize');
    if ((response.headers.get('content-encoding')??'identity').toLowerCase()!=='identity' ||
        response.status<100 || response.status>599) return rejected('invalid-response');
    const reader=response.body?.getReader();
    let bytes=0;
    if (reader) {
      const cancel=()=>{void reader.cancel().catch(()=>{});};
      signal.addEventListener('abort',cancel,{once:true});
      try {
        for (;;) {
          const chunk=await reader.read();
          if (signal.aborted) return rejected('timeout');
          if (chunk.done) break;
          bytes+=chunk.value.byteLength;
          if (bytes>maxBytes) return rejected('oversize');
        }
      } catch {return rejected(signal.aborted?'timeout':'invalid-response');}
      finally {signal.removeEventListener('abort',cancel);cancel();}
    }
    if (length!==null && bytes!==Number(length)) return rejected('invalid-response');
    return {ok:true,data:{observation:classify(response),statusCode:response.status}};
  });
}

export async function dispatchHealth(db:CoreD1,queue:Producer,budget?:Budget) {
  const count=allowance(budget);
  const store=new HealthStore(db);
  let staged=0,sent=0,deferred=0;
  for (let i=0;i<count;i++) {
    if (!await store.stage()) break;
    staged++;
  }
  for (let i=0;i<count;i++) {
    const job=await store.reserveDispatch();
    if (!job) break;
    try {await queue.send({schemaVersion:1,type:'health',jobId:job.id});sent++;}
    catch {deferred++;}
  }
  return {staged,sent,deferred,paused:!count};
}

async function handle(store:HealthStore,body:unknown,read:CaptureReader) {
  const notice=body as Partial<HealthNotice>;
  if (!notice || Object.keys(notice).length!==3 || notice.schemaVersion!==1 ||
      notice.type!=='health' || !validId(notice.jobId)) return 0;
  const claim=await store.claim(notice.jobId);
  if (!claim) return 0;
  const target=await store.target(claim);
  if (!target) {await store.supersede(claim);return 0;}
  const result=await inspect(target.id,target.source,read,inspectHealth);
  if (result.ok) return store.record(target,result.data.observation,result.data.statusCode);
  return store.record(target,result.reason==='timeout'?'timeout':
    result.reason==='upstream'?'transient':'unconfirmed',null);
}

// Even broker retries require an explicit budget. When denied, leave the D1
// record untouched for redispatch and avoid a repeated queue delivery loop.
export async function consumeHealth(db:CoreD1,messages:readonly Message[],read:CaptureReader,budget?:Budget) {
  const store=new HealthStore(db);
  let remaining=allowance(budget);
  for (const message of messages) {
    let delay=0;
    if (remaining>0) {
      remaining--;
      try {delay=await handle(store,message.body,read);}
      catch {delay=60;}
    }
    if (delay) message.retry({delaySeconds:delay});
    else message.ack();
  }
}
