# SL-013 転送が成立したときの解析イベント

対象は通常の GET が最終確認を通り、302 応答を組み立てた時点。転送先での読み込み完了は意味しない。HEAD、サービスページ、エラー、確認中に競合した要求は記録しない。転送用の最終読み取りから内部 ID を取得し、Core への読み取りや書き込みは増やさない。

既定は無効。テストは合成の `ANALYTICS_ENABLED` の値が文字列 `true` で、かつ `REDIRECT_ANALYTICS` が存在するときだけデータ点の生成を試す。実際のバインディング・設定・データセットは作成していない。実環境で利用する前に環境ごとの分離、無料枠、サンプリング、保存期間、プライバシーを確認する。

## 集計用の列

[設計03](../design/03-database.md)のイベント v1 の既存列は維持し、転送先の版を double4 に追加。タイムスタンプはプロバイダー側。文字列の不明値は `unknown`。

| 列 | 意味 |
|---|---|
| index1 | リンク ID |
| blob1、blob2 | ドメイン ID、公開 URL ID。別名の集計には後者を使う |
| blob3、blob4 | 国コード、国を含む地域コード（例 JP、JP-13）。[request.cf](https://developers.cloudflare.com/workers/runtime-apis/request/#incomingrequestcfproperties) のみを利用 |
| blob5〜7 | OS、ブラウザー、端末種別。バージョンを除いた推測値 |
| blob8 | 参照元の許可ドメイン。カンマ区切りの `ANALYTICS_REFERRER_DOMAINS` に一致する最長のドメイン名だけを返す。未指定や許可外は other、欠落・不正・IP は unknown |
| blob9、blob10 | ルール ID、日次仮名 ID。今回の経路は両方とも unknown |
| blob11 | ボット分類。verified はエッジの分類あり、likely は UA による推定。unknown を人間とは断定しない |
| blob12 | 文字列の 1 |
| double1〜4 | 件数 1、処理経過ミリ秒、応答コード 302、リンク revision |

URL、slug、クエリ、IP、UA 原文、Cookie、認証情報、任意のホスト名は送らない。仮名 ID のプライバシー確認前はユニーク数を算出しない。受信したイベントの集計では [Analytics Engine のサンプリング例](https://developers.cloudflare.com/analytics/analytics-engine/get-started/) に従い `SUM(_sample_interval * double1)` を推定件数とする。欠損をゼロと同一視せず、厳密な利用制限は別の Core の記録を使う。

## 検証と残件

[公式の書き込み仕様](https://developers.cloudflare.com/analytics/analytics-engine/get-started/) に従って writeDataPoint の完了を待たず、成否不明時も再送しない。1件で index 1列、blob 12列、double 4列。ID は UUIDv7 のみで、各値は[上限](https://developers.cloudflare.com/analytics/analytics-engine/limits/)を超えないよう制約した。

Node 24.12.0、pnpm 10.34.10、メモリー SQLite、合成 Request と記録先で redirect-worker 17件成功。別名と通常の帰属、許可外の参照元、競合、権限情報の非送信、解析が無効・例外・拒否・未完了の場合の応答を確認。実 Workers のデータ配送・遅延、Analytics Engine の実測、D1 Analytics の再集計、統計 API、品質表示は未検証で #13 は継続。

## SL-011 と合わせた場合の受入

制限付きリンクでも、許可に成功して 302（GET）または 303（確認 POST）を返す場合だけ同じ形式で記録する。double3 はその応答コード。確認ページ、HEAD、重複送信、使用済みでは計上しない。確認 POST の参照元は常に unknown に固定し、Cookie、フォーム本体、確認用署名を送信しない。制限と集計の両方が既定で無効のまま、ローカル SQLite で同時確認 2 件のうち 1 件だけが計上され、別名単位の集計も保持されることを確認した。実環境での配信と遅延は未検証。

## SL-017 と合わせた場合の受入

有効な候補で転送が確定したときだけ blob9 にルールの UUIDv7 を含める。デフォルトは unknown のまま。候補名、条件、クエリ、転送先を送信しない。制限とルールの組み合わせは併用を証明するまで転送しない。初回照会後に条件が追加された場合も SQL の許可判定を通過できず、回数消費と計上のいずれも発生しないことを確認する。
