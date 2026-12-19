# M0 設計レビュー：店舗用地の駐車場レイアウト自動設計

- 作成日：2026-12-19
- 状態：**承認済み（2026-12-19）**。回答の内容は `docs/DECISIONS.md` に記録し、そちらを正とします。
  この文書の §9 の推奨案と DECISIONS.md が食い違う場合は、DECISIONS.md を優先します。

---

## 0. サマリー

1. 指定の技術スタックと構成で実装できます。ライブラリはすべて npm 上に実在し、組み合わせの互換性も確認しました（§1）。
2. ただし、**実装を左右する仕様の欠落・矛盾が 13 件**あります（§9 の Q1〜Q13）。いちばん大きいのは Q1 です。
   仕様には「車路どうしをつなぐ横断車路」を作る手順がありません。7.5 のコネクタは「出入口 → 最寄りの車路」なので、車路が 2 本以上ある案では、最寄り以外の車路がすべて「到達不可」として削除されてしまいます。
3. 法規の数値は、作業環境から e-Gov（laws.e-gov.go.jp）に接続できず、**原典と照合できませんでした**。数値はすべて `// TODO: 要原典確認` 扱いです（§10）。記憶にもとづく範囲で、仕様の数値と食い違う可能性があるものを Q9〜Q12 に挙げました。
4. バージョン：React は仕様どおり **18.3.1** に固定します（npm の最新は 19）。TypeScript は、typescript-eslint の対応範囲（6.1 未満）に合わせて **6.0 系**にします（最新は 7.1）。Playwright は、作業環境にプリインストールされたブラウザに合わせて **1.63.0** にします。

---

## 1. 技術スタック（バージョンを固定）

| 用途 | パッケージ | 固定するバージョン | 備考 |
|---|---|---|---|
| UI | react / react-dom | 18.3.1 | 仕様どおり 18 系（最新は 19.3） |
| ビルド | vite / @vitejs/plugin-react | 8.4 / 6.3 | |
| 言語 | typescript | 6.0.x | 7.x は typescript-eslint 8.76 の対応範囲（>=4.8.4 <6.1.0）の外 |
| 地図 | maplibre-gl | 6.23 | |
| 作図 | terra-draw / terra-draw-maplibre-gl-adapter | 1.41 / 1.5 | アダプタの peer は maplibre-gl >=4 なので問題なし |
| 座標変換 | proj4 | 2.23 | |
| 幾何 | clipper2-js | 1.2.4 | 2024-01 以降は更新なし。ESM のみ。64bit 整数を Number で扱う（§8 R4） |
| 補助 | @turf/area, @turf/centroid など | 7.5 | `@turf/turf` を丸ごとは入れず、必要なモジュールだけ入れてバンドルを軽くする |
| 状態 | zustand / immer | 5.1 / 11.2 | |
| 並列 | comlink | 4.4.2 | |
| 出力 | dxf-writer / jspdf | 1.18.4 / 4.2 | dxf-writer は 2023-06 以降更新なし。DIMENSION エンティティと 999 コメントに非対応（§8 R9） |
| テスト | vitest / fast-check / @playwright/test | 5.1 / 5.0 / 1.63.0 | |
| 品質 | eslint / typescript-eslint / prettier | 9 系 / 8.76 / 3 系 | `@typescript-eslint/no-explicit-any: error` |

### 追加を提案するもの（理由は 1 行ずつ）

- `@vitejs/plugin-react`：Vite で React の JSX 変換とホットリロードを使うため（Vite の標準構成）。
- `eslint-plugin-react-hooks`：フックの依存配列の誤りを検出するため。
- `tsx`（開発用）：`npm run bench` を Node 上で TypeScript のまま実行するため。
- フォント **Noto Sans JP**（SIL OFL 1.1、アセットとして同梱）：jsPDF の標準フォントは日本語を出せないため。PDF を出力するときだけ遅延読み込みする（§8 R8）。
- **pyproj**（開発時に使うツールのみ。アプリには入れない）：座標変換の参照値を、proj4js とは独立した実装（PROJ）で作り、テストの期待値にするため。楕円体上の面積の参照値も pyproj の `Geod` で作れる。

---

## 2. ディレクトリ構成

仕様の構成を基本にしています。`(新規)` を付けたものが追加分です。

```
parking-layout/
  src/
    config/
      standards.ts          # 基準値（出典コメント・TODO 付き）
      scoring.ts            # (新規) 評価関数の重み・許容幅。法規ではないので standards と分ける
    geo/
      projection.ts         # WGS84 ⇔ 平面直角座標、系番号の判定、都道府県→系の対応表
      hokkaidoZones.ts      # (新規) 北海道の市町村コード→系番号（XI/XII/XIII）のデータ。projection.ts から読み込む
      polygon.ts            # clipper2 のラッパー（mm 整数化、ローカル原点）
      vec.ts                # (新規) ベクトル演算と許容誤差の定数（EPS_M など）
    domain/
      types.ts              # 仕様 §3 の型（変更点は §3）
      project.ts            # (新規) Project・Settings・ManualEdits の型、スキーマのバージョン、移行処理
    layout/
      buildable.ts
      stallGeometry.ts
      modules.ts
      packer.ts
      search.ts             # 探索の「計画」を作る純粋関数（候補の生成、絞り込み、上位3案の選択）
      circulation.ts        # コネクタの経路探索もここに置く
      accessible.ts
      scoring.ts
      pipeline.ts           # (新規) 1候補の完全評価（配置→動線→車いす→評価）。Worker とベンチの両方から使う
      worker.ts             # Worker のエントリ（Comlink で expose するだけ）
    compute/
      searchClient.ts       # (新規) メインスレッド側の Worker プール、バッチ配布、キャンセル、途中経過
    export/
      dxf.ts
      pdf.ts
      json.ts               # (新規) プロジェクトの保存・復元とスキーマの移行
      png.ts                # (新規) 地図のスクリーンショット
    store/
      projectStore.ts       # 入力・設定・手動編集（Undo/Redo の対象）
      resultStore.ts        # 計算結果と計算の状態（Undo/Redo の対象外）
    ui/
      MapView.tsx, DrawLayer.ts, SitePanel.tsx, BuildingPanel.tsx, EntrancePanel.tsx,
      PlanCards.tsx, MetricsTable.tsx, WarningsPanel.tsx, SettingsDialog.tsx,
      ExportPanel.tsx, Disclaimer.tsx …
  tests/
    fixtures/sites/*.json
    fixtures/README.md        # 手計算の過程
    fixtures/projection_ref.json  # (新規) pyproj で作った座標変換の参照値
    unit/*.test.ts
    property/*.test.ts
    e2e/*.spec.ts
  bench/bench.ts              # npm run bench
  scripts/gen_projection_ref.py  # (新規) 参照値の生成スクリプト（開発用）
```

方針：`layout/` と `geo/` には React、DOM、Worker への依存を一切持たせません（仕様 12 章）。Worker との通信は `compute/` に閉じ込めます。ベンチとテストは `layout/pipeline.ts` を同期で直接呼びます。

---

## 3. ドメイン型

### 3.1 仕様の型からの変更点（理由つき）

| # | 対象 | 変更 | 理由 |
|---|---|---|---|
| T1 | `Vec2` | 意味を定義：**x = 東方向、y = 北方向**（測量の X/Y とは逆） | 反時計回り（CCW）の判定と、CAD での見た目（x 右、y 上）をそろえるため。測量の慣例では X が北。§9 Q13 で DXF 側の扱いを確認 |
| T2 | `Ring` | 外周は CCW、**穴（holes）は CW** と定義 | clipper2 の NonZero 規則と面積の符号を一致させるため。入力時に向きを正規化する |
| T3 | `Site.epsgZone` | 名前は変えず、**値は系番号 1〜19**、EPSG = 6668 + 系番号 と定義 | 名前と中身（系番号）のずれを、ドキュメントとヘルパー関数で吸収する |
| T4 | 除外エリア | `Exclusion { id; polygon: Ring }` を追加し、`Project.exclusions` に持つ | 7.1 と M2 に「除外エリア」があるのに、型に置き場所がない |
| T5 | `Project` | 新設（下記） | 入力・設定・手動編集・選択中の案を 1 つにまとめ、JSON 保存のスキーマにするため |
| T6 | 建物 | `Project.building: Building \| null` | rect_30x50 は「建物なし」 |
| T7 | `Building` の向き | 定義：`widthM` はローカル x 方向、`depthM` はローカル y 方向。`rotationDeg` は東から反時計回り。front = ローカル +y 側、back = −y、right = +x、left = −x（**建物の内側から正面を見たときの左右**）。入口は entranceSide の辺の中点 | 仕様に軸の定義がないため |
| T8 | `Stall` | `rowId: string` を追加 | 7.6 の「隣を詰める」と 7.7 の「列の長さのばらつき」に、列の単位が必要 |
| T9 | `Aisle` | `kind: 'main' \| 'cross' \| 'connector'` を追加 | 横断車路（Q1）とコネクタを区別し、描画・検証・DXF で使い分けるため |
| T10 | `LayoutResult` | `id`、`stallAngleDeg`、`crossAisleMode`、`turnarounds: Ring[]`、`cornerCuts: Ring[]`、`scoreVector: number[]` を追加。`score` は表示用の数値として残す | 駐車角度は案ごとに 1 つ。辞書式の比較は 1 つの数値では表せない（Q6） |
| T11 | `Warning` | 定義を追加（下記） | 仕様では未定義 |
| T12 | `Metrics` | 各項目の定義を明文化（Q8 で確認） | `parkingAreaM2`、`m2PerStall`、`coverageRatio` の分母・分子があいまい |

### 3.2 追加・確定する型

```ts
// domain/project.ts
export const SCHEMA_VERSION = 1;

interface Project {
  schemaVersion: number;
  site: Site;
  building: Building | null;
  entrances: Entrance[];
  exclusions: Exclusion[];
  settings: Settings;            // STANDARDS を上書きする値と探索の設定
  edits: ManualEdits;
  selectedPlanId: string | null;
}

interface Settings {
  standards: DeepPartial<Standards>;     // 差分だけを持つ。既定値は config/standards.ts
  scoring: DeepPartial<ScoringConfig>;
  stallAngles: Array<90 | 60 | 45>;      // 探索する駐車角度
  pdfScale: 200 | 300 | 500;
}

interface ManualEdits {                   // Q2 の回答で確定
  lockedStalls: Stall[];                  // 再計算でもそのまま残す
  deletedFootprints: Ring[];              // 削除した区画の跡（区画を置かない場所）
}

type WarningCode =
  | 'AISLE_BELOW_LEGAL_MIN' | 'CONNECTOR_NARROWED' | 'ENTRANCE_NARROWED'
  | 'UNREACHABLE_REMOVED' | 'ISLAND_UNREACHABLE' | 'PARKING_ACT_NOTICE'
  | 'ENTRANCE_NEAR_CORNER' | 'DEAD_END_FIXED' | 'TURNING_CUT'
  | 'ACCESSIBLE_SHORTFALL' | 'LOCKED_STALL_ORPHAN' | 'ONE_WAY_UNSOLVABLE'
  | 'ZONE_AUTO_FALLBACK' | 'PDF_SCALE_NOT_FIT';

interface Warning {
  code: WarningCode;
  severity: 'info' | 'warn' | 'error';
  message: string;          // 表示用の日本語
  targetIds?: string[];     // 地図上で強調する区画・車路
}

interface CandidateParams {
  axisDeg: number;          // 0 <= axisDeg < 180
  offsetM: number;
  stallAngleDeg: 90 | 60 | 45;
  crossAisleMode: 'none' | 'start' | 'end' | 'both';   // Q1
}
```

---

## 4. 座標系

### 4.1 3 つの座標フレーム

| フレーム | 単位 | 用途 |
|---|---|---|
| WGS84（経緯度） | 度 | 地図表示と Terra Draw との受け渡しだけ |
| 平面直角座標（JGD2011、系 1〜19） | m | **保存する座標の正（source of truth）**。DXF もこの座標で出力する |
| ローカル座標 | m → mm 整数 | 平面直角座標から敷地のローカル原点 O（敷地の外接矩形の左下を 1m 単位に丸めた点）を引いたもの。clipper2 に渡すときは ×1000 して整数に丸める |

- ローカル原点を引く理由：平面直角座標は原点から数百 km 離れることがあり、mm 単位にすると 3×10⁸ 程度になります。clipper2-js は 64bit 整数を JavaScript の Number で扱っているため、外積などの積が 2⁵³ を超えると精度が落ちます。簡単な重なり計算では誤差は出ませんでしたが（§8 R4）、ほぼ一直線上に並ぶ点の判定のような境界的なケースへの保険として入れます。手間はほとんどかかりません。
- 系番号を手動で変えた場合：保存しているすべての座標を「旧系 → WGS84 → 新系」で変換し直します。
- WGS84 と JGD2011 は同一とみなします（proj4 では `+towgs84=0,0,0,0,0,0,0`）。国土地理院のタイルも同じ扱いです。

### 4.2 系番号の判定（Q8 で方式を確認）

推奨する方式は次のとおりです。

1. 国土地理院の逆ジオコーダ（無料・APIキー不要）で、重心の市区町村コードを取得する。先頭 2 桁が都道府県コード。
2. 都道府県コードから系番号を引く。複数の系にまたがる地域は次のとおり判定する。
   - **北海道**：市町村コード → XI／XII／XIII の表（`hokkaidoZones.ts`）。表にないコードは XII。
   - **東京都**：北緯 28° 以北は IX。28° より南は、東経 140°30′ 未満が XVIII、140°30′〜143° が XIV、143° 以上が XIX。
   - **沖縄県**：東経 126° 未満が XVI、126°〜130° が XV、130° 以上が XVII。
   - **鹿児島県**：北緯 27°〜32°・東経 128°18′〜130°（奄美群島は 130°13′ まで）の島しょ部が I、それ以外が II。
3. API に接続できない場合は、候補の系のうち原点がもっとも近いものを仮に選び、`ZONE_AUTO_FALLBACK` の警告を出す。
4. 判定結果は UI の選択肢に表示し、いつでも手動で変更できるようにする。

系の定義と原点の値は、PROJ の EPSG データベース（pyproj に同梱）と照合し、テストの参照値として固定します。区域の定義は「平面直角座標系（平成14年国土交通省告示第9号）」にもとづくものですが、**記憶ベースなので要原典確認**です。

### 4.3 許容誤差の定数（`geo/vec.ts`）

```ts
export const EPS_M = 1e-3;          // 1mm（区画の包含判定、点の一致判定）
export const EPS_AREA_M2 = 1e-4;    // 重なりとみなす面積の下限（10.2）
export const EPS_ANGLE_DEG = 1e-6;
export const MIN_FRAGMENT_M2 = 1.0; // 7.1 の破片除去
export const MM = 1000;             // clipper2 のスケール
```

浮動小数点を `===` で比べることは ESLint のカスタムルールでは禁止しきれないため、ヘルパー（`nearlyEqual`）を使うことをレビューで徹底します。

### 4.4 受け入れテスト（M1）

- 系 I〜XIX のそれぞれで、原点付近と原点から約 130km 離れた地点に 100m × 100m の正方形を置く。
  - 往復（平面 → WGS84 → 平面）で、頂点の誤差が 1mm 以下、面積の誤差が 0.1% 以下であること。
  - 絶対値：proj4js の結果と pyproj（PROJ）の結果の差が 1mm 以下であること。
  - 参考：平面上の面積と楕円体上の面積（pyproj Geod）の差を記録する。縮尺係数の影響で最大 0.02% 程度になる見込みです。
- 「面積誤差 0.1%」の基準を何と比べるか（往復前後の比較か、楕円体上の面積との比較か）は仕様にないため、両方をテストします（Q13 の補足）。

---

## 5. モジュール別の疑似コード

### 5.1 `geo/projection.ts`

```ts
const ZONE_ORIGIN: Record<Zone, { lat0: number; lon0: number }> = {
  1: { lat0: 33, lon0: 129.5 }, 2: { lat0: 33, lon0: 131 }, /* … */ 19: { lat0: 26, lon0: 154 },
}; // TODO: 要原典確認（EPSG データベースと照合済みの値を参照テストで固定する）

function defineZones(): void {
  for (const z of ZONES) proj4.defs(`EPSG:${6668 + z}`,
    `+proj=tmerc +lat_0=${lat0} +lon_0=${lon0} +k=0.9999 +x_0=0 +y_0=0 +ellps=GRS80 +towgs84=0,0,0,0,0,0,0 +units=m +no_defs`);
}
toPlane(lngLat, zone): Vec2       // proj4 は [東, 北] を返す → { x: 東, y: 北 }
toLngLat(v, zone): [lng, lat]
detectZone(lngLat, reverseGeocode?): Promise<{ zone; source: 'api' | 'fallback'; prefCode? }>
```

### 5.2 `geo/polygon.ts`

```ts
class LocalFrame { origin: Vec2; toInt(v): Point64; fromInt(p): Vec2 }
offset(paths, deltaM, join = 'miter'): Paths64   // InflatePaths。角を直角に保つため Miter を使う
union / difference / intersect / xor
area(paths): number (m²)
splitIslands(paths): PolygonM[]                  // PolyTree64 から「外周＋穴」の組を作る
dropFragments(polys, MIN_FRAGMENT_M2)
containsRing(A, ring, tol = EPS_M): boolean
  // 仕様の「4 頂点がすべて A の内側」は凹形状と穴では不十分（§8 R3）。
  // そこで「4 頂点が内側」かつ「A の辺と区画の辺が交差しない」かつ「A の穴の頂点を区画が含まない」で判定する。
  // ほぼ同じ判定として area(ring − A) <= tol × 周長 も使い、プロパティテストで突き合わせる。
```

### 5.3 `layout/buildable.ts`（7.1）

```ts
computeBuildable(site, building, exclusions, lockedStalls, std): Buildable {
  S  = site.boundary
  In = offset(S, −site.setbackM)
  B  = building ? offset(rect(building), +building.walkwayM) : ∅
  X  = union(exclusions, lockedStalls, deletedFootprints)    // ロック区画は障害物として扱う
  A  = difference(In, union(B, X))
  islands = dropFragments(splitIslands(A), 1 m²)
  F  = difference(S, union(B, X))    // コネクタが通れる空間（セットバック帯も通れる）
  return { islands, F, buildingPoly, walkwayPoly }
}
// 出入口から到達できない島の除外は、コネクタを作った後の circulation で判定する
```

### 5.4 `layout/stallGeometry.ts`（6章）

```ts
stallDims(kind, θ, std): { W, L, D, P, shear, triangleLossSpec }
  D = L·sinθ + W·cosθ
  P = W / sinθ
  triangleLossSpec = L·cosθ                 // 仕様の式（Q4 の回答しだいで扱いを決める）
  shear = D·cotθ                            // 平行四辺形の前辺と後辺の横ずれ（Q4 で推奨する案）
stallPolygon(x0, yFront, rowDir: ±1, lean: ±1, dims): Ring
```

手計算の値（標準区画 W = 2.5、L = 5.0。この表と単体テストを照合する）：

| θ | D [m] | P [m] | 仕様の L·cosθ | 長方形で描く場合の列端の張り出し | 平行四辺形で描く場合の張り出し D·cotθ | ダブルの幅（車路を含む） |
|---|---|---|---|---|---|---|
| 90° | 5.000 | 2.500 | 0 | 0 | 0 | 16.000（両面 6.0） |
| 60° | 5.580 | 2.887 | 2.500 | 1.778 | 3.222 | 15.660（一方 4.5） |
| 45° | 5.303 | 3.536 | 3.536 | 1.768 | 5.303 | 14.107（一方 3.5） |

1 台あたりの理論最小面積 P × (D + 車路幅/2)：90° は 20.00㎡、60° は 22.60㎡、45° は 24.94㎡（枝刈りに使う）。

### 5.5 `layout/modules.ts`（7.2：1 次元の動的計画法）

軸に直交する方向（回転後の y 方向）に、区画列 R（奥行き D）と車路 A（幅 a）を積み重ねる「文法」として定式化します。仕様の「ダブル」（R A R）、「シングル」（R A／A R）、「外周」（境界側の R が隣の A を共有）は、すべてこの文法で表せます。

```ts
// 状態：start | A | R_faced（直前の A を向いた列） | R_pending（次の A を向く必要がある列）
// 遷移：
//   A          ← start, R_faced, R_pending から（A の直後に A は置かない）
//   R_faced    ← A から              （価値 = その列に置ける台数）
//   R_pending  ← start, R_faced から  （背中合わせの列か外周の列。次は必ず A）
//   終了       ← start, A, R_faced から
planStrips(R, y0 + offsetM, y1, D, a, rowValue): Strip[]
  best(y, s) = max(遷移ごとの「価値 + best(次の y, 次の状態)」)、memo のキー = (round(y·1000), s)
  // 開始位置 offsetM から隙間なく積む → y は D と a の和の組み合わせだけを取るので、状態数は小さい
  // 同点の場合は、車路の本数が少ない方 → 余りの幅が小さい方を選ぶ

rowValue(yBottom, faceDir): number
  // 列の帯 ∩ A の「区画を置ける x 区間」と、向く車路の帯 ∩ A の x 区間との共通部分に、P 間隔で何台置けるか
  = Σ floor((区間の長さ + EPS) / P)       // freeIntervals（5.6）を使う
```

### 5.6 `layout/packer.ts`（7.3：1 候補の配置）

```ts
packCandidate(island, params, std): RawLayout {
  R = rotate(island, −axisDeg)
  strips = planStrips(R, …)
  for (const row of rowStrips) {
    // 平行四辺形の列は x' = x − (y − y前辺)·cotθ でせん断変換すると長方形になる
    free = freeIntervals(R, row.yRange, shear)       // 帯 − R をクリップし、その x 範囲を除いた区間
    free = intersect(free, facedAisle.free)
    for (const [l, r] of free) {
      n = floor((r − l + EPS) / P);  x0 = l + ((r − l) − n·P) / 2   // 余りを両端に均等に分ける
      for (i < n) stalls.push(stallPolygon(x0 + i·P, …))
    }
  }
  stalls = stalls.filter(s => containsRing(R, s))      // 最終確認（5.2 の厳密な判定）
  mainAisles = aisleStrips → 「全幅が入る x 区間」の中心線
  cross = buildCrossAisles(R, mainAisles, params.crossAisleMode)   // Q1
  stalls = stalls.filter(s => !overlaps(s, cross))
  return rotateBack({ stalls, mainAisles, cross })
}

freeIntervals(R, [ya, yb], shear): Interval[]
  strip   = rect(xmin − 1, ya, xmax + 1, yb)
  blocked = difference(strip, shearTransform(R))     // 1 列につき clipper の演算 1 回
  return [xmin, xmax] − ⋃ xRange(blocked の各ピース)

buildCrossAisles(R, aisles, mode):                    // Q1 の推奨案
  for (const (i, i+1) of 隣り合う主車路の組) {
    C = freeIntervals(R, [y_i, y_{i+1}]) を幅 a_c/2 だけ縮める ∩ 両車路の x 区間
    mode が start → min(C)、end → max(C)、both → 両方（2 本の間隔が a_c 以上ある場合）
  }
```

### 5.7 `layout/circulation.ts`（7.5）

```ts
// 1. コネクタ
for (const e of entrances) {
  p = pointOnEdge(site, e.edgeIndex, e.t)
  target = ネットワーク（主車路・横断車路の中心線）上で p にもっとも近い点
  for (const w of [connectorWidthM, …, legalMinAisle.oneWay]) {   // 通れる最大の幅を探す（Q7）
    path = 可視グラフ上の最短経路(p → target, 障害物 = (敷地の外 ∪ 建物＋歩行帯 ∪ 除外エリア) を w/2 だけ膨らませたもの)
    if (path) break
  }
  w < connectorWidthM なら CONNECTOR_NARROWED、w < legalMinAisle.twoWay なら AISLE_BELOW_LEGAL_MIN
  コネクタの帯（path を w/2 だけ膨らませたもの）に重なる区画を削除する
}
島どうしをつなぐ：まだ到達できない島があれば、到達済みのネットワークからその島へのコネクタを同じ方法で追加する

// 2. グラフと BFS
G = ノード（端点・交点・出入口）とエッジ（中心線の区間。方向つき／両方向）
reach = 出入口から BFS（一方通行は有向）
到達できない車路と、そこに面した区画を削除 → UNREACHABLE_REMOVED。区画が 1 台も残らない島 → ISLAND_UNREACHABLE

// 3. 行き止まり
for (const leaf of 次数 1 のノードのうち出入口でないもの) {
  len = 最寄りの分岐点までの長さ
  if (len > maxDeadEndLengthM) {
    案 A：末端に転回スペース（turnaround の寸法は config。§8 R15）→ 削除される台数 nA
    案 B：maxDeadEndLengthM まで短くする → 削除される台数 nB
    削除が少ない方を採用 → DEAD_END_FIXED
  }
}
deadEndCount = 残った葉ノードの数（転回スペース付きも数える）

// 4. 一方通行（駐車角度 θ < 90° の案）
主車路は交互に向きを決める。横断車路とコネクタは両面通行（Q1・Q11）
check：すべての入口から全主車路に到達でき、かつ全主車路からいずれかの出口に到達できること（順方向と逆方向の BFS）
失敗 → 全体の向きを反転して再試行 → 失敗 → Q11 の回答に従う

// 5. 回転の検証
for (const junction of 帯どうしの接続部（主車路×横断車路、コネクタ×車路、折れ点）) {
  内側の隅ごとに、必要な隅切りの形を計算する
  （外側半径 R_out の円弧が外側の縁に収まる中心を求め、内側半径 r_in の円弧より内側を空ける。Q10）
  cornerCuts に追加し、重なる区画を削除 → TURNING_CUT
}
```

### 5.8 `layout/accessible.ts`（7.6）

```ts
required(n) = 区分ごとのルールで計算（n = 0 なら 0。Q12）
// 区画を置き換えると総数が変わり、必要数も変わりうる → 必要数が変わらなくなるまで繰り返す（通常 2 回以内）
loop {
  k = required(total)
  order = 候補を (建物入口までの経路が車路を横切るか, 歩行距離) の順に並べる
  for (const s of order.slice(0, k)) replaceWithAccessible(s)
  if (required(newTotal) === k) break
}
replaceWithAccessible(s):
  90° の列：必要な追加幅は 1.0m。同じ列の余りが 1.0m 以上なら隣の区画を余りの側へずらす。
            足りなければ、入口から遠い側の隣の区画を 1 台削除してから詰める
  60°／45° の列：Q5 の回答に従う（推奨は、角度付きの列の中に 90° の 3.5 × 5.0 区画を置き、重なる角度付き区画を削る）
不足する場合 → その案は除外（7.7 の 1）し、ACCESSIBLE_SHORTFALL を記録する
```

### 5.9 `layout/scoring.ts`（7.7）

```ts
scoreVector(r) = [                       // Q6 の推奨案
  r.metrics.total,                       // 1. 多いほど良い（厳密に比較）
  −r.metrics.deadEndCount,               // 2. 少ないほど良い（厳密に比較）
  −weightedSecondary(r),                 // 3〜5 を正規化した加重和（重みは config/scoring.ts）
]
weightedSecondary = w3·平均歩行距離/基準長 + w4·(1 − 正面側の割合) + w5·列の長さの変動係数
                  （+ w6·車いす区画から入口までの経路の車路横断数。Q6）
selectTop3(results):
  並べ替えたあと上から順に、すでに選んだ案と軸の角度の差（180° の剰余で比較）がすべて 10° 以上のものを選ぶ
  3 案に満たなければ、見つかった分だけ返す
```

### 5.10 `layout/search.ts`・`compute/searchClient.ts`・`layout/worker.ts`（7.4）

```ts
// search.ts（純粋関数）
coarseCandidates(site, building, stallAngles):
  axes = {0, 5, …, 175} ∪ 敷地の各辺 ∪ 道路に接する辺 ∪ 建物の辺 の角度（180 の剰余、0.5° 以内は重複として除く）
  offsets(θ) = 0 から ダブルの幅(θ) まで 0.5m 刻み
  → 約 50 角度 × 32 位置 × 3 駐車角度 ≈ 4,800 候補
refineCandidates(rawTop): 駐車角度ごとに上位 10 角度の ±4°（1° 刻み）× 最良の位置の ±0.5m（0.1m 刻み）
pickForFull(raw, finals):
  // 仕様の枝刈り（面積(A) ÷ 理論最小面積）は、面積(A) がどの候補でも同じなので、候補ごとには効かない（§8 R2）。
  // そこで駐車角度単位ではこの枝刈りを適用し、候補単位では次を使う：
  //   「配置直後の台数」は動線・車いすの処理で減ることはあっても増えない → 上限として使える
  //   上限 < 暫定 3 位（多様性条件を満たす 3 位）の台数 → 完全評価をスキップ

// searchClient.ts（メインスレッド）
pool = min(hardwareConcurrency − 1, 8) 個（最低 1 個）の Worker
run(input, onProgress): 粗い探索 → 細かい探索 → 完全評価（候補 × crossAisleMode）
  候補を 50 件程度のバッチに分けて、空いた Worker に配る。バッチが終わるたびに onProgress（暫定の上位 3 案）
  暫定 3 位のしきい値はメインスレッドで持ち、次のバッチを配るときに一緒に渡す
cancel(): バッチの配布を止め、Worker を terminate() し、次の実行のときに作り直す
  // SharedArrayBuffer によるキャンセルは COOP/COEP ヘッダーが必要で、地理院タイルの読み込みと衝突する恐れがあるため使わない（§8 R6）

// worker.ts
Comlink.expose({ evaluateFastBatch, evaluateFullBatch })   // 中身は layout/pipeline.ts を呼ぶだけ
```

### 5.11 出力

```ts
// export/dxf.ts
d = new Drawing(); d.setUnits('Meters')
layers: SITE 7, BUILDING 2, STALL 4, STALL_ACC 5, AISLE 8, ARROW 3, DIM 1, TEXT 7   // ACI 色番号
座標 = ローカル座標 + 原点 O（平面直角座標の m）
区画番号 = TEXT レイヤーに、区画の重心へ高さ 0.5m の文字で置く
寸法 = DIM レイヤーに、線と文字で表す（dxf-writer は DIMENSION エンティティに非対応）
一方通行の矢印 = ARROW レイヤーにポリラインで描く
文字列の先頭に "999\nJGD2011 / Japan Plane Rectangular CS Ⅸ (EPSG:6677)\n" などのコメントを挿入する（dxf-writer が非対応なので後処理）

// export/pdf.ts（A3 横 420 × 297mm）
mmPerM = 1000 / scale
図面の範囲（外接矩形 × mmPerM）が図面枠に収まらない縮尺は選べないようにし、PDF_SCALE_NOT_FIT の警告を出す（Q13 の補足）
図枠・方位記号（真北。座標北との差 γ を併記）・スケールバー・凡例・集計表・作成日・警告の一覧
日本語フォント（Noto Sans JP）は PDF を出力するときに遅延読み込みする

// export/json.ts：{ schemaVersion, project, selectedResult }。読み込み時に移行関数を通す
// export/png.ts：地図が idle になってから canvas.toBlob()（preserveDrawingBuffer: true）
```

### 5.12 状態管理と UI

```ts
projectStore（zustand + immer）
  project, past: Patch[][], future: Patch[][]
  apply(recipe, { history = true })    // produceWithPatches で逆パッチを積む
  undo() / redo()                      // Ctrl+Z / Ctrl+Shift+Z
resultStore
  status: 'idle' | 'running' | 'done' | 'error'; progress; plans: LayoutResult[]; selectedId; stale
自動再計算：入力（敷地・建物・出入口・除外エリア・設定）が変わったら、300ms のデバウンスのあと
  cancel() → run()。計算中は前の結果を opacity 0.4 で表示し続ける
  区画の手動編集は自動再計算のきっかけにしない（Q2）
```

---

## 6. 性能の見積もり（M3・M4 で実測して更新）

| 段階 | 件数 | 1 件あたり（推定） | 合計（1 スレッド） |
|---|---|---|---|
| 粗い探索（配置直後の台数だけ） | 約 4,800 | 0.1〜0.3ms | 0.5〜1.5 秒 |
| 細かい探索 | 約 1,000 | 0.1〜0.3ms | 0.1〜0.3 秒 |
| 完全評価（動線・車いす・評価） | 約 40 × 4 モード | 5〜20ms | 0.8〜3 秒 |

Worker 3 個で割ると、1,000㎡ で 1〜2 秒程度の見込みです。5,000㎡ は列が長くなり候補数はほぼ同じなので、5 秒程度と見ています。いずれも推定値で、M4 で実測します。

ベンチは Node 上で動かします（`npm run bench`：1 スレッドの値と、worker_threads で並列にした値を出す）。この作業環境は 4 コアで、「一般的なノートPC」とは条件が違う点にご注意ください。

---

## 7. テスト計画

| 種類 | 対象 | マイルストーン |
|---|---|---|
| 単体 | 座標変換の往復・絶対値（pyproj の参照値と比較）、系番号の判定（境界付近の地点を含む） | M1 |
| 単体 | polygon のラッパー（オフセット、ブーリアン演算、島の分割、包含判定） | M1〜M2 |
| 単体 | buildable（セットバック、建物、除外エリア、破片の除去、島の分割） | M2 |
| 単体 | stallGeometry（§5.4 の表）、modules の DP（小さな例を全探索の結果と比較） | M3 |
| 固定ケース | 10.1 の 6 件（期待値の手計算は Q1・Q4・Q7 が決まってから `tests/fixtures/README.md` に書く） | M3〜M4 |
| プロパティ | 10.2 の 5 項目。凸多角形はランダムな点の凸包、凹多角形は星形の多角形で生成。出入口は道路の辺にランダムに置く。区画の包含判定は 2 通りの方法で突き合わせる | M4 |
| E2E | 敷地の作図 → 建物の配置 → 案の表示 → DXF の出力（地理院タイルはスタブに差し替える。§8 R7） | M5 |
| 性能 | 1,000㎡ と 5,000㎡ の敷地で `npm run bench` | M4 |

---

## 8. 懸念点（リスク）一覧

| # | 内容 | 影響 | 対策 |
|---|---|---|---|
| R1 | 仕様に横断車路の生成手順がない | 車路が 2 本以上の案はほぼ必ず崩れる | Q1 |
| R2 | 7.4 の枝刈り（面積(A) ÷ 理論最小面積）は、面積(A) が候補によらず一定なので、候補単位では何も刈れない | 性能 | 駐車角度単位では仕様どおり適用し、候補単位では「配置直後の台数 ≥ 最終の台数」を上限として使う（§5.10） |
| R3 | 7.3 の「4 頂点が A の内側」は、凹形状や小さな穴（柱など）では包含を保証しない | 10.2 の「区画が領域の内側」が破れる | 辺の交差判定と穴の頂点の判定を追加する（§5.2）。仕様からの変更点です |
| R4 | clipper2-js は 64bit 整数を Number で扱う（BigInt を使っていない） | 座標が大きいと外積の精度が落ちる | ローカル原点を引く（§4.1）。3×10⁸ mm ずらした簡単な重なり計算では、誤差がないことを確認済み |
| R5 | 車いす使用者用区画の必要数が総数に依存し、置き換えると総数が変わる | 必要数を満たさない、または繰り返しが止まらない | 必要数が変わらなくなるまで繰り返す（上限 5 回） |
| R6 | SharedArrayBuffer でのキャンセルには COOP/COEP が必要で、地理院タイルの読み込みが失敗する恐れ | 地図が表示されない | バッチ配布と terminate() でキャンセルする |
| R7 | この作業環境からは地理院のタイル・逆ジオコーダに接続できない | 実タイルでの表示確認・PNG 出力（CORS）の確認はこちらではできない | E2E ではタイルをスタブに差し替える。実タイルでの確認は手元でお願いする手順を各マイルストーンで書く |
| R8 | jsPDF で日本語を出すにはフォントの埋め込みが必要（Noto Sans JP は数 MB） | 初回の読み込みが重い | PDF を出力するときだけ遅延読み込みする。必要ならサブセット化する |
| R9 | dxf-writer は 999 コメントと DIMENSION エンティティに非対応。2023 年以降更新なし | 系番号の記録・寸法の表現 | 999 は文字列を後処理して挿入、寸法は線と文字で表す。LibreCAD で読めるかを M5 で確認する |
| R10 | Terra Draw には、頂点の数値入力や辺の長さを指定する作図の機能がない | UI の工数 | 数値入力はパネル側で行い、ストアを更新したうえで Terra Draw に反映し直す |
| R11 | 法規の数値を原典で確認できていない（e-Gov に接続できない） | 基準値の誤り | すべて TODO を付ける。原典の確認をお願いするか、laws.e-gov.go.jp への接続を許可していただければこちらで照合します |
| R12 | 固定ケースの期待値（手計算）は、横断車路・区画の形・旗竿地の扱いが決まらないと計算できない | M3 の完了条件 | Q1・Q4・Q7 の回答後に手計算する |
| R13 | 角度付き（60°・45°）の列では、車いす使用者用区画（幅 3.5m）の奥行きが列の奥行き D を超える | 置き換えができない | Q5 |
| R14 | 7.7 の 3〜5 番目の基準は連続値なので、厳密な辞書式比較だと 4・5 番目がまず効かない | 評価の意図とずれる | Q6 |
| R15 | 転回スペースの寸法が未定義 | 7.5 の 3 が実装できない | config に `turnaround: { lengthM: 5.0, depthM: 区画の奥行き }` を追加し、TODO とする（とりあえずの値で進めてよいか、Q の補足で確認） |
| R16 | 「角度が 10° 以上違う」という条件だと、小さな敷地では 3 案そろわないことがある | 案のカードが 1〜2 枚になる | 見つかった分だけ表示し、理由を表示する |
| R17 | 作業環境のコンテナは一定時間で破棄される。現在は git リポジトリもない | 成果物が消える | 保存先のリポジトリを決めたい（§11） |

---

## 9. 質問（決定が必要な事項）

すべてに推奨案を付けました。「全部推奨どおり」でも、番号ごとに変更していただいても構いません。
**M1 の着手に必要なのは Q8 と Q13 だけ**で、ほかは M2〜M5 までに決まれば大丈夫です。

### Q1. 横断車路（車路どうしをつなぐ通路）をどう作るか【M3 まで】
仕様には、平行な主車路どうしをつなぐ手順がありません。7.5 のコネクタは「出入口 → 最寄りの車路」だけなので、2 本目以降の車路はすべて到達不可として削除されてしまいます。
- **(a) 推奨**：軸に直交する「端部横断車路」を作る。主車路の始端側・終端側・両端のどこに置くか（`crossAisleMode`）を探索の変数にする。横断車路は両面通行（幅は aisleWidth[90].twoWay）で、重なる区画は削除する。角度付き（一方通行）の案は、ループにするため両端に必須とする。
- (b) 敷地の境界に沿った外周の周回車路を作り、内側の主車路の両端をそこにつなぐ。不整形な敷地には強いが、小さな敷地では台数が大きく減る。
- (c) 横断車路は作らない（車路が 1 本の案と、出入口が複数ある案だけが成立する）。

### Q2. 手動編集と自動再計算の関係【M5 まで】
「編集のたびに再計算」とすると、ロックしていない区画の削除や種類の変更が、次の再計算で元に戻ってしまいます。
- **推奨**：
  - 区画の手動編集は自動再計算のきっかけにしない。きっかけにするのは入力と設定の変更だけ。
  - 種類を変更した区画は自動でロックする。削除した区画は「区画を置かない跡」として記録し、再計算でも残す。
  - ロックした区画は障害物として扱い、結果にそのまま含める。新しい配置でその区画に面する車路がなくなった場合は、区画は残して `LOCKED_STALL_ORPHAN` の警告を出す。
- 追加の論点：ロックした区画があるとき、角度の探索を (a) **ロックした区画の軸の角度と駐車角度に固定する（推奨）**か、(b) 自由に探索するか。(a) の場合、「角度が 10° 以上違う上位 3 案」は作れず、開始位置と横断車路のモードを変えた案を並べることになります。

### Q3. 軽自動車の区画をどこに置くか、`keiRatioDefault` の意味【M4 まで】
配置アルゴリズム（7章）に軽自動車の区画の扱いがありません。区画の長さが 3.6m と 5.0m で違うので、同じ列に混ぜると列の奥行きがそろいません。
- **推奨**：`keiRatio` は「軽自動車の区画の上限の割合」とする。置き方は、(1) 奥行きが 3.6m 以上 5.0m 未満しかない余りの帯に軽の列を置く、(2) それでも上限に届かなければ、軽だけのダブル（3.6 + 車路 + 3.6）を DP の部品に加える。軽の区画は小さいので、上限まで使うと台数は増えます。
- 別案：`keiRatio` を「目標の割合（ちょうどその割合にする）」とする。

### Q4. 角度付きの区画の形と、仕様 6 章の「三角形の欠け L·cosθ」【M3 まで】
仕様の式どうしが合っていません。D = L·sinθ + W·cosθ は「W × L の長方形を角度 θ で置いたもの」の奥行きですが、列の端の欠けが L·cosθ になるのは「辺の長さが L の平行四辺形」の場合で、その奥行きは L·sinθ です（§5.4 の表）。
- **(a) 推奨**：区画の形（`Stall.polygon`）は、前辺の幅が P、奥行きが D の**平行四辺形**（白線の引き方と同じで、W × L の長方形をちょうど含む）とする。列の端の張り出しは D·cotθ。仕様の L·cosθ は参考値として関数に残し、テストでは平行四辺形の値と照合する。
- (b) 区画の形を W × L の長方形（車体そのもの）にする。列の端の張り出しは L·cosθ − W·cos²θ/sinθ になる。
- (c) 仕様の式を優先し、辺の長さ L の平行四辺形にする（区画が車体の長方形を含まなくなるので非推奨）。

### Q5. 角度付き（60°・45°）の案での車いす使用者用区画【M4 まで】
幅 3.5m を角度付きで置くと、奥行きが列の奥行きを超えます（60° の場合、5.58m → 6.08m）。
- **推奨**：角度付きの列の中に、90° の 3.5 × 5.0m の区画を置く（列の奥行きは 5.30m 以上あるので入る）。重なる角度付きの区画は削除する。`Stall.angleDeg` は 90 とする。
- 別案：車いす使用者用区画は 90° の列にだけ置き、角度付きの案では、横断車路などに面した 90° の場所を別に探す。

### Q6. 評価関数：「辞書式」と「重みを config で変更可能」が両立しない【M4 まで】
辞書式の比較では重みを使いません。また、3〜5 番目は連続値なので、厳密な辞書式だと 4・5 番目はほぼ効きません。さらに、7.6 の「入口までの経路が車路を横切らないことを加点」が、7.7 の基準一覧に入っていません。
- **推奨**：1. 総台数、2. 行き止まりの数 は厳密な辞書式で比べる。3. 平均歩行距離、4. 正面側の割合、5. 列の長さのばらつき、6. 車いす区画から入口までの経路の車路横断数（新設）は、正規化した加重和を 3 番目の比較キーにする。重みは `config/scoring.ts` で変更できるようにする。
- 別案：全項目を辞書式で比べ、連続値の項目には許容幅を設ける（例：歩行距離は 1m 以内の差を同点とみなす）。許容幅を config にする。

### Q7. 旗竿地（竿の幅 4m）とコネクタ・出入口の幅【M4 まで】
コネクタの幅（6.0m）も出入口の幅（6.0m）も、両面通行の法定最小値（5.5m）も、竿の幅 4m に入りません。
- **推奨**：コネクタと出入口は、通れる最大の幅まで自動で狭め（下限は一方通行の法定最小値 3.5m）、`CONNECTOR_NARROWED`、`ENTRANCE_NARROWED`、`AISLE_BELOW_LEGAL_MIN` の警告を出す。flag_lot の固定ケースは「竿の部分に区画がなく、幅 4m 以下のコネクタが通り、警告が出る」ことを期待値にする。
- 別案：竿の幅を 6m 以上に変えた固定ケースにする。

### Q8. 都道府県（と市町村）の判定方法【M1 着手前】
都道府県 → 系番号の対応表は持ちますが、重心がどの都道府県にあるかを知る方法が仕様にありません。北海道は市町村単位で系が分かれるので、市町村まで分かる必要があります。
- **(a) 推奨**：国土地理院の逆ジオコーダ（無料・APIキー不要）で市区町村コードを取得する。接続できない場合は、原点がもっとも近い系を仮に選んで警告を出す。手動での変更は常にできる。地図のタイルも国土地理院から取るので、ネットワークへの依存は増えません。ただし、この API はサービスの継続が保証されたものではありません。
- (b) 国土数値情報の行政区域データを簡略化して同梱する（オフラインで動くが、数百 KB〜数 MB 増え、出典の表示が必要）。
- (c) 原点がもっとも近い系を選ぶだけにする（系の境界付近で誤る）。

### Q9. 「500㎡ 以上で届出の可能性」の判定基準【M4 まで】
記憶ベースで未照合ですが、駐車場法の届出（第12条）は「都市計画区域内」で「駐車の用に供する部分の面積が 500㎡ 以上」かつ「駐車料金を徴収する」路外駐車場が対象だったはずです。仕様の「敷地面積 500㎡ 以上」とは基準が違う可能性があります。
- **推奨**：`parkingAreaM2`（区画＋車路＋コネクタ）が 500㎡ 以上で警告を出す。文言は「料金を徴収し、都市計画区域内にある場合、駐車場法の届出対象になる可能性があります（参考）」とする。
- 別案：仕様どおり敷地面積で判定する。

### Q10. 回転の検証の基準【M4 まで】
仕様は「外側半径 5.5m − 車幅 1.7m − 余裕」（約 3.8m − 余裕）を内側半径の目安としています。一方、駐車場法施行令第8条には「屈曲部は内法半径 5m 以上で回転できる構造」という趣旨の規定があったはずです（記憶ベースで未照合）。
- **推奨**：仕様の式を判定に使い、車幅（1.7m）と余裕（仮に 0.3m）を `STANDARDS` に移す（仕様では車幅がハードコードになっているため）。施行令の内法半径の値は、満たさない場合に警告だけ出す（どちらも TODO）。
- 別案：施行令の 5m を判定に使う（隅切りが大きくなり、台数が減る）。

### Q11. 角度付きの案で一方通行が成立しない場合【M4 まで】
7.5 の 4 は「両面通行の幅に広げて再配置」としていますが、6 章は「θ < 90° は一方通行が前提」です。両面通行の車路に角度付きの区画を並べると、逆方向から来た車は入りにくくなります。
- **推奨**：角度付きの案では、主車路は一方通行で交互の向き、横断車路とコネクタは両面通行にする（これで全体は必ずループになる）。それでも到達できない候補は除外し、`ONE_WAY_UNSOLVABLE` を記録する。90° の案は両面通行だけを探索する（一方通行の 90° は設定で有効にできるようにする）。
- 別案：仕様どおり、両面通行の幅に広げて再配置する。

### Q12. 車いす使用者用区画の必要数のルール【M4 まで】
記憶ベースで未照合ですが、建築物移動等円滑化基準（義務基準）は「1 以上」、誘導基準は「全台数 200 以下なら 1/50 以上、200 を超えるなら 1/100 + 2 以上」だったはずです。仕様のルール `[{upTo:50,count:1},{per:50,add:1}]` は、200 台以下では誘導基準と一致しますが、200 台を超えると多めに出ます（300 台で仕様は 6、誘導基準は 5）。
- **推奨**：ルールを「区間ごとの式」で書ける形式に一般化し、既定値は仕様どおりにする。誘導基準のプリセットも用意する。台数 0 のときは 0。
- 別案：既定値を誘導基準にする。

### Q13. 座標と出力の細かい取り決め【Q13-1 と Q13-2 は M1 着手前】
1. DXF の座標軸：x = 東、y = 北（CAD の見た目どおり。測量の X/Y とは逆）で出力してよいか。**推奨：はい。** 系番号は 999 コメントに書き、軸の向きも同じコメントに明記する。
2. 4 章の「面積誤差 0.1%」は、往復前後の比較でよいか。**推奨：往復前後の比較を合否の基準にし、楕円体上の面積との差は参考値として記録する。**
3. PDF で、選んだ縮尺だと図面が A3 に収まらない場合：**推奨：その縮尺を選べないようにし、収まる縮尺を案内する。**
4. 方位記号：**推奨：真北を描き、座標北との差（子午線収差 γ）を併記する。**
5. 出入口の「角から 5m」の「角」：**推奨：2 本の道路辺が接する頂点（角地の角）とする。** 距離は出入口の開口の端から測る。法令の「交差点の側端」に近い解釈です。
6. 歩行距離：**推奨：区画の車路側の辺の中点から建物入口まで、建物を避けた最短距離。** 区画や車路は通り抜けられるものとする。
7. 「建物の正面側に面した区画」：**推奨：区画の重心が、建物の正面の辺を延ばした線より正面側にあるもの。**
8. `Metrics` の定義：**推奨：**
   - `parkingAreaM2` = 区画 ∪ 車路 ∪ コネクタ の面積
   - `m2PerStall` = parkingAreaM2 ÷ 総台数
   - `coverageRatio` = parkingAreaM2 ÷ 敷地面積（建蔽率の意味ではなく「駐車場の占有率」）
9. セットバック：仕様どおり全辺に一律でよいか（道路に接する辺だけにしたい場合は、辺ごとの値を持つ型に変えます）。**推奨：当面は全辺一律。**
10. 転回スペースの寸法（R15）：**推奨：当面は長さ 5.0m × 区画の奥行きの TODO 値で進める。**
11. 上位 3 案の多様性：軸の角度は同じで駐車角度が違う案（90° と 60°）を「別の案」として認めるか。**推奨：認めない（仕様どおり、軸の角度だけで判定する）。**

---

## 10. 法規・基準値の TODO 一覧（すべて要原典確認）

| 値 | 仕様の値 | 想定している出典 | 状態・メモ |
|---|---|---|---|
| 標準区画 2.5 × 5.0 | 2.5 × 5.0 | 駐車場設計・施工指針 | 指針の車種区分（小型乗用車・普通乗用車）との対応は未確認 |
| 軽自動車 2.0 × 3.6 | 2.0 × 3.6 | 同上 | 未確認 |
| 車いす使用者用 3.5 × 5.0 | 3.5 × 5.0 | 建築物移動等円滑化基準（幅 350cm 以上） | 幅は記憶と一致。長さは基準に定めがないはず（指針類では 6.0m の例あり） |
| 角度別の車路幅 | 表のとおり | 駐車場設計・施工指針 | 未確認 |
| 法定最小車路幅 5.5／3.5 | 同左 | 駐車場法施行令 第8条 | 記憶と一致。ほかに「料金徴収施設に接する一方通行部分は 2.75m」という区分があったはず |
| 最小回転半径 5.5 | 同左 | 設計対象車両の諸元 | 未確認。施行令の内法半径 5m との関係は Q10 |
| 車幅 1.7 | （仕様では式の中にハードコード） | 設計対象車両 | STANDARDS に移す |
| 出入口と角の距離 5.0 | 同左 | 駐車場法施行令 第7条（交差点の側端から 5m 以内に設けない） | 記憶と一致 |
| 車いす使用者用区画の必要数 | 1/50 | 誘導基準 | Q12 |
| 届出 500㎡ | 敷地面積 | 駐車場法 第12条 | Q9 |
| 行き止まり 15m | 同左 | 出典不明 | 運用上の値として TODO |
| 6,000㎡ 以上は出口と入口を分離（間隔 10m 以上） | （仕様にない） | 駐車場法施行令 第7条 | 記憶ベース。警告として追加するかは任意 |
| 平面直角座標系の区域と原点 | — | 平成14年国土交通省告示第9号、EPSG | EPSG（PROJ）とは M1 で照合する |

---

## 11. M1 の作業計画と完了条件

**作業内容**
1. プロジェクトの雛形を作る（Vite + React 18 + TS strict、ESLint、Prettier、Vitest、Playwright 1.63）。
2. `geo/projection.ts`：19 系の定義、往復変換、系番号の判定（Q8 の方式）、北海道の市町村表。
3. `geo/polygon.ts`：ローカル原点、mm 整数化、オフセット、ブーリアン演算、包含判定。
4. `geo/vec.ts`：許容誤差の定数とヘルパー。
5. 地図：MapLibre と地理院タイル（標準地図／シームレス空中写真の切り替え。出典「国土地理院」を表示）。
6. 敷地の作図：Terra Draw で多角形を描き、各辺の長さ・面積・内角をリアルタイムで表示する。頂点の数値編集、長さを指定した辺の追加、系番号の手動切り替え。
7. 画面下部の免責表示。
8. テスト：4.4 の受け入れテスト（pyproj の参照値と比較）、系番号の判定、polygon のラッパー。

**完了条件**：4 章の受け入れ基準を満たすテストが通ること（仕様どおり）。

**保存先について**：作業環境のコンテナは一定時間で破棄され、現在は git リポジトリもありません。コードを残すために、GitHub のリポジトリを用意していただくか、新しく作ることをご指示ください。
