/**
 * 固定ケース（tests/fixtures/sites/*.json）の読み込み。座標は origin からの相対値で書いてある。
 */

import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { buildingFromV1 } from '../../src/domain/building';
import { createSite } from '../../src/domain/project';
import type {
  Building,
  BuildingSide,
  CandidateParams,
  Entrance,
  Exclusion,
  PlaneZone,
  Ring,
  Vec2,
} from '../../src/domain/types';
import type { LayoutInput } from '../../src/layout/pipeline';

type XY = [number, number];

export interface FixtureCase {
  id: string;
  params: CandidateParams;
  expected: { total: number; parkingAreaM2?: number };
}

/** M4 の期待値：手計算の最良案（コネクタ・行き止まり・車いす使用者用区画を含む完全評価の台数） */
export interface FixtureSearch {
  handBest: { params: CandidateParams; total: number };
  /** 角度付きの案の手計算（一方通行の向きを網全体から決めたときの台数。DECISIONS M4-Q1） */
  handAngled?: Array<{ params: CandidateParams; total: number }>;
}

interface FixtureRectBuilding {
  center: XY;
  widthM: number;
  depthM: number;
  rotationDeg: number;
  entranceSide: BuildingSide;
  walkwayM: Record<BuildingSide, number>;
}

interface FixturePolygonBuilding {
  center: XY;
  rotationDeg: number;
  outline: XY[];
  entrance: { edgeIndex: number; t: number };
  walkwayM: Record<BuildingSide, number>;
}

function fixtureBuilding(
  raw: FixtureRectBuilding | FixturePolygonBuilding,
  pt: (xy: XY) => Vec2,
): Building {
  if ('outline' in raw) {
    return {
      center: pt(raw.center),
      rotationDeg: raw.rotationDeg,
      shape: { kind: 'polygon', outline: raw.outline.map(([x, y]) => ({ x, y })) },
      entrance: { ...raw.entrance },
      walkwayM: { ...raw.walkwayM },
    };
  }
  return buildingFromV1({ ...raw, center: pt(raw.center), walkwayM: { ...raw.walkwayM } });
}

interface FixtureFile {
  name: string;
  summary: string;
  epsgZone: number;
  origin: XY;
  outer: XY[];
  roadEdges: number[];
  setbackM: number;
  /**
   * 長方形は版 1 の書き方（間口・奥行き・入口の面。buildingFromV1 で今の形にする）。
   * 多角形は outline（中心からのローカル座標、反時計回り）と entrance で書く
   */
  building: null | FixtureRectBuilding | FixturePolygonBuilding;
  entrances: Array<Omit<Entrance, 'id'>>;
  exclusions: XY[][];
  buildableAreaM2?: number;
  search?: FixtureSearch;
  cases: FixtureCase[];
}

export interface Fixture {
  name: string;
  summary: string;
  input: LayoutInput;
  buildableAreaM2?: number;
  search?: FixtureSearch;
  cases: FixtureCase[];
}

export const FIXTURE_DIR = join(__dirname, '..', 'fixtures', 'sites');

/**
 * @param shift 座標全体をずらす量（大きな座標での誤差の確認に使う）
 */
export function loadFixture(name: string, shift: Vec2 = { x: 0, y: 0 }): Fixture {
  const raw = JSON.parse(readFileSync(join(FIXTURE_DIR, `${name}.json`), 'utf8')) as FixtureFile;
  const [ox, oy] = raw.origin;
  const pt = ([x, y]: XY): Vec2 => ({ x: ox + x + shift.x, y: oy + y + shift.y });
  const outer: Ring = raw.outer.map(pt);
  const site = {
    ...createSite(outer, raw.epsgZone as PlaneZone),
    roadEdges: raw.roadEdges,
    setbackM: raw.setbackM,
  };
  const building: Building | null = raw.building ? fixtureBuilding(raw.building, pt) : null;
  const entrances: Entrance[] = raw.entrances.map((e, i) => ({ ...e, id: `e${i + 1}` }));
  const exclusions: Exclusion[] = raw.exclusions.map((r, i) => ({
    id: `x${i + 1}`,
    polygon: r.map(pt),
  }));
  return {
    name: raw.name,
    summary: raw.summary,
    input: { site, building, entrances, exclusions, feeCharged: false },
    ...(raw.buildableAreaM2 !== undefined ? { buildableAreaM2: raw.buildableAreaM2 } : {}),
    ...(raw.search ? { search: raw.search } : {}),
    cases: raw.cases,
  };
}

/** 名前が prefix で始まる固定ケースの一覧 */
export function fixtureNames(prefix: string): string[] {
  return readdirSync(FIXTURE_DIR)
    .filter((f) => f.startsWith(prefix) && f.endsWith('.json'))
    .map((f) => f.replace(/\.json$/, ''))
    .sort();
}
