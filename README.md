# parking-layout

店舗用地の駐車場レイアウトを自動で設計する Web アプリ（開発中）。

- 公開版：https://ggggg117.github.io/parking-layout/ （main を GitHub Actions でビルドして GitHub Pages に公開）
- GAS 版：同じアプリを Google Apps Script のウェブアプリとしても開けます。貼り付け用のファイルは
  https://ggggg117.github.io/parking-layout/gas/ 、手順は `docs/GAS.md`
- 進み具合：M5（手動編集・Undo/Redo・軽自動車の区画・設定の画面・出力（DXF・PDF・PNG）・保存（JSON））まで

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
npm run build:gas          # GAS 版の貼り付け用ファイル（dist-gas/files）。docs/GAS.md
npm run test:e2e:gas       # E2E（GAS 版を、Apps Script を模したサーバーで）

npm run typecheck
npm run lint
npm run format:check
```

PDF の日本語フォントは `public/fonts` のサブセットを使います。画面や PDF に新しい文字を書いたら、
`scripts/subset_font.py` でサブセットを作り直します（手順はスクリプトの先頭。足りない文字は `tests/unit/pdfFont.test.ts` が知らせます）。

背景の地図は国土地理院のタイルです。標準地図は、地図のズーム 18 以上を最適化ベクトルタイル（試験公開。PMTiles を
`pmtiles` で読む）の線と面で描き、読めないときは画像のタイルに戻します（DECISIONS V-1〜V-7）。
そのレイヤーは `scripts/gen_gsi_vector_layers.py` で国土地理院のスタイルから作ります。

ブランチはマイルストーンごとに切り、終わったら main へプルリクエストを作ります。
プルリクエストでは `.github/workflows/ci.yml` が型検査・lint・書式・単体テスト・ビルド・E2E を実行します。

## 文書

| ファイル                        | 内容                                                 |
| ------------------------------- | ---------------------------------------------------- |
| `docs/M0_design_review.md`      | 設計書                                               |
| `docs/DECISIONS.md`             | 決定事項の記録（設計書と食い違う場合はこちらを優先） |
| `docs/GAS.md`                   | GAS 版の作り方・更新のしかた                         |
| `docs/M1_report.md`             | M1 の完了報告                                        |
| `docs/M2_report.md`             | M2 の完了報告                                        |
| `docs/M3_report.md`             | M3 の完了報告                                        |
| `docs/M4_report.md`             | M4 の完了報告                                        |
| `docs/M4_orientation_report.md` | M4 の確認を受けた修正（一方通行の向き）の報告        |
| `docs/M5_report.md`             | M5 の完了報告                                        |
| `tests/fixtures/README.md`      | 固定ケースの手計算                                   |

## 出力

右側のパネル「6. 出力・保存」から、選択中の案（手動編集を反映したもの）を出力します。

| 形式 | 内容                                                                                                                                     |
| ---- | ---------------------------------------------------------------------------------------------------------------------------------------- |
| DXF  | 単位 m、平面直角座標のまま。レイヤー SITE・BUILDING・STALL・STALL_ACC・STALL_KEI・AISLE・ARROW・DIM・TEXT。系番号は先頭のコメント（999） |
| PDF  | A3 横、縮尺 1/200・1/300・1/500（敷地が図面の枠に収まる縮尺だけ）。図枠・方位記号・スケールバー・凡例・集計表・作成日・警告の一覧        |
| PNG  | 表示中の地図（ラベルと出典を含む）                                                                                                       |
| JSON | プロジェクト全体（入力・設定・手動編集・選択中の案）。「開く」で読み込むと、案を計算し直す                                               |

## 出典

背景地図は地理院タイル（国土地理院）、系番号の判定には国土地理院の逆ジオコーダを使っています。
PDF の日本語フォントは Noto Sans JP（SIL Open Font License 1.1、`public/fonts/OFL.txt`）のサブセットです。
