# SL-003: MacのローカルD1で再検証

[SQLite先行PoC](./README.md)の同じ `schema.sql` と `grant.sql` を、Wranglerが既に同梱するMiniflare／workerdで実行する。Cloudflare上のD1ではなく、その**ローカルエミュレーター**の検証。

## 再現

Macの隔離作業環境で、リポジトリのルートから次を実行する。

```sh
/bin/sh docs/poc/sl-003/local-d1.sh
```

- 実測環境: Mac M4・arm64、Node v24.12.0、Wrangler 4.63.0、同梱Miniflare 4.20260205.0。既に入っている `node` と `wrangler` を参照する。最初のNode起動から隔離下に置く。インストール、ログイン、デプロイはしない。
- macOSの `sandbox-exec` が必要。外部ネットワークを拒否してループバックだけ許可し、書き込み先は新規一時ディレクトリ限定。元のHOMEのファイル内容を原則拒否し、既存ランタイムの読み込みとパス解決のメタデータだけ許可する。環境変数は空から設定し、HOME・キャッシュ・設定も試験用に分離する。レポート対象のDB IDはローカル用の架空値。
- Wranglerは常に `--local`。Miniflareは `cf: false`、外部バインディングなし。作成物は終了時に試験専用ディレクトリのみ削除。ループバックが制限された環境で実行できない場合、クラウド実行や隔離なしで代替しない。
- 1つ目のJSONはD1バインディングによる合成100並行試験、2つ目はWranglerのSQL復元照合。GitHub Actionsやリリースには接続していない。

## 実測（2026-12-19 JST、ローカル）

| 項目 | 結果 |
|---|---|
| 合成seed | 10,000リンク、36.33ms、ローカル論理DB 1,900,544 B。seed時のローカルD1メタ値は80,008行書込み（インデックス含む） |
| 一意性と更新 | 有効／墓標のslug重複で `D1Database.batch()` が失敗し、先行するリンク作成もロールバック。更新0件で履歴・イベントが増えず、ローカルメタ値1行読込み／0行書込み |
| 消費枠100並行 | 正確に10成功、90非消費、エラー0、最終値10。壁時計178.41ms。全試行のローカルメタ値230行読込み／10行書込み |
| 参照 | キー指定の取得はローカルメタ値3行読込み／0行書込み |
| 復元 | `wrangler d1 export --local` → 別ディレクトリの新規ローカルDBへ `d1 execute --local --file` → 再出力。2,176,391 BのSQLがバイト単位で一致。予約10,000件・墓標・消費数10・該当リンクの履歴2とイベント1を照合 |

上表は初回合格試行の値。再現性確認でも100並行10成功／90非消費、同サイズ・同内容のSQLと復元値を確認した。ミリ秒数はこの端末での計測で、ホストされたWorkerのCPU時間、実サービスの応答時間・過負荷、D1の本番請求額、アカウントの残り枠ではない。合成seedだけでもローカルで8万行相当になったため、将来のホスト検証で無料の日次書き込み枠を実アカウント使用量と照合してから負荷試験を行う。

ホストされたD1の行数や待ち時間、Time Travel、外部証跡との復旧照合、RPO/RTOは未確認。データを戻せたことだけで運用復旧としない。既存の[#3](https://github.com/shougayaki-1/shoug-link/issues/3)で範囲を分ける。[D1のローカル開発](https://developers.cloudflare.com/d1/best-practices/local-development/)／[Usageと料金](https://developers.cloudflare.com/d1/platform/pricing/)／[Time Travel](https://developers.cloudflare.com/d1/reference/time-travel/)。

