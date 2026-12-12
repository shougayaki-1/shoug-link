# Detailed design baseline (2026-12-12)
このディレクトリは全8フェーズの会話で承認された内容を、実装エージェントが会話なしで参照できるよう再構成したもの。会話の逐語録ではない。公開用に個人情報・実データを除去している。

## 正本と優先順位
1. MASTER_SPEC.md の確定要件と改訂済み ADR_INDEX.md（後の改訂が旧案に優先）。
2. 本ディレクトリの詳細設計（確定仕様・初期案・PoC条件を区別）。
3. IMPLEMENTATION_PLAN.md と既存 GitHub Issues（スコープ・依存関係・成果）。
4. 実装コード、OpenAPI、SQL migration、テスト。これらが上記と矛盾する場合は黙って仕様を変更しない。

未確定値は合理的な初期案として扱い、実測で調整する。安全・プライバシー・費用・権限の変更はAGENTS.mdの承認ルールに従う。APIライブラリのバージョンやクラウド制限は実装時に公式情報を確認。各Issueの着手時に関連資料を読む。検証結果は docs/verification/ に証拠・条件・未検証事項を記録し、重要な方針変更だけ docs/adr/ に追加する。新しいADRは番号を重複させず、置換元を明記する。

| 文書 | 主な対応 |
|---|---|
| [01-requirements.md](01-requirements.md) | FR-01〜16、全Issue |
| [02-architecture.md](02-architecture.md) | #2–8, #13, #15, #21, #23 |
| [03-database.md](03-database.md) | #3–4, #9–13, #15–24 |
| [04-api-security.md](04-api-security.md) | #2, #5–6, #11, #15, #18, #20, #23–24 |
| [05-ui-ux.md](05-ui-ux.md) | #7, #9–14, #17, #19–21, #24 |
| [06-integrations.md](06-integrations.md) | #22–27 |
| [07-delivery-operations.md](07-delivery-operations.md) | #1–3, #8, #21, #28 |
| [08-decisions-and-open-items.md](08-decisions-and-open-items.md) | 全Issue、設計変更の根拠と未検証事項 |

既存28件を再作成しない。設計に疑問がある場合は上記を参照し、それでも重要な不明点があれば理由と選択肢を示す。通常判断は自律的に進める。実装結果を根拠に設計を改善し、同じ情報を複数箇所に不必要に複製しない。
