import type { CoreD1 } from '@shoug-link/core-db';
import { configured, packet, type Packet, type WebhookConfig, type WebhookEvent, type DeliveryFailure } from '@shoug-link/webhooks';
import { now, validId } from './storage.js';
import { WebhookStore, type Lease } from './webhook-store.js';

type Options={config:WebhookConfig;usagePercent:number;remaining:number};
type Notice={schemaVersion:1;type:'webhook';deliveryId:string};
type Message={body:unknown;ack:()=>void;retry:(options:{delaySeconds:number})=>void};
type Simulate=(request:Packet,signal:AbortSignal)=>Promise<Response>;
type Outcome={error:DeliveryFailure|null;status:number|null};
const failure=(error:DeliveryFailure,status:number|null=null):Outcome=>({error,status});
const limit=64*1024;
function allowance(options?:Options) {
  return options && configured(options.config) && Number.isFinite(options.usagePercent) &&
    options.usagePercent>=0 && options.usagePercent<95 && Number.isSafeInteger(options.remaining) && options.remaining>0
    ? Math.min(5,options.remaining) : 0;
}

export async function dispatchWebhooks(db:CoreD1,queue:{send:(notice:Notice)=>Promise<void>},options?:Options) {
  const count=allowance(options);
  let staged=0,sent=0,deferred=0;
  if (!count || !options) return {staged,sent,deferred,paused:true};
  const store=new WebhookStore(db,options.config.keys);
  for (let i=0;i<count;i++) {
    const value=await store.stage();
    if (value===null) break;
    if (value) staged++;
  }
  for (let i=0;i<count;i++) {
    const item=await store.reserve();
    if (!item) break;
    try {await queue.send({schemaVersion:1,type:'webhook',deliveryId:item.id});sent++;}
    catch {deferred++;}
  }
  return {staged,sent,deferred,paused:false};
}

async function inspect(response:Response,signal:AbortSignal):Promise<Outcome> {
  const reader=response.body?.getReader();
  const cancel=()=>{void reader?.cancel().catch(()=>{});};
  signal.addEventListener('abort',cancel,{once:true});
  try {
    if (signal.aborted) return failure('timeout');
    const status=response.status;
    if (response.redirected || (status>=300 && status<400)) return failure('redirect',status);
    const length=response.headers.get('content-length');
    if (length!==null && (!/^\d+$/.test(length) || Number(length)>limit)) return failure('oversize',status);
    if (status<100 || status>599 || (response.headers.get('content-encoding')??'identity').toLowerCase()!=='identity')
      return failure('invalid-response');
    let size=0;
    while (reader) {
      const chunk=await reader.read();
      if (signal.aborted) return failure('timeout');
      if (chunk.done) break;
      size+=chunk.value.byteLength;
      if (size>limit) return failure('oversize',status);
    }
    if (length!==null && Number(length)!==size) return failure('invalid-response',status);
    if (status>=200 && status<300) return {error:null,status};
    return failure(status===408?'timeout':status===429||status>=500?'upstream':'rejected',status);
  } finally {signal.removeEventListener('abort',cancel);cancel();}
}

async function simulatePacket(input:Packet,simulate:Simulate) {
  const controller=new AbortController();
  let timer:ReturnType<typeof setTimeout>|undefined;
  const timeout=new Promise<Outcome>(resolve=>{
    timer=setTimeout(()=>{controller.abort();resolve(failure('timeout'));},10_000);
  });
  try {
    return await Promise.race([timeout,simulate(input,controller.signal).then(response=>inspect(response,controller.signal))]);
  } catch {return failure('upstream');}
  finally {clearTimeout(timer);}
}

function content(job:Lease):WebhookEvent {
  const common={schemaVersion:1 as const,eventId:job.eventId,deliveryId:job.deliveryId,
    occurredAt:new Date(job.occurredAt).toISOString()};
  if (job.event==='webhook.test') return {...common,event:job.event};
  if (!job.linkId || !job.linkRevision) throw Error('invalid-event');
  return {...common,event:job.event,linkId:job.linkId,revision:job.linkRevision};
}

async function handle(store:WebhookStore,body:unknown,config:WebhookConfig,simulate:Simulate) {
  const notice=body as Partial<Notice>;
  if (!notice || Object.keys(notice).length!==3 || notice.schemaVersion!==1 ||
      notice.type!=='webhook' || !validId(notice.deliveryId)) return 0;
  const job=await store.claim(notice.deliveryId);
  if (!job) return 0;
  let request:Packet;
  try {request=await packet(config,job,content(job));}
  catch {return store.finish(job,'configuration',null);}
  // A revoked permission, changed subscription, rotation or lost lease
  // between decryption and hand-off must block even the simulation.
  if (!await store.current(job)) {await store.defer(job);return 0;}
  const {error,status}=await simulatePacket(request,simulate);
  return store.finish(job,error,status);
}

// No HTTP client, Worker handler, endpoint or deployment binding. Simulations
// receive only the allowlisted packet and may return synthetic responses.
export async function consumeWebhooks(db:CoreD1,messages:readonly Message[],simulate:Simulate,options?:Options) {
  let remaining=allowance(options);
  const store=options && remaining ? new WebhookStore(db,options.config.keys) : null;
  for (const message of messages) {
    let delay=0;
    if (options && store && remaining>0) {
      remaining--;
      try {delay=await handle(store,message.body,options.config,simulate);}
      catch {delay=60;}
    }
    if (delay) message.retry({delaySeconds:delay});
    else message.ack();
  }
}

export async function pruneWebhookHistory(db:CoreD1) {
  const [result]=await db.batch([db.prepare(`DELETE FROM webhook_deliveries WHERE id IN
    (SELECT id FROM webhook_deliveries WHERE status IN ('delivered','cancelled') AND updated_at<${now}-2592000000
      ORDER BY updated_at,id LIMIT 100)`)]);
  if (!result?.success) throw Error('webhook-retention');
  return result.meta.changes;
}
