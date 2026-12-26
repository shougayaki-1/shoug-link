import { linkId } from '@shoug-link/admin-contract/links';
import { webhookPage, deliveryPage, webhookReceipt, deliveryReceipt, type Subscription, type Delivery } from '@shoug-link/admin-contract/webhooks';
import { webMutation } from '../links/quick-create/internal.ts';

export const eventNames:Record<Subscription|'webhook.test',string>={
  'link.created':'リンク作成','link.updated':'設定変更','link.deleted':'削除','link.expired':'期限切れ',
  'link.limit_reached':'回数上限','link.unhealthy':'リンク切れ','link.recovered':'復旧','webhook.test':'テスト',
};
export const states:Record<Delivery['status'],string>={
  queued:'配信待ち',running:'処理中',delivered:'成功',failed:'失敗',cancelled:'キャンセル済み',
};
export const failures:Record<NonNullable<Delivery['lastError']>,string>={
  timeout:'タイムアウト',upstream:'一時的な通信エラー',rejected:'受信側の拒否',redirect:'リダイレクトは許可されていません',
  oversize:'応答サイズ超過','invalid-response':'応答を確認できません','lease-expired':'試行の有効期限切れ',configuration:'設定を再確認してください',
};
export const root='/integrations/webhooks';
export type Change={
  method:'POST'|'PATCH'|'DELETE';path:string;body?:object;etag?:string;message:string;
  hookId?:string;deliveryId?:string;
};
export class HookProblem extends Error {
  constructor(text:string,readonly retrySame=false) {super(text);}
}
const auth='認証または Webhook の管理権限を確認してください。';
const unavailable='Webhook の設定は現在利用できません。';
const json=(response:Response)=>response.headers.get('content-type')?.split(';')[0]==='application/json';

async function read(path:string,cursor:string|null,signal:AbortSignal) {
  const query=new URLSearchParams({limit:'20'});
  if (cursor && cursor.length<=140 && /^[a-z0-9.-]+$/.test(cursor)) query.set('cursor',cursor);
  const response=await fetch('/internal/api'+path+'?'+query,{
    credentials:'same-origin',mode:'same-origin',redirect:'error',cache:'no-store',referrerPolicy:'no-referrer',
    headers:{'X-Shoug-Web':'1'},signal:AbortSignal.any([signal,AbortSignal.timeout(15000)]),
  });
  if (response.status===401 || response.status===403) throw new HookProblem(auth);
  if (response.status===503) throw new HookProblem(unavailable);
  if (response.status!==200 || !json(response)) throw new HookProblem('設定を読み込めませんでした。');
  return response.json();
}

export async function load(search:string,signal:AbortSignal) {
  const params=new URLSearchParams(search);
  const hooks=webhookPage.parse(await read('/webhooks',params.get('cursor'),signal));
  if (params.has('hook')) {
    const id=linkId.safeParse(params.get('hook'));
    const hook=hooks.items.find(h=>h.id===id.data);
    if (!hook) throw new HookProblem('対象の設定が見つかりません。一覧から再度選んでください。');
    const history=deliveryPage.parse(await read('/webhooks/'+hook.id+'/deliveries',params.get('before'),signal));
    if (history.items.some(row=>row.webhookId!==hook.id)) throw new HookProblem('配信履歴を確認できませんでした。');
    return {kind:'history',hook,history} as const;
  }
  return {kind:'list',hooks} as const;
}

export async function apply(change:Change,key:string) {
  const {sent,response}=await webMutation('/internal/api'+change.path,change.method,key,change.body,change.etag);
  if (!sent) throw new HookProblem(response.status===401||response.status===403?auth:unavailable,true);
  if (response.status===429) throw new HookProblem('テスト依頼の上限です。1 分ほど待ってからお試しください。');
  if (response.status===412 || response.status===409) throw new HookProblem('設定または配信状態が変わりました。表示を更新してください。');
  if (response.status===422) throw new HookProblem('送信先・購読内容・署名鍵を確認してください。');
  if (response.status===401 || response.status===403) throw new HookProblem(auth,true);
  if (!json(response)) throw Error('unknown');
  if (change.deliveryId || change.path.endsWith('/test')) {
    const result=deliveryReceipt.safeParse(await response.json());
    if (response.status===202 && result.success && result.data.webhookId===change.hookId &&
        (!change.deliveryId || result.data.deliveryId===change.deliveryId)) return;
  } else {
    const result=webhookReceipt.safeParse(await response.json());
    if (response.status===(change.path==='/webhooks'?201:200) && result.success &&
        (!change.hookId || result.data.id===change.hookId)) return;
  }
  throw Error('unknown');
}
