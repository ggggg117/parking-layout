/**
 * 探索と動線の検証の計算上のパラメータ（法規の基準値ではない。基準値は standards.ts）。
 * 仕様 7.4 の値と、実装で決めた値（理由をコメントに書く）。
 */

import type { StallAngle } from '../domain/types';

export interface SearchParams {
  /** 粗い探索の軸の角度の刻み [deg]（仕様 7.4：5°） */
  coarseAngleStepDeg: number;
  /** 敷地・建物の辺の角度を候補に加えるとき、既存の角度とこの差以内なら重複として除く [deg] */
  angleDedupDeg: number;
  /** 多角形の建物の辺の角度を軸の候補に加えるとき、対象にする辺の長さの下限 [m]（DECISIONS M7-1） */
  buildingAxisMinEdgeM: number;
  /** 多角形の建物の辺から加える軸の角度の数の上限（長い辺から順に） */
  buildingAxisMaxCount: number;
  /** 細かい探索で前後を探す、上位の角度の数（仕様 7.4：上位 10 角度） */
  refineTopAngles: number;
  /** 細かい探索の範囲と刻み [deg]（仕様 7.4：±4° を 1° 刻み） */
  refineAngleRangeDeg: number;
  refineAngleStepDeg: number;
  /** 開始位置の刻み [m]（仕様 7.4：0.5m） */
  coarseOffsetStepM: number;
  /** 上位の候補の開始位置の前後を探す刻み [m]（仕様 7.4：0.1m）と範囲 [m] */
  refineOffsetStepM: number;
  refineOffsetRangeM: number;
  /** 開始位置を細かく探す候補の数（駐車角度ごと） */
  refineOffsetTop: number;
  /**
   * 完全評価をする開始位置の数（軸の角度と横断車路のモードの組ごと、配置直後の台数の多い順）。
   * 配置直後の台数が同じでも、コネクタ・行き止まりの処理の後の台数は開始位置で変わるため、1 つに絞らない
   */
  fullOffsetsPerAxisMode: number;
  /** 完全評価（動線・車いす・評価）をする候補の数の上限（性能のための打ち切り。駐車角度ごと） */
  maxFullEvaluations: number;
  /** 2 番目以降の開始位置の完全評価の上限（駐車角度ごと。1 巡目で暫定 3 位に近かった組だけ） */
  maxExtraFullEvaluations: number;
  /** 上位 3 案の軸の角度の差の下限 [deg]（仕様 7.7：10°） */
  diversityDeg: number;
  /** 案の数（仕様：上位 3 案） */
  planCount: number;
  /** Worker に 1 回で渡す候補の数（設計書 §5.10：50 件程度） */
  batchSize: number;
  /** 完全評価の 1 回のバッチの大きさ（1 件が重いので小さくする） */
  fullBatchSize: number;
  /** Worker の数の上限（設計書 §5.10：hardwareConcurrency − 1、最大 8） */
  maxWorkers: number;
}

export const SEARCH: SearchParams = {
  coarseAngleStepDeg: 5,
  angleDedupDeg: 0.5,
  buildingAxisMinEdgeM: 5,
  buildingAxisMaxCount: 4,
  refineTopAngles: 10,
  refineAngleRangeDeg: 4,
  refineAngleStepDeg: 1,
  coarseOffsetStepM: 0.5,
  refineOffsetStepM: 0.1,
  refineOffsetRangeM: 0.4,
  refineOffsetTop: 12,
  fullOffsetsPerAxisMode: 3,
  maxFullEvaluations: 160,
  maxExtraFullEvaluations: 40,
  diversityDeg: 10,
  planCount: 3,
  batchSize: 50,
  fullBatchSize: 4,
  maxWorkers: 8,
};

/**
 * 探索の Worker を待つ時間の上限。読み込みに失敗しても error の知らせが来ない場合や、応答しなくなった場合に、
 * 「計算中」のまま止まらないようにする（DECISIONS S-1）
 */
export interface WorkerParams {
  /** 作った Worker が最初の呼び出し（ping）に答えるまでの上限 [ms]（スクリプトの読み込みを含む） */
  startTimeoutMs: number;
  /** 1 回の呼び出し（準備・候補のバッチの評価）の上限 [ms]。通常は 1 秒未満なので大きく取る */
  callTimeoutMs: number;
}

export const WORKER: WorkerParams = {
  startTimeoutMs: 20_000,
  callTimeoutMs: 60_000,
};

export interface CirculationParams {
  /** コネクタの幅を狭めるときの刻み [m]（DECISIONS Q7：通れる最大の幅を探す） */
  connectorWidthStepM: number;
  /** 通れる空間を w/2 だけ縮めるとき、この分だけ縮める量を減らす [m]（幅 4m の竿に幅 4m のコネクタを通すため） */
  connectorErodeTolM: number;
  /** 回転の検証で、円弧を分ける最大の角度 [deg] */
  turnArcStepDeg: number;
  /** 回転の検証をする曲がりの角度の範囲 [deg]（ほぼ直進とほぼ U ターンは除く） */
  turnMinDeg: number;
  turnMaxDeg: number;
  /** 車いす使用者用区画の置き換えを繰り返す上限（設計書 R5） */
  accessibleMaxIterations: number;
  /**
   * 一方通行の向き付けを網全体から探すとき、評価関数で比べる向き付けの最大数（DECISIONS M4-Q1）。
   * 基準（交互）に近い側と、基準を反転した側から半分ずつ集める
   */
  orientationMaxSolutions: number;
  /** 向き付けの探索の手数の上限（片側ごと。1 手ごとに強連結かを調べる） */
  orientationMaxSteps: number;
}

export const CIRCULATION: CirculationParams = {
  connectorWidthStepM: 0.5,
  connectorErodeTolM: 0.01,
  turnArcStepDeg: 15,
  turnMinDeg: 5,
  turnMaxDeg: 175,
  accessibleMaxIterations: 5,
  orientationMaxSolutions: 4,
  orientationMaxSteps: 2000,
};

/**
 * ロックした区画があるときの探索（DECISIONS Q2：軸の角度と駐車角度をロックした区画に固定する）。
 * 軸の角度が 1 つになるので、上位 3 案の角度の差の条件を外し、開始位置を多めに完全評価する
 */
export const LOCKED_SEARCH: Pick<SearchParams, 'diversityDeg' | 'fullOffsetsPerAxisMode'> = {
  diversityDeg: 0,
  fullOffsetsPerAxisMode: 8,
};

/**
 * 軽自動車の列の置き方（DECISIONS Q3・P8。計算上のパラメータ）。
 * 軽の列は、標準の列を積んだ先の余りに、島ごとに maxRows 本まで置く（余りの帯の 1 本、または
 * 軽だけのダブル。本数を増やすと探索が遅くなる）
 */
export const KEI_LAYOUT = {
  maxRows: 2,
} as const;

/** 探索する駐車角度の既定値（仕様 7.4。設定で絞り込める） */
export const DEFAULT_STALL_ANGLES: StallAngle[] = [90, 60, 45];
