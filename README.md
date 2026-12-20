# parking-layout

店舗用地の駐車場レイアウトを自動で設計する Web アプリ（開発中）。

- 公開版：https://ggggg117.github.io/parking-layout/ （main を GitHub Actions でビルドして GitHub Pages に公開）
- 進み具合：M4（探索・動線の検証・車いす使用者用区画・評価・上位 3 案）と、その確認を受けた修正（一方通行の向きを網全体から決める、つながらない主車路を除いて案を残す、画面の重なりの修正）まで

本ツールの結果は参考値です。最終確認は設計者が行ってください。

## 開発

Node.js 22.12 以上が必要です。

```bash
npm ci
npm run dev                # http://localhost:5173

npm test                   # 単体テスト（Vitest）
npm run bench              # 探索の速さ（仕様 10.3：1,000㎡ で 3 秒、5,000㎡ で 10 秒以内）
npx playwright install chromium   # 初回だけ
npm run test:e2e           # E2E（開発サーバーに対して）
npm run test:e2e:preview   # E2E（ビルド結果に対して）

npm run typecheck
npm run lint
npm run format:check
```

ブランチはマイルストーンごとに切り、終わったら main へプルリクエストを作ります。
プルリクエストでは `.github/workflows/ci.yml` が型検査・lint・書式・単体テスト・ビルド・E2E を実行します。

## 文書

| ファイル                        | 内容                                                 |
| ------------------------------- | ---------------------------------------------------- |
| `docs/M0_design_review.md`      | 設計書                                               |
| `docs/DECISIONS.md`             | 決定事項の記録（設計書と食い違う場合はこちらを優先） |
| `docs/M1_report.md`             | M1 の完了報告                                        |
| `docs/M2_report.md`             | M2 の完了報告                                        |
| `docs/M3_report.md`             | M3 の完了報告                                        |
| `docs/M4_report.md`             | M4 の完了報告                                        |
| `docs/M4_orientation_report.md` | M4 の確認を受けた修正（一方通行の向き）の報告        |
| `tests/fixtures/README.md`      | 固定ケースの手計算                                   |

## 出典

背景地図は地理院タイル（国土地理院）、系番号の判定には国土地理院の逆ジオコーダを使っています。
