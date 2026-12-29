import type { AnalyticsReport } from '@shoug-link/admin-contract/analytics';
import { AdminApiError, type createAdminClient } from '@shoug-link/admin-sdk';
import { primaryTerm } from './search.js';

export type Report =
  | { kind:'report'; from:string; through:string; daily:AnalyticsReport['daily'] }
  | { kind:'error'; error:string };

const changed='リンクまたは集計結果を確認できません。一覧を更新して選び直してください。';

export async function readReport(api:ReturnType<typeof createAdminClient>,id:string,shortUrl:string,now:number):Promise<Report> {
  const target=primaryTerm(shortUrl);
  if (!target || target.shortUrl!==shortUrl) return {kind:'error',error:changed};
  // Pin the seven preceding calendar dates to the action time, even if a
  // different operation in the same host finishes after midnight in Japan.
  const date=(daysAgo:number)=>new Date(now+9*3_600_000-daysAgo*86_400_000).toISOString().slice(0,10);
  const from=date(7), through=date(1);
  const {daily}=await api.getLinkAnalytics(id,target.slug,{from,through});
  return {kind:'report',from,through,daily};
}

export function reportFailure(error:unknown):Report {
  const failure=error instanceof AdminApiError ? error.failure : undefined;
  const status=failure && 'status' in failure ? failure.status : undefined;
  if (failure?.kind==='authentication' || status===401)
    return {kind:'error',error:'認証が必要です。ログアウトして再接続してください。'};
  if (status===403)
    return {kind:'error',error:'リンクと分析の両方の閲覧権限が必要です。'};
  if (status===404 || failure?.kind==='invalid-input' || failure?.kind==='invalid-response')
    return {kind:'error',error:changed};
  if (status===503)
    return {kind:'error',error:'分析は現在利用できません。設定または集計の状態を確認してください。'};
  return {kind:'error',error:'分析を読み込めません。しばらく待ってから再度お試しください。'};
}
