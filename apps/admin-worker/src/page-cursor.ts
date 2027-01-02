import {linkId} from '@shoug-link/admin-contract/links';

// Shared with the existing Web keyset pagination.
export async function filterFingerprint(value:unknown) {
  const bytes=await crypto.subtle.digest('SHA-256',new TextEncoder().encode(JSON.stringify(value)));
  return Array.from(new Uint8Array(bytes),n=>n.toString(16).padStart(2,'0')).join('');
}
export type Position={value:number;id:string};
export function parsePagePosition(cursor:string|undefined,fingerprint:string):Position|undefined|null {
  if(cursor===undefined)return undefined;
  const match=/^(0|[1-9][0-9]{0,14})\.([a-f0-9-]{36})\.([a-f0-9]{64})$/.exec(cursor);
  if(!match?.[2]||!linkId.safeParse(match[2]).success||match[3]!==fingerprint||!Number.isSafeInteger(Number(match[1])))return null;
  return {value:Number(match[1]),id:match[2]};
}
export function pagePosition(position:Position,fingerprint:string) {
  if(!Number.isSafeInteger(position.value)||position.value<0||!linkId.safeParse(position.id).success)throw Error('Invalid page coordinate');
  return position.value+'.'+position.id+'.'+fingerprint;
}
