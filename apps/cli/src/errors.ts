import { AdminApiError } from '@shoug-link/admin-sdk';

const messages = {
  usage: '引数を確認してください。shoug-link --help で使い方を表示できます。',
  profile: '承認済みの Staging 用クライアント設定がありません。',
  locked: '別の CLI が資格情報を使用中です。処理の完了を待ってください。',
  store: 'OS の資格情報ストアを使用できません。',
  login: 'ログインが必要です。期限切れの場合は shoug-link logout の後、shoug-link login を実行してください。',
  corrupt: '保存済みの資格情報を解析できません。shoug-link logout で端末から削除できます。',
  session: 'ログイン済みです。切り替える場合は先に logout してください。',
  oauth: '認証サーバーの応答を確認できませんでした。',
  callback: 'ログインがキャンセルされたか、期限が切れました。',
  revoke: '端末の資格情報を削除しました。サーバー側での失効は未確認です。',
  forbidden: 'この操作の権限がありません。',
  missing: '対象が見つかりません。',
  conflict: '既に使用中の短縮名か、同じ操作 ID に別の入力が指定されました。',
  stale: 'リンクが変更されています。get で再取得してから判断してください。',
  rate: '利用制限中です。時間をおいて再試行してください。',
  transport: '通信結果を確認できませんでした。',
  response: 'API の応答を確認できませんでした。',
  clipboard: 'クリップボードを更新できませんでした。表示した短縮URLをコピーしてください。',
  file: 'QR画像を新規保存できません。保存先と既存ファイルを確認してください。',
  unexpected: '処理を完了できませんでした。',
} as const;

export type Reason = keyof typeof messages;

export class CliError extends Error {
  constructor(readonly reason: Reason) {
    super(messages[reason]);
  }
}

export function failure(error: unknown): CliError {
  if (error instanceof CliError) return error;
  if (!(error instanceof AdminApiError)) return new CliError('unexpected');
  const info = error.failure;
  switch (info.kind) {
    case 'authentication': return new CliError('login');
    case 'transport': return new CliError('transport');
    case 'invalid-input': return new CliError('usage');
    case 'invalid-response': return new CliError('response');
  }
  switch (info.status) {
    case 400: case 413: case 415: case 422: case 428: return new CliError('usage');
    case 401: return new CliError('login');
    case 403: return new CliError('forbidden');
    case 404: return new CliError('missing');
    case 409: return new CliError('conflict');
    case 412: return new CliError('stale');
    case 429: return new CliError('rate');
    default: return new CliError('response');
  }
}
