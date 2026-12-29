import {
  aliasPage, aliasReceipt, domainPage, linkId, usageView, type LinkAlias, type PublicDomain,
} from '@shoug-link/admin-contract/links';
import { webMutation } from '../quick-create/internal.ts';

export type AliasData = {domains:PublicDomain[];aliases:LinkAlias[];revision:number;etag:string};
export type AliasAction =
  | {kind:'create';domain:PublicDomain;slug:string}
  | {kind:'pause'|'resume'|'retire';alias:LinkAlias};

export const notices = {
  unavailable:'別名の管理機能を利用できません。主URLの設定は変わりません。',
  denied:'ログイン状態と操作権限を確認し、一覧を再取得してください。',
  load:'ドメインと別名を読み込めませんでした。',
  stale:'ほかの変更が保存されました。一覧を再取得してから変更内容を確認してください。',
  taken:'このURLは予約済みです。別の短縮名かドメインを選んでください。',
  limit:'別名の上限は200件です。不要な別名を削除してから追加してください。',
  exhausted:'主リンクと別名で共有する利用上限に達しています。',
  invalid:'ドメインまたは短縮名を確認してください。利用可能なドメインが変わった可能性があります。',
  wait:'操作が集中しています。時間をおいてから再試行してください。',
  unknown:'変更結果を確認できません。同じ操作を再試行するか、一覧を再取得してください。',
};

export class AliasFailure extends Error {
  readonly reason:keyof typeof notices;
  constructor(reason:keyof typeof notices) { super(notices[reason]); this.reason=reason; }
}

const json=(response:Response)=>response.headers.get('Content-Type')?.split(';')[0]?.trim()==='application/json';
const aliasPath=(id:string)=>{
  if (!linkId.safeParse(id).success) throw new AliasFailure('load');
  return '/internal/api/links/'+id+'/aliases';
};

async function read(path:string,signal:AbortSignal) {
  const response=await fetch(path,{signal,mode:'same-origin',credentials:'same-origin',
    headers:{'X-Shoug-Web':'1'},redirect:'error',cache:'no-store',referrerPolicy:'no-referrer'});
  if (response.status===401 || response.status===403) throw new AliasFailure('denied');
  if (response.status===404) throw new AliasFailure('unavailable');
  if (response.status===429) throw new AliasFailure('wait');
  if (response.status!==200 || !json(response)) throw new AliasFailure('load');
  return response;
}

export async function domains(signal:AbortSignal) {
  const result:PublicDomain[]=[];
  let cursor:string|null=null;
  do {
    const params=new URLSearchParams({limit:'200'});
    if (cursor) params.set('cursor',cursor);
    const response=await read('/internal/api/domains?'+params,signal);
    const page=domainPage.parse(await response.json());
    for (const item of page.items) {
      if (item.id<=(result.at(-1)?.id??'')) throw new AliasFailure('load');
      result.push(item);
    }
    cursor=page.nextCursor;
    if (cursor && (!page.items.length || cursor!=='domains.'+result.at(-1)?.id)) throw new AliasFailure('load');
  } while (cursor);
  return result;
}

export async function loadAliases(id:string,signal:AbortSignal):Promise<AliasData> {
  // A link can have at most 200 non-retired aliases. Never enable edits with
  // only part of a set or a revision belonging to a different parent.
  const [options,response]=await Promise.all([domains(signal),read(aliasPath(id)+'?limit=200',signal)]);
  const page=aliasPage.parse(await response.json());
  const etag=response.headers.get('ETag');
  if (page.linkId!==id || page.nextCursor!==null || etag!==`"sl-${id}-v${page.revision}"` ||
      page.items.some((item,index)=>item.deletedAt!==null || (index>0 && item.id<=page.items[index-1]!.id))) {
    throw new AliasFailure('load');
  }
  return {domains:options,aliases:page.items,revision:page.revision,etag};
}

// The list and mutation receipts already enforce the canonical short URL
// contract. Require one matching domain and reservation for a printable alias.
export function eligibleAlias(data:AliasData, selected:LinkAlias, primary:string) {
  const { id, domainId, slug, shortUrl } = selected;
  if (shortUrl === primary || !selected.enabled || selected.deletedAt !== null) return false;
  const domains = data.domains.filter(d=>d.id === domainId || shortUrl === 'https://'+d.hostname+'/'+slug);
  if (domains.length !== 1 || domains[0]!.id !== domainId ||
      shortUrl !== 'https://'+domains[0]!.hostname+'/'+slug) return false;
  const found = data.aliases.filter(a=>a.id === id || a.shortUrl === shortUrl ||
    (a.domainId === domainId && a.slug === slug));
  const alias = found[0];
  return found.length === 1 && alias?.id === id && alias.shortUrl === shortUrl &&
    alias.domainId === domainId && alias.slug === slug && alias.enabled && alias.deletedAt === null;
}

export async function confirmAliasQr(id:string, primary:string, current:AliasData, selected:LinkAlias,
  checkLimit:boolean, signal:AbortSignal) {
  const latest = await loadAliases(id, signal);
  if (current.etag !== latest.etag || current.revision !== latest.revision ||
      !eligibleAlias(latest, selected, primary)) throw new AliasFailure('stale');
  if (!checkLimit) return;
  // Consumption can change without changing the parent revision.
  const response = await read('/internal/api/links/'+id+'/usage-limit', signal);
  const usage = usageView.parse(await response.json());
  if (usage.linkId !== id || usage.revision !== latest.revision || response.headers.get('ETag') !== latest.etag) {
    throw new AliasFailure('stale');
  }
  if (usage.usageLimit && usage.usedCount >= usage.usageLimit.maxCount) throw new AliasFailure('exhausted');
}

export async function changeAlias(id:string,current:AliasData,action:AliasAction,key:string):Promise<AliasData> {
  const path=aliasPath(id)+(action.kind==='create'?'':'/'+action.alias.id);
  const method=action.kind==='create'?'POST':action.kind==='retire'?'DELETE':'PATCH';
  const body=action.kind==='create'?{domainId:action.domain.id,slug:action.slug}
    : action.kind==='retire'?undefined:{enabled:action.kind==='resume'};
  const {sent,response}=await webMutation(path,method,key,body,current.etag);
  if ([401,403].includes(response.status)) throw new AliasFailure('denied');
  if (response.status===429) throw new AliasFailure('wait');
  if (!sent) throw new AliasFailure('unknown');
  if ([404,412].includes(response.status)) throw new AliasFailure('stale');
  if (response.status===422) throw new AliasFailure('invalid');
  if (response.status===409) {
    const code=(await response.json().catch(()=>null))?.code;
    throw new AliasFailure(code==='slug_taken'?'taken':code==='alias_limit'?'limit':'stale');
  }
  if (response.status!==(method==='POST'?201:200) || !json(response)) throw new AliasFailure('unknown');
  const receipt=aliasReceipt.parse(await response.json());
  const {alias,revision}=receipt;
  const etag=response.headers.get('ETag');
  if (receipt.linkId!==id || revision!==current.revision+1 || etag!==`"sl-${id}-v${revision}"` ||
      alias.enabled!==(action.kind==='create'||action.kind==='resume') ||
      (alias.deletedAt!==null)!==(action.kind==='retire')) throw new AliasFailure('unknown');
  if (action.kind==='create') {
    if (alias.domainId!==action.domain.id || alias.shortUrl!==`https://${action.domain.hostname}/${action.slug}` ||
        current.aliases.some(entry=>entry.id===alias.id)) throw new AliasFailure('unknown');
  } else if (alias.id!==action.alias.id || alias.shortUrl!==action.alias.shortUrl ||
      alias.domainId!==action.alias.domainId) throw new AliasFailure('unknown');
  const aliases=action.kind==='create'?[alias,...current.aliases]
    : action.kind==='retire'?current.aliases.filter(item=>item.id!==alias.id)
    : current.aliases.map(item=>item.id===alias.id?alias:item);
  return {...current,aliases,revision,etag};
}
