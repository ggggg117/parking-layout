/**
 * 図面（DXF）の取り込みの操作（設計書 M7 §6）：ファイルを開く、ダイアログの状態を作る、取り込む。
 * 読み取り・置き方の計算は src/import の純粋関数に任せる。
 */

import { IMPORT, type LengthUnit } from '../config/import';
import type { Standards } from '../config/standards';
import { createPolygonBuilding } from '../domain/building';
import type { Project } from '../domain/project';
import type { Exclusion, PlaneZone, Ring } from '../domain/types';
import { nearestZoneByOrigin } from '../geo/projection';
import { defaultLayerAssignment, type Assignment } from '../import/assign';
import {
  buildDrawing,
  estimateUnit,
  readDxf,
  type DrawingBuild,
  type DxfDocument,
} from '../import/dxf';
import { nameKey } from '../import/dxf/parse';
import { guessCoordMode } from '../import/placement';
import { planImport, type ImportPlan } from '../import/plan';
import { useImportStore, type ImportSession, type UnitSource } from '../store/importStore';
import { useProjectStore, type ImportPayload } from '../store/projectStore';
import { useUiStore } from '../store/uiStore';
import { runZoneDetection } from './siteActions';

/** 文書と「1 単位の長さ」ごとの読み取りの結果（単位を戻したときに作り直さない） */
const builds = new WeakMap<DxfDocument, Map<number, DrawingBuild>>();

export function cachedBuild(doc: DxfDocument, metersPerUnit: number): DrawingBuild {
  let m = builds.get(doc);
  if (!m) {
    m = new Map();
    builds.set(doc, m);
  }
  let b = m.get(metersPerUnit);
  if (!b) {
    b = buildDrawing(doc, metersPerUnit);
    m.set(metersPerUnit, b);
  }
  return b;
}

export function metersPerUnitOf(s: Pick<ImportSession, 'unit' | 'scaleDen'>): number {
  return IMPORT.metersPerUnit[s.unit] * s.scaleDen;
}

/** 読み込んだファイルから、ダイアログの最初の状態を作る */
export function createSession(fileName: string, bytes: Uint8Array): ImportSession {
  const read = readDxf(bytes);
  const project = useProjectStore.getState().project;
  const mapCenter = useUiStore.getState().mapCenter;
  const zone: PlaneZone = project.site?.epsgZone ?? nearestZoneByOrigin(mapCenter[0], mapCenter[1]);
  const base: ImportSession = {
    fileName,
    sizeBytes: bytes.length,
    read,
    unit: 'mm',
    unitSource: 'unknown',
    scaleDen: 1,
    coordMode: 'local',
    zone,
    swapXY: false,
    layerAssign: {},
    shapeAssign: {},
    selectedShapeId: null,
    highlightIssue: null,
    confirming: false,
    align: null,
  };
  if (!read.ok) return base;
  const { doc, headerUnit } = read.file;
  let unit: LengthUnit = 'mm';
  let unitSource: UnitSource = 'unknown';
  if (headerUnit.kind === 'unit') {
    unit = headerUnit.unit;
    unitSource = 'header';
  } else {
    const est = estimateUnit(doc);
    if (est) {
      unit = est;
      unitSource = 'estimated';
    }
  }
  const build = cachedBuild(doc, IMPORT.metersPerUnit[unit]);
  const layerAssign: Record<string, Assignment> = {};
  for (const name of build.layers) {
    const l = doc.layers.get(nameKey(name));
    layerAssign[name] = defaultLayerAssignment(name, !!l && (l.off || l.frozen));
  }
  return {
    ...base,
    unit,
    unitSource,
    coordMode: guessCoordMode(build.shapes),
    layerAssign,
  };
}

export function openDxfBytes(fileName: string, bytes: Uint8Array): void {
  useImportStore.getState().open(createSession(fileName, bytes));
}

export async function openDxfFile(file: File): Promise<void> {
  const buf = await file.arrayBuffer();
  openDxfBytes(file.name, new Uint8Array(buf));
}

/** ダイアログの状態から取り込みの計画を作る */
export function currentPlan(s: ImportSession): { build: DrawingBuild; plan: ImportPlan } | null {
  if (!s.read.ok) return null;
  const build = cachedBuild(s.read.file.doc, metersPerUnitOf(s));
  const plan = planImport({
    build,
    layerAssign: s.layerAssign,
    shapeAssign: s.shapeAssign,
    coordMode: s.coordMode,
    zone: s.zone,
    swapXY: s.swapXY,
    project: useProjectStore.getState().project,
    mapCenter: useUiStore.getState().mapCenter,
  });
  return { build, plan };
}

/**
 * 置き換えるものの説明（なければ空）。除外エリアは、今のものを何件消すかを出す（M7-2 の確認での追加）
 */
export function replaceTexts(plan: ImportPlan): string[] {
  const out: string[] = [];
  if (plan.replaces.site)
    out.push('今の敷地は、図面の敷地に置き換わります（道路の辺・出入口の指定は消えます）。');
  if (plan.replaces.building) out.push('今の建物は、図面の建物に置き換わります。');
  if (plan.replaces.exclusions > 0)
    out.push(
      `今の除外エリア ${plan.replaces.exclusions} 件は削除されます（図面の除外エリア ${plan.groups.exclusion.length} 件を取り込みます）。`,
    );
  return out;
}

/** 置いた図形（系の平面直角座標、反時計回り） */
export interface PlacedShapes {
  site: Ring | null;
  building: Ring | null;
  exclusions: Ring[];
}

export interface CommitZone {
  zone: PlaneZone;
  zoneSource: Project['zoneSource'];
  /** 取り込んだあと、系番号を国土地理院の逆ジオコーダで判定し直す */
  detect: boolean;
}

/** 置いた図形をプロジェクトに書き込む（1 回の Undo で戻る）。ダイアログ・位置合わせを閉じる */
export function commitImport(
  plan: ImportPlan,
  placed: PlacedShapes,
  z: CommitZone,
  std: Standards,
): void {
  const st = useProjectStore.getState();
  const payload: ImportPayload = {};
  if (placed.site) payload.site = { outer: placed.site, zone: z.zone, zoneSource: z.zoneSource };
  if (placed.building) {
    const walkwayM = st.project.building?.walkwayM ?? std.defaults.walkwayM;
    payload.building = createPolygonBuilding(placed.building, walkwayM);
  }
  if (plan.groups.exclusion.length > 0) {
    payload.exclusions = placed.exclusions.map((polygon): Exclusion => ({
      id: crypto.randomUUID(),
      polygon,
    }));
  }
  st.applyImport(payload);

  const ui = useUiStore.getState();
  ui.setPlacing('none');
  ui.setSelectedExclusionId(null);
  if (payload.site) {
    ui.setDrawMode('editing');
    ui.setZoneDetection({ status: 'idle', result: null });
  }
  ui.setNotice(null);
  ui.requestFit();
  useImportStore.getState().close();
  if (z.detect) void runZoneDetection();
}

/**
 * ダイアログの設定のまま取り込む（平面直角座標の図面。独自の座標の図面は位置合わせ（alignActions）を通す）。
 * 取り込めなければ理由を返す
 */
export function applyDxfImport(std: Standards): string | null {
  const session = useImportStore.getState().session;
  if (!session) return '読み込んだ図面がありません。';
  const r = currentPlan(session);
  if (!r) return '図面を読めませんでした。';
  const { plan } = r;
  if (plan.blockers.length > 0) return '取り込めない状態です。';
  commitImport(
    plan,
    plan.placed,
    { zone: plan.targetZone, zoneSource: plan.zoneSource, detect: plan.detectZone },
    std,
  );
  return null;
}
