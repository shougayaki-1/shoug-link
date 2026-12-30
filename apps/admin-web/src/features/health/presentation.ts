import type { HealthStatus } from '@shoug-link/admin-contract/health';

// Explain the server's recorded result, not a new health classification.
// The same HTTP response can have different recorded outcomes.
export function resultExplanation(status:HealthStatus,code:number|null):string {
  if (status==='unchecked') return '確認結果はまだありません。';
  if (status==='healthy') return '確認時点では応答を取得できました。';
  if (status==='timeout') return '制限時間内に確認を完了できませんでした。';
  if (status==='broken') return code===404 || code===410 ?
    '見つからない、または削除済みの応答が続いた結果です。' :
    '記録ではリンク切れと判定されています。';
  if (code===401 || code===403) return '転送先で閲覧が制限された応答です。リンク切れとは判断していません。';
  if (code===404 || code===410) return '見つからない、または削除済みの応答ですが、リンク切れは未確定です。';
  if (code===429) return '転送先からのアクセス制限応答です。リンク切れとは判断していません。';
  if (code!==null && code>=500) return 'エラー応答ですが、リンク切れとは判断していません。';
  if (code===null) return 'HTTPの応答コードを記録できていません。リンク切れとは判断していません。';
  return 'HTTP応答はありますが、正常かどうか判断できていません。';
}
