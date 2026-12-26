import { inspectOutboundChain } from '@shoug-link/outbound-policy';
import { webhookEvent, type WebhookEvent } from '@shoug-link/admin-contract/webhooks';
import { linkId } from '@shoug-link/admin-contract/links';
export { subscription, webhookEvent, type WebhookEvent, type Subscription, type DeliveryFailure } from '@shoug-link/admin-contract/webhooks';

export type WebhookKeys={active:number;versions:Readonly<Record<number,string>>};
export type WebhookConfig={keys:WebhookKeys;protectedHosts:readonly string[]};
export type Sealed={
  id:string;host:string;generation:number;keyVersion:number;nonce:string;ciphertext:string;
};
export type Packet={body:string;headers:{
  'Content-Type':'application/json';
  'X-Shoug-Link-Event':WebhookEvent['event'];
  'X-Shoug-Link-Delivery':string;
  'X-Shoug-Link-Timestamp':string;
  'X-Shoug-Link-Signature':string;
}};
const utf8=new TextEncoder();
const hex=(bytes:Uint8Array)=>Array.from(bytes,byte=>byte.toString(16).padStart(2,'0')).join('');
const secret=(value:unknown):value is string=>typeof value==='string' && /^[a-f0-9]{64}$/.test(value);
const positive=(value:number)=>Number.isSafeInteger(value) && value>0;
function decode(value:string) {
  if (!/^(?:[a-f0-9]{2})+$/.test(value)) throw Error('invalid-encoding');
  return Uint8Array.from(value.match(/../g)!,s=>parseInt(s,16));
}
function requireKey(keys:WebhookKeys,version:number) {
  const key=keys.versions[version];
  if (!positive(version) || !Object.hasOwn(keys.versions,version) || !secret(key)) throw Error('keys-unavailable');
  return key;
}
export function configured(config?:WebhookConfig):config is WebhookConfig {
  if (!config) return false;
  try {
    requireKey(config.keys,config.keys.active);
    return config.protectedHosts.length>0 && config.protectedHosts.every(host=>
      /^[a-z0-9](?:[a-z0-9.-]*[a-z0-9])?$/.test(host));
  } catch {return false;}
}

// This only validates an endpoint in an offline fixture. Even a matching URL
// never authorizes a network request or the use of a redirect.
export function endpointHost(endpoint:string,config:WebhookConfig) {
  if (!configured(config) || typeof endpoint!=='string' || endpoint.length>2048 ||
      !endpoint.startsWith('https://') || endpoint.includes('#') ||
      inspectOutboundChain('webhook',endpoint,[],config.protectedHosts).status==='blocked') return null;
  return new URL(endpoint).hostname;
}

function parameters({id,host,generation,keyVersion,nonce}:Omit<Sealed,'ciphertext'>) {
  if (!linkId.safeParse(id).success || !positive(generation) || !positive(keyVersion) ||
      typeof nonce!=='string' || nonce.length!==24) throw Error('invalid-envelope');
  return {name:'AES-GCM',iv:decode(nonce),tagLength:128,
    additionalData:utf8.encode(JSON.stringify(['shoug-link/webhook/v1',id,host,generation,keyVersion]))};
}

export async function seal(config:WebhookConfig,id:string,generation:number,endpoint:string,signingSecret:string):Promise<Sealed> {
  const host=endpointHost(endpoint,config);
  if (!host || !secret(signingSecret)) throw Error('invalid-settings');
  const keyVersion=config.keys.active;
  const key=await crypto.subtle.importKey('raw',decode(requireKey(config.keys,keyVersion)),'AES-GCM',false,['encrypt']);
  const identity={id,host,generation,keyVersion,nonce:hex(crypto.getRandomValues(new Uint8Array(12)))};
  const bytes=utf8.encode(JSON.stringify([endpoint,signingSecret]));
  const ciphertext=await crypto.subtle.encrypt(parameters(identity),key,bytes);
  return {...identity,ciphertext:hex(new Uint8Array(ciphertext))};
}

async function open(config:WebhookConfig,sealed:Sealed) {
  const master=requireKey(config.keys,sealed.keyVersion);
  if (!configured(config) || typeof sealed.ciphertext!=='string' || sealed.ciphertext.length>18000)
    throw Error('invalid-settings');
  const key=await crypto.subtle.importKey('raw',decode(master),'AES-GCM',false,['decrypt']);
  const data=await crypto.subtle.decrypt(parameters(sealed),key,decode(sealed.ciphertext));
  const result=JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(data)) as unknown;
  if (!Array.isArray(result) || result.length!==2 || !secret(result[1]) ||
      endpointHost(result[0],config)!==sealed.host) throw Error('invalid-settings');
  return {endpoint:result[0] as string,signingSecret:result[1]};
}

// Rotation changes the HMAC key. Rewrapping only replaces the AES key.
export async function rotate(config:WebhookConfig,previous:Sealed,nextSecret:string) {
  const {endpoint,signingSecret}=await open(config,previous);
  if (!secret(nextSecret) || nextSecret===signingSecret) throw Error('invalid-rotation');
  return seal(config,previous.id,previous.generation+1,endpoint,nextSecret);
}
export async function rewrap(config:WebhookConfig,previous:Sealed) {
  const {endpoint,signingSecret}=await open(config,previous);
  return seal(config,previous.id,previous.generation,endpoint,signingSecret);
}

function hmac(signingSecret:string,usage:'sign'|'verify') {
  if (!secret(signingSecret)) throw Error('invalid-key');
  return crypto.subtle.importKey('raw',decode(signingSecret),{name:'HMAC',hash:'SHA-256'},false,[usage]);
}
function signedBytes(timestamp:string,body:Uint8Array) {
  const prefix=utf8.encode(timestamp+'.');
  const bytes=new Uint8Array(prefix.length+body.length);
  bytes.set(prefix);
  bytes.set(body,prefix.length);
  return bytes;
}

// Neither endpoint nor key is exported to the simulated response reader.
export async function packet(config:WebhookConfig,sealed:Sealed,input:WebhookEvent):Promise<Packet> {
  const {signingSecret}=await open(config,sealed);
  const key=await hmac(signingSecret,'sign');
  const event=webhookEvent.parse(input);
  const body=JSON.stringify(event);
  const timestamp=String(Math.floor(Date.now()/1000));
  const signature=await crypto.subtle.sign('HMAC',key,signedBytes(timestamp,utf8.encode(body)));
  return {body,headers:{'Content-Type':'application/json','X-Shoug-Link-Event':event.event,
    'X-Shoug-Link-Delivery':event.deliveryId,'X-Shoug-Link-Timestamp':timestamp,
    'X-Shoug-Link-Signature':'v1='+hex(new Uint8Array(signature))}};
}

// Reference receiver: authenticate the exact bytes *before* decoding JSON.
// The receiving application must atomically deduplicate eventId with its work.
export async function verifyWebhook(signingSecret:string,headers:Headers,raw:Uint8Array):Promise<WebhookEvent|null> {
  const timestamp=headers.get('X-Shoug-Link-Timestamp')??'';
  const signature=headers.get('X-Shoug-Link-Signature')??'';
  if (!/^\d{10}$/.test(timestamp) || Math.abs(Math.floor(Date.now()/1000)-Number(timestamp))>300 ||
      !/^v1=[a-f0-9]{64}$/.test(signature) || raw.length>65536) return null;
  const body=Uint8Array.from(raw);
  const event=headers.get('X-Shoug-Link-Event'),deliveryId=headers.get('X-Shoug-Link-Delivery');
  try {
    const key=await hmac(signingSecret,'verify');
    if (!await crypto.subtle.verify('HMAC',key,decode(signature.slice(3)),signedBytes(timestamp,body))) return null;
    const parsed=webhookEvent.parse(JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(body)));
    return parsed.event===event && parsed.deliveryId===deliveryId ? parsed : null;
  } catch {return null;}
}
