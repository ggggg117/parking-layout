/**
 * プロジェクト全体（入力・設定・手動編集・選択中の案）。JSON 保存のスキーマでもある。
 */

import { SCORING, type ScoringWeights } from '../config/scoring';
import type { DeepPartial, Standards } from '../config/standards';
import type {
  Building,
  Entrance,
  Exclusion,
  PlaneZone,
  Ring,
  Site,
  Stall,
  StallAngle,
} from './types';

/**
 * スキーマを変えたら上げ、export/projectFile.ts の migrate に移行処理を追加する。
 * 版 2（M7-1）：建物を「中心・回転・外形（長方形か多角形）・入口（辺と位置）」にした
 */
export const SCHEMA_VERSION = 2;

export interface Settings {
  /** STANDARDS との差分だけを持つ */
  standards: DeepPartial<Standards>;
  /** 探索する駐車角度 */
  stallAngles: StallAngle[];
  /** 評価の重み（設定画面で変えられる。DECISIONS P7） */
  scoring: ScoringWeights;
  pdfScale: 200 | 300 | 500;
}

/** ロックした区画の軸の角度と駐車角度（ロックがあるあいだは、探索をこれに固定する。DECISIONS Q2） */
export interface LockBasis {
  axisDeg: number;
  stallAngleDeg: StallAngle;
}

/** 手動編集（DECISIONS Q2） */
export interface ManualEdits {
  /** 再計算でもそのまま残す区画（種類を変えた区画は自動でロックする） */
  lockedStalls: Stall[];
  /** 削除した区画の跡（区画を置かない場所） */
  deletedFootprints: Ring[];
  /** ロックした区画の軸の角度と駐車角度。ロックがなければ null */
  lockBasis: LockBasis | null;
}

export function emptyEdits(): ManualEdits {
  return { lockedStalls: [], deletedFootprints: [], lockBasis: null };
}

export function hasEdits(e: ManualEdits): boolean {
  return e.lockedStalls.length > 0 || e.deletedFootprints.length > 0;
}

export interface Project {
  schemaVersion: number;
  /** 敷地。未作図なら null */
  site: Site | null;
  /** 系番号をどう決めたか */
  zoneSource: 'api' | 'fallback' | 'manual' | 'provisional';
  building: Building | null;
  entrances: Entrance[];
  exclusions: Exclusion[];
  /** 有料／無料（DECISIONS Q9） */
  feeCharged: boolean;
  settings: Settings;
  edits: ManualEdits;
  selectedPlanId: string | null;
}

export const DEFAULT_SETTINGS: Settings = {
  standards: {},
  stallAngles: [90, 60, 45],
  scoring: { ...SCORING },
  pdfScale: 200,
};

export function createEmptyProject(): Project {
  return {
    schemaVersion: SCHEMA_VERSION,
    site: null,
    zoneSource: 'provisional',
    building: null,
    entrances: [],
    exclusions: [],
    feeCharged: false,
    settings: structuredClone(DEFAULT_SETTINGS),
    edits: emptyEdits(),
    selectedPlanId: null,
  };
}

export function createSite(outer: Ring, zone: PlaneZone): Site {
  return {
    id: 'site',
    boundary: { outer, holes: [] },
    roadEdges: [],
    intersectionVertices: [],
    setbackM: 0,
    epsgZone: zone,
  };
}
