/**
 * プロジェクト全体（入力・設定・手動編集・選択中の案）。JSON 保存のスキーマでもある。
 */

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

/** スキーマを変えたら上げ、export/json.ts に移行処理を追加する */
export const SCHEMA_VERSION = 1;

export interface Settings {
  /** STANDARDS との差分だけを持つ */
  standards: DeepPartial<Standards>;
  /** 探索する駐車角度 */
  stallAngles: StallAngle[];
  pdfScale: 200 | 300 | 500;
}

/** 手動編集（DECISIONS Q2） */
export interface ManualEdits {
  /** 再計算でもそのまま残す区画 */
  lockedStalls: Stall[];
  /** 削除した区画の跡（区画を置かない場所） */
  deletedFootprints: Ring[];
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
    edits: { lockedStalls: [], deletedFootprints: [] },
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
