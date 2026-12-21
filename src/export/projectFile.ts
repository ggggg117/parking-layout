/**
 * プロジェクトの保存と読み込み（JSON。仕様 9）。純粋関数。
 *
 * ファイルは { format, schemaVersion, savedAt, project, selectedResult }。
 * - project：入力・設定・手動編集・選んだ案の番号（Project）。読み込むと、これから探索し直す
 * - selectedResult：保存したときに選んでいた案（手動編集を反映したもの）。ほかのツールで使うための参考で、
 *   読み込みでは使わない（案は探索し直して、同じ番号の案を選ぶ）
 * 読み込むときは、スキーマのバージョンごとの移行（migrate）を通してから、形を確かめる。
 */

import { SCORING, type ScoringWeights } from '../config/scoring';
import {
  DEFAULT_SETTINGS,
  SCHEMA_VERSION,
  emptyEdits,
  type LockBasis,
  type ManualEdits,
  type Project,
  type Settings,
} from '../domain/project';
import { buildingFromV1, type BuildingV1 } from '../domain/building';
import type {
  Building,
  BuildingShape,
  BuildingSide,
  Entrance,
  Exclusion,
  LayoutResult,
  PlaneZone,
  Ring,
  Site,
  Stall,
  StallAngle,
  StallKind,
} from '../domain/types';
import { isSimpleRing, signedArea } from '../geo/polygon';
import { isPlaneZone } from '../geo/projection';
import type { Vec2 } from '../geo/vec';

export const PROJECT_FILE_FORMAT = 'parking-layout/project';

export interface ProjectFile {
  format: typeof PROJECT_FILE_FORMAT;
  schemaVersion: number;
  savedAt: string;
  project: Project;
  selectedResult: LayoutResult | null;
}

/** 読み込めないファイル（message は画面にそのまま出す） */
export class ProjectFileError extends Error {}

export function serializeProject(
  project: Project,
  selectedResult: LayoutResult | null,
  savedAt: Date,
): string {
  const file: ProjectFile = {
    format: PROJECT_FILE_FORMAT,
    schemaVersion: SCHEMA_VERSION,
    savedAt: savedAt.toISOString(),
    project: { ...project, schemaVersion: SCHEMA_VERSION },
    selectedResult,
  };
  return `${JSON.stringify(file, null, 2)}\n`;
}

type Rec = Record<string, unknown>;
const isRecord = (v: unknown): v is Rec => typeof v === 'object' && v !== null && !Array.isArray(v);

/** 形の誤り：path はファイルの中の場所（例：project.site.boundary.outer[2].x） */
function bad(path: string, what: string): never {
  throw new ProjectFileError(`プロジェクトのファイルの形が正しくありません（${path}：${what}）`);
}

function rec(v: unknown, path: string): Rec {
  if (!isRecord(v)) bad(path, 'オブジェクトではありません');
  return v;
}
function num(v: unknown, path: string): number {
  if (typeof v !== 'number' || !Number.isFinite(v)) bad(path, '数ではありません');
  return v;
}
function int(v: unknown, path: string): number {
  const n = num(v, path);
  if (!Number.isInteger(n) || n < 0) bad(path, '0 以上の整数ではありません');
  return n;
}
function str(v: unknown, path: string): string {
  if (typeof v !== 'string') bad(path, '文字列ではありません');
  return v;
}
function bool(v: unknown, path: string): boolean {
  if (typeof v !== 'boolean') bad(path, 'true か false ではありません');
  return v;
}
function arr(v: unknown, path: string): unknown[] {
  if (!Array.isArray(v)) bad(path, '配列ではありません');
  return v;
}
function oneOf<T extends string | number>(v: unknown, options: readonly T[], path: string): T {
  const found = options.find((o) => o === v);
  if (found === undefined) bad(path, `${options.join('・')} のどれでもありません`);
  return found;
}
function vec2(v: unknown, path: string): Vec2 {
  const r = rec(v, path);
  return { x: num(r.x, `${path}.x`), y: num(r.y, `${path}.y`) };
}
function ring(v: unknown, path: string, min = 3): Ring {
  const a = arr(v, path).map((p, i) => vec2(p, `${path}[${i}]`));
  if (a.length < min) bad(path, `頂点が ${min} 個未満です`);
  return a;
}

const ANGLES: readonly StallAngle[] = [90, 60, 45];
const KINDS: readonly StallKind[] = ['standard', 'kei', 'accessible'];
const SIDES: readonly BuildingSide[] = ['front', 'back', 'left', 'right'];
const ZONE_SOURCES: ReadonlyArray<Project['zoneSource']> = [
  'api',
  'fallback',
  'manual',
  'provisional',
];
const PDF_SCALES: ReadonlyArray<Settings['pdfScale']> = [200, 300, 500];

function zone(v: unknown, path: string): PlaneZone {
  const n = num(v, path);
  if (!isPlaneZone(n)) bad(path, '系番号（1〜19）ではありません');
  return n;
}

function site(v: unknown, path: string): Site {
  const r = rec(v, path);
  const b = rec(r.boundary, `${path}.boundary`);
  return {
    id: str(r.id, `${path}.id`),
    boundary: {
      outer: ring(b.outer, `${path}.boundary.outer`),
      holes: arr(b.holes ?? [], `${path}.boundary.holes`).map((h, i) =>
        ring(h, `${path}.boundary.holes[${i}]`),
      ),
    },
    roadEdges: arr(r.roadEdges, `${path}.roadEdges`).map((e, i) =>
      int(e, `${path}.roadEdges[${i}]`),
    ),
    intersectionVertices: arr(r.intersectionVertices ?? [], `${path}.intersectionVertices`).map(
      (e, i) => int(e, `${path}.intersectionVertices[${i}]`),
    ),
    setbackM: num(r.setbackM, `${path}.setbackM`),
    epsgZone: zone(r.epsgZone, `${path}.epsgZone`),
  };
}

function walkway(v: unknown, path: string): Building['walkwayM'] {
  const w = rec(v, path);
  return {
    front: num(w.front, `${path}.front`),
    back: num(w.back, `${path}.back`),
    left: num(w.left, `${path}.left`),
    right: num(w.right, `${path}.right`),
  };
}

function positive(v: unknown, path: string): number {
  const n = num(v, path);
  if (!(n > 0)) bad(path, '正の数ではありません');
  return n;
}

const SHAPE_KINDS: ReadonlyArray<BuildingShape['kind']> = ['rect', 'polygon'];

function shape(v: unknown, path: string): BuildingShape {
  const r = rec(v, path);
  const kind = oneOf(r.kind, SHAPE_KINDS, `${path}.kind`);
  if (kind === 'rect') {
    return {
      kind,
      widthM: positive(r.widthM, `${path}.widthM`),
      depthM: positive(r.depthM, `${path}.depthM`),
    };
  }
  const outline = ring(r.outline, `${path}.outline`);
  if (!(signedArea(outline) > 0)) bad(`${path}.outline`, '反時計回りの多角形ではありません');
  if (!isSimpleRing(outline)) bad(`${path}.outline`, '辺が交わっています');
  return { kind, outline };
}

function building(v: unknown, path: string): Building {
  const r = rec(v, path);
  const sh = shape(r.shape, `${path}.shape`);
  const edges = sh.kind === 'rect' ? 4 : sh.outline.length;
  const e = rec(r.entrance, `${path}.entrance`);
  const edgeIndex = int(e.edgeIndex, `${path}.entrance.edgeIndex`);
  if (edgeIndex < 0 || edgeIndex >= edges) {
    bad(`${path}.entrance.edgeIndex`, `外形の辺の番号（0〜${edges - 1}）ではありません`);
  }
  const t = num(e.t, `${path}.entrance.t`);
  if (t < 0 || t > 1) bad(`${path}.entrance.t`, '0〜1 ではありません');
  return {
    center: vec2(r.center, `${path}.center`),
    rotationDeg: num(r.rotationDeg, `${path}.rotationDeg`),
    shape: sh,
    entrance: { edgeIndex, t },
    walkwayM: walkway(r.walkwayM, `${path}.walkwayM`),
  };
}

/** 版 1 の建物（長方形・入口の面） */
function buildingV1(v: unknown, path: string): BuildingV1 {
  const r = rec(v, path);
  return {
    center: vec2(r.center, `${path}.center`),
    widthM: num(r.widthM, `${path}.widthM`),
    depthM: num(r.depthM, `${path}.depthM`),
    rotationDeg: num(r.rotationDeg, `${path}.rotationDeg`),
    entranceSide: oneOf(r.entranceSide, SIDES, `${path}.entranceSide`),
    walkwayM: walkway(r.walkwayM, `${path}.walkwayM`),
  };
}

function entrance(v: unknown, path: string): Entrance {
  const r = rec(v, path);
  return {
    id: str(r.id, `${path}.id`),
    edgeIndex: int(r.edgeIndex, `${path}.edgeIndex`),
    t: num(r.t, `${path}.t`),
    widthM: num(r.widthM, `${path}.widthM`),
    kind: oneOf(r.kind, ['in', 'out', 'both'] as const, `${path}.kind`),
  };
}

function exclusion(v: unknown, path: string): Exclusion {
  const r = rec(v, path);
  return { id: str(r.id, `${path}.id`), polygon: ring(r.polygon, `${path}.polygon`) };
}

function stall(v: unknown, path: string): Stall {
  const r = rec(v, path);
  return {
    id: str(r.id, `${path}.id`),
    kind: oneOf(r.kind, KINDS, `${path}.kind`),
    polygon: ring(r.polygon, `${path}.polygon`),
    angleDeg: oneOf(r.angleDeg, ANGLES, `${path}.angleDeg`),
    aisleId: str(r.aisleId, `${path}.aisleId`),
    rowId: str(r.rowId, `${path}.rowId`),
    number: num(r.number, `${path}.number`),
    locked: bool(r.locked, `${path}.locked`),
  };
}

function settings(v: unknown, path: string): Settings {
  const r = rec(v ?? {}, path);
  const scoringIn = rec(r.scoring ?? {}, `${path}.scoring`);
  const scoring: ScoringWeights = { ...SCORING };
  for (const k of Object.keys(SCORING) as Array<keyof ScoringWeights>) {
    if (scoringIn[k] !== undefined) scoring[k] = num(scoringIn[k], `${path}.scoring.${k}`);
  }
  const angles = arr(r.stallAngles ?? DEFAULT_SETTINGS.stallAngles, `${path}.stallAngles`).map(
    (a, i) => oneOf(a, ANGLES, `${path}.stallAngles[${i}]`),
  );
  return {
    // 基準値の差分は、読み込んだあと resolveStandards が既定値と合わせる（知らない項目は無視される）
    standards: structuredClone(rec(r.standards ?? {}, `${path}.standards`)),
    stallAngles: [...new Set(angles)],
    scoring,
    pdfScale:
      r.pdfScale === undefined
        ? DEFAULT_SETTINGS.pdfScale
        : oneOf(r.pdfScale, PDF_SCALES, `${path}.pdfScale`),
  };
}

function edits(v: unknown, path: string): ManualEdits {
  if (v === undefined) return emptyEdits();
  const r = rec(v, path);
  let lockBasis: LockBasis | null = null;
  if (r.lockBasis !== undefined && r.lockBasis !== null) {
    const b = rec(r.lockBasis, `${path}.lockBasis`);
    lockBasis = {
      axisDeg: num(b.axisDeg, `${path}.lockBasis.axisDeg`),
      stallAngleDeg: oneOf(b.stallAngleDeg, ANGLES, `${path}.lockBasis.stallAngleDeg`),
    };
  }
  const lockedStalls = arr(r.lockedStalls ?? [], `${path}.lockedStalls`).map((s, i) =>
    stall(s, `${path}.lockedStalls[${i}]`),
  );
  return {
    lockedStalls,
    deletedFootprints: arr(r.deletedFootprints ?? [], `${path}.deletedFootprints`).map((f, i) =>
      ring(f, `${path}.deletedFootprints[${i}]`),
    ),
    lockBasis: lockedStalls.length > 0 ? lockBasis : null,
  };
}

function project(v: unknown, path: string): Project {
  const r = rec(v, path);
  const s = r.site === null || r.site === undefined ? null : site(r.site, `${path}.site`);
  return {
    schemaVersion: SCHEMA_VERSION,
    site: s,
    zoneSource: oneOf(r.zoneSource ?? 'manual', ZONE_SOURCES, `${path}.zoneSource`),
    building:
      r.building === null || r.building === undefined
        ? null
        : building(r.building, `${path}.building`),
    entrances: arr(r.entrances ?? [], `${path}.entrances`).map((e, i) =>
      entrance(e, `${path}.entrances[${i}]`),
    ),
    exclusions: arr(r.exclusions ?? [], `${path}.exclusions`).map((e, i) =>
      exclusion(e, `${path}.exclusions[${i}]`),
    ),
    feeCharged: r.feeCharged === undefined ? false : bool(r.feeCharged, `${path}.feeCharged`),
    settings: settings(r.settings, `${path}.settings`),
    edits: edits(r.edits, `${path}.edits`),
    selectedPlanId:
      r.selectedPlanId === null || r.selectedPlanId === undefined
        ? null
        : str(r.selectedPlanId, `${path}.selectedPlanId`),
  };
}

/**
 * 版 1 → 2：建物を「中心・回転・外形・入口（辺と位置）」にする（DECISIONS M7-C）。
 * 長方形の形・入口・歩行帯の幅は変えない（入口のある面が正面になるので、歩行帯の値を移す）
 */
function migrateV1ToV2(raw: Rec): Rec {
  const p = rec(raw.project, 'project');
  const b =
    p.building === null || p.building === undefined
      ? null
      : buildingFromV1(buildingV1(p.building, 'project.building'));
  return { ...raw, schemaVersion: 2, project: { ...p, schemaVersion: 2, building: b } };
}

/**
 * スキーマのバージョンごとの移行。版を上げたら、ここに「版 n → n+1」の変換を足す
 * （domain/project.ts の SCHEMA_VERSION）
 */
export function migrate(raw: Rec): Rec {
  const v = raw.schemaVersion;
  if (typeof v !== 'number' || !Number.isInteger(v) || v < 1) {
    bad('schemaVersion', 'スキーマのバージョンがありません');
  }
  if (v > SCHEMA_VERSION) {
    throw new ProjectFileError(
      `このファイルは新しい版（スキーマ ${v}）で保存されています。この画面はスキーマ ${SCHEMA_VERSION} まで読み込めます`,
    );
  }
  let out = raw;
  if (out.schemaVersion === 1) out = migrateV1ToV2(out);
  return out;
}

/** ファイルの中身（JSON の文字列）から、プロジェクトを取り出す */
export function parseProjectFile(text: string): {
  project: Project;
  selectedResult: LayoutResult | null;
} {
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    throw new ProjectFileError('JSON として読めません');
  }
  if (!isRecord(raw) || raw.format !== PROJECT_FILE_FORMAT) {
    throw new ProjectFileError('このアプリで保存したプロジェクトのファイルではありません');
  }
  const m = migrate(raw);
  const p = project(m.project, 'project');
  const sel = isRecord(m.selectedResult) ? (m.selectedResult as unknown as LayoutResult) : null;
  return { project: p, selectedResult: sel };
}
