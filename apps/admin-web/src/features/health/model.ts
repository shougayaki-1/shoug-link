import { linkId } from '@shoug-link/admin-contract/links';
import { checkReceipt, checksPage, healthPage, healthStatus, healthSummary, type HealthStatus } from '@shoug-link/admin-contract/health';
import { webMutation } from '../links/quick-create/internal.ts';

export const labels:Record<HealthStatus,string>={
  broken:'リンク切れ',timeout:'タイムアウト',unconfirmed:'判断保留',healthy:'正常',unchecked:'未確認',
};
const auth='認証または権限を確認して、もう一度お試しください。';
const failure='確認結果を読み込めませんでした。';
export class HealthProblem extends Error {}
const json=(response:Response)=>response.headers.get('content-type')?.split(';')[0]==='application/json';
async function read(path:string,signal:AbortSignal) {
  const response=await fetch('/internal/api'+path,{credentials:'same-origin',mode:'same-origin',
    headers:{'X-Shoug-Web':'1'},cache:'no-store',redirect:'error',referrerPolicy:'no-referrer',
    signal:AbortSignal.any([signal,AbortSignal.timeout(15000)])});
  if (response.status===401 || response.status===403) throw new HealthProblem(auth);
  if (response.status===404) throw new HealthProblem('リンクが見つかりません。');
  if (response.status===503) throw new HealthProblem('リンクの状態は現在確認できません。');
  if (response.status!==200 || !json(response)) throw new HealthProblem(failure);
  return response.json();
}

export async function loadHealth(path:string,search:string,signal:AbortSignal) {
  const input=new URLSearchParams(search);
  const query=new URLSearchParams({limit:'20'});
  const cursor=input.get('cursor');
  if (cursor && cursor.length<=140 && /^[a-z0-9.-]+$/.test(cursor)) query.set('cursor',cursor);
  if (path==='/health') {
    const filter=healthStatus.safeParse(input.get('status'));
    const selected=filter.success?filter.data:null;
    if (selected) query.set('status',selected);
    const page=healthPage.parse(await read('/health/links?'+query,signal));
    return {view:'list',selected,page} as const;
  }
  const id=linkId.safeParse(/^\/links\/([^/]+)\/health$/.exec(path)?.[1]);
  if (!id.success) throw new HealthProblem('リンクが見つかりません。');
  const base='/links/'+id.data+'/health';
  const [status,history]=await Promise.all([read(base,signal),read(base+'/checks?'+query,signal)]);
  const current=healthSummary.parse(status);
  if (current.linkId!==id.data) throw new HealthProblem(failure);
  return {view:'detail',current,page:checksPage.parse(history)} as const;
}

export async function requestHealth(id:string,key:string) {
  const {sent,response}=await webMutation('/internal/api/links/'+linkId.parse(id)+'/health/check','POST',key);
  if (response.status===401 || response.status===403) throw new HealthProblem(auth);
  if (response.status===429) throw new HealthProblem('確認依頼が集中しています。1 分ほど待ってからお試しください。');
  if (response.status===409) throw new HealthProblem('確認待ち、または対象外です。表示を更新してください。');
  if (sent && response.status===202 && json(response)) {
    const receipt=checkReceipt.safeParse(await response.json());
    if (receipt.success && receipt.data.linkId===id) return;
  }
  throw new HealthProblem('受付結果を確認できません。同じ依頼でもう一度試せます。');
}
