/**
 * 探索で候補を除外した原因の内訳（DECISIONS P6）。
 * 角度を絞った探索で案が 0 件のとき、画面に内訳を出すために使う。
 */

export type ExclusionCause =
  /** 核に一方通行の橋がある（1 本切ると網が分かれる。Boesch–Tindell） */
  | 'oneWayBridge'
  /** 主車路が行き止まりの枝にあり、一方通行では回れない */
  | 'oneWayDeadEnd'
  /** 入口だけ・出口だけの出入口の向きのために回れない */
  | 'oneWayFixedEntrance'
  /** 向き付けの探索の手数の上限までに解が見つからない */
  | 'oneWaySearchLimit'
  /** 車いす使用者用区画が必要数に足りない */
  | 'accessible';

export const EXCLUSION_CAUSES: readonly ExclusionCause[] = [
  'oneWayBridge',
  'oneWayDeadEnd',
  'oneWayFixedEntrance',
  'oneWaySearchLimit',
  'accessible',
];

/** 画面の内訳の見出し */
export const EXCLUSION_CAUSE_LABEL: Record<ExclusionCause, string> = {
  oneWayBridge: '一方通行の橋がある（1 本切ると網が分かれる車路があり、回れる向きにできない）',
  oneWayDeadEnd: '一方通行の行き止まりがある（主車路が行き止まりの枝にあり、回れない）',
  oneWayFixedEntrance: '入口だけ・出口だけの出入口の向きのために回れない',
  oneWaySearchLimit: '一方通行の向きの組み合わせが多く、上限までに見つからない',
  accessible: '車いす使用者用区画が必要数に足りない',
};

/** 除外した案の警告（ONE_WAY_UNSOLVABLE）の文 */
export const ONE_WAY_CAUSE_MESSAGE: Record<Exclude<ExclusionCause, 'accessible'>, string> = {
  oneWayBridge:
    '一方通行の車路に、1 本切ると網が分かれる「橋」があり、すべての主車路に入口から来て出口へ抜けられる向きにできません（この案は候補から除きます）。',
  oneWayDeadEnd:
    '一方通行の主車路が行き止まりの枝にあり、入口から来て出口へ抜けられません（この案は候補から除きます）。',
  oneWayFixedEntrance:
    '入口だけ・出口だけの出入口の向きのために、すべての主車路に入口から来て出口へ抜けられる向きにできません（この案は候補から除きます）。',
  oneWaySearchLimit:
    '一方通行の向きの組み合わせを上限まで調べましたが、すべての主車路に入口から来て出口へ抜けられる向きが見つかりません（この案は候補から除きます）。',
};

export type ExclusionCounts = Record<ExclusionCause, number>;

export function emptyExclusionCounts(): ExclusionCounts {
  return {
    oneWayBridge: 0,
    oneWayDeadEnd: 0,
    oneWayFixedEntrance: 0,
    oneWaySearchLimit: 0,
    accessible: 0,
  };
}
