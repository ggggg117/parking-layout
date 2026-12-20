/**
 * 基準値。ほかのファイルに数値を直接書かず、必ずここを参照する（仕様 §5、§12）。
 * UI の設定画面ですべて変更できる（Settings.standards に差分を持つ）。
 *
 * 出典の表記：
 *   【確認済み】依頼者が自治体の公開している法令の写しで確認したもの（2026-12-19、DECISIONS.md）
 *   TODO: 要原典確認  … 未確認のもの
 */

/** 車いす使用者用区画の必要数のルール（DECISIONS Q12） */
export type AccessibleTier = {
  /** この台数以下に適用する。null は上限なし */
  upTo: number | null;
  /** 必要数 = ceil(総台数 × ratio) + add */
  ratio: number;
  add: number;
};

export type AccessibleRule =
  | { kind: 'tiered'; tiers: AccessibleTier[] }
  | { kind: 'atLeastOne' }
  | { kind: 'custom'; tiers: AccessibleTier[] };

export interface StallSize {
  w: number;
  l: number;
}

export interface Standards {
  stall: { standard: StallSize; kei: StallSize; accessible: StallSize };
  aisleWidth: Record<90 | 60 | 45, { twoWay: number; oneWay: number }>;
  legalMinAisle: { twoWay: number; oneWay: number };
  minTurningRadiusM: number;
  turning: { vehicleWidthM: number; marginM: number };
  buildingParkingInnerRadiusM: number;
  connectorWidthM: number;
  entranceWidthM: number;
  accessibleCountRule: AccessibleRule;
  maxDeadEndLengthM: number;
  turnaround: { lengthM: number };
  keiRatioDefault: number;
  entranceMinDistFromCornerM: number;
  parkingAct: { thresholdM2: number };
  buildable: { minFragmentM2: number };
  defaults: {
    setbackM: number;
    walkwayM: { front: number; back: number; left: number; right: number };
  };
  /** 道路の辺どうしが接する頂点を「角」とみなす、曲がりの角度の下限 [°] */
  roadCornerMinTurnDeg: number;
}

/** 令和 6 年改正後の移動等円滑化基準（令第18条）による必要数【確認済み】 */
export const ACCESSIBLE_RULE_BARRIER_FREE_2024: AccessibleRule = {
  kind: 'tiered',
  tiers: [
    { upTo: 200, ratio: 2 / 100, add: 0 }, // 200 台以下：2/100（切り上げ）
    { upTo: null, ratio: 1 / 100, add: 2 }, // 200 台超：1/100（切り上げ）＋ 2
  ],
};

/** 旧一般基準：1 台以上【確認済み】 */
export const ACCESSIBLE_RULE_AT_LEAST_ONE: AccessibleRule = { kind: 'atLeastOne' };

export const STANDARDS = {
  stall: {
    // 駐車ますの寸法。出典：国土交通省「駐車場設計・施工指針」。TODO: 要原典確認
    standard: { w: 2.5, l: 5.0 },
    // TODO: 要原典確認
    kei: { w: 2.0, l: 3.6 },
    // 幅：建築物移動等円滑化基準（車いす使用者用駐車施設の幅 350cm 以上）。
    // 長さ：基準に定めなし。標準区画と同じ値を仮に使う。TODO: 要原典確認
    accessible: { w: 3.5, l: 5.0 },
  },
  // 角度ごとの最小車路幅 [m]。出典：駐車場設計・施工指針。TODO: 要原典確認
  aisleWidth: {
    90: { twoWay: 6.0, oneWay: 5.0 },
    60: { twoWay: 5.5, oneWay: 4.5 },
    45: { twoWay: 5.0, oneWay: 3.5 },
  },
  // 駐車場法施行令 第8条第2号：一方通行 3.5m 以上、その他 5.5m 以上【確認済み】
  // 下回ったら警告する。
  legalMinAisle: { twoWay: 5.5, oneWay: 3.5 },
  // 外側の最小回転半径 [m]。出典：設計対象車両の諸元。TODO: 要原典確認
  minTurningRadiusM: 5.5,
  // 回転の検証で使う内側半径 = minTurningRadiusM − vehicleWidthM − marginM（仕様 7.5 の 5）。
  // 仕様では車幅がハードコードだったため、ここに移した。
  // vehicleWidthM：設計対象車両の車幅。TODO: 要原典確認
  // marginM：余裕。仕様に値がないため仮の値。TODO: 要確認
  turning: { vehicleWidthM: 1.7, marginM: 0.3 },
  // 駐車場法施行令 第8条第3号：屈曲部の内法半径 5m 以上。
  // 建築物である路外駐車場だけが対象で、平面駐車場の判定には使わない【確認済み】（DECISIONS Q10）
  buildingParkingInnerRadiusM: 5.0,
  // TODO: 要原典確認
  connectorWidthM: 6.0,
  // TODO: 要原典確認
  entranceWidthM: 6.0,
  accessibleCountRule: ACCESSIBLE_RULE_BARRIER_FREE_2024,
  // 転回スペースなしで許す行き止まりの長さ [m]。出典不明（運用上の値）。TODO: 要原典確認
  maxDeadEndLengthM: 15,
  // 転回スペースの車路方向の長さ [m]。奥行きは区画の奥行きと同じ。仕様に値がないため仮の値。TODO: 要確認
  turnaround: { lengthM: 5.0 },
  keiRatioDefault: 0.0,
  // 駐車場法施行令 第7条：交差点の側端・道路のまがりかどから 5m 以内の道路の部分に出入口を設けない。
  // 「角」は、道路の辺どうしが接する頂点（角地の角）と、手動で「交差点」の印を付けた頂点（M2 の確認）。
  // 道路に沿って測る。TODO: 要原典確認
  entranceMinDistFromCornerM: 5.0,
  // 道路の辺どうしが接する頂点でも、ほぼ一直線（曲がりがこの角度未満）なら角としない
  // （直線の道路の辺に頂点を足しただけの場合）。仕様に値がないため仮の値。TODO: 要確認
  roadCornerMinTurnDeg: 1.0,
  // 駐車場法：駐車の用に供する部分（区画＋車路）が 500㎡ 以上で技術基準がかかり、
  // さらに料金を徴収する場合は届出が要る【確認済み】（DECISIONS Q9）
  parkingAct: { thresholdM2: 500 },
  // 配置可能領域（仕様 7.1）：面積がこれ未満の破片は捨てる [m²]。仕様の値
  buildable: { minFragmentM2: 1.0 },
  // 入力の既定値 [m]。セットバックは 0（敷地の境界まで使える）。
  // 建物の周囲の歩行帯は面ごと。正面 2.0m、側面・背面 1.0m（M2 の確認。どちらも仮の値）。TODO: 要確認
  defaults: { setbackM: 0, walkwayM: { front: 2.0, back: 1.0, left: 1.0, right: 1.0 } },
} as const satisfies Standards;

export type DeepPartial<T> = {
  [K in keyof T]?: T[K] extends readonly unknown[]
    ? T[K]
    : T[K] extends object
      ? DeepPartial<T[K]>
      : T[K];
};

function isPlainObject(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

function deepMerge<T>(base: T, patch: unknown): T {
  if (!isPlainObject(base) || !isPlainObject(patch)) {
    return (patch === undefined ? base : patch) as T;
  }
  // 車いす使用者用区画のルールのような判別共用体は、丸ごと置き換える
  if ('kind' in patch) return patch as T;
  const out: Record<string, unknown> = { ...base };
  for (const [k, v] of Object.entries(patch)) {
    if (v === undefined) continue;
    out[k] = deepMerge((base as Record<string, unknown>)[k], v);
  }
  return out as T;
}

/** 既定値に、設定画面での変更（差分）を重ねた基準値を返す */
export function resolveStandards(overrides: DeepPartial<Standards> = {}): Standards {
  return deepMerge<Standards>(structuredClone(STANDARDS) as Standards, overrides);
}
