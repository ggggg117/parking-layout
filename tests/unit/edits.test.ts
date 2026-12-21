/**
 * M5 の手動編集：Undo/Redo の履歴（projectStore）、区画の手動編集の操作、案への反映（layout/edits.ts）、
 * ロックした区画があるときの探索（軸の角度の固定・障害物）。
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createRectBuilding } from '../../src/domain/building';
import { LOCKED_SEARCH, SEARCH } from '../../src/config/search';
import { STANDARDS, resolveStandards } from '../../src/config/standards';
import { emptyEdits, type ManualEdits } from '../../src/domain/project';
import type { CandidateParams, LayoutResult, Ring, Stall } from '../../src/domain/types';
import { convexRingsOverlap } from '../../src/geo/polygon';
import { EPS_M } from '../../src/geo/vec';
import {
  applyEdits,
  facesAisle,
  sameFootprint,
  stallExtent,
  stallFitsKind,
  type EditContext,
} from '../../src/layout/edits';
import { localEvaluator } from '../../src/layout/localEvaluator';
import { placeCandidate } from '../../src/layout/pipeline';
import { runSearch } from '../../src/layout/search';
import { HISTORY, useProjectStore } from '../../src/store/projectStore';
import { loadFixture } from './fixtureLoader';

const rect = (x: number, y: number, w: number, h: number): Ring => [
  { x, y },
  { x: x + w, y },
  { x: x + w, y: y + h },
  { x, y: y + h },
];

const P90 = (axisDeg: number): CandidateParams => ({
  axisDeg,
  offsetM: 0,
  stallAngleDeg: 90,
  crossAisleMode: 'none',
});

describe('Undo/Redo の履歴（projectStore）', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-12-20T00:00:00Z'));
    const st = useProjectStore.getState();
    st.loadProject(useProjectStore.getInitialState().project);
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it('変更を元に戻し、やり直せる。新しい変更をするとやり直しは消える', () => {
    const st = () => useProjectStore.getState();
    expect(st().canUndo).toBe(false);
    st().setFeeCharged(true);
    st().setStallAngles([60]);
    expect(st().canUndo).toBe(true);
    st().undo();
    expect(st().project.settings.stallAngles).toEqual([90, 60, 45]);
    expect(st().project.feeCharged).toBe(true);
    expect(st().canRedo).toBe(true);
    st().redo();
    expect(st().project.settings.stallAngles).toEqual([60]);
    st().undo();
    st().undo();
    expect(st().project.feeCharged).toBe(false);
    expect(st().canUndo).toBe(false);
    // 新しい変更でやり直しは消える
    st().setFeeCharged(true);
    expect(st().canRedo).toBe(false);
  });

  it('値が変わらない操作は履歴に積まない', () => {
    const st = () => useProjectStore.getState();
    st().setFeeCharged(false);
    expect(st().canUndo).toBe(false);
  });

  it('同じ種類の連続した変更（ドラッグ）は、間隔が短ければ 1 つにまとめる', () => {
    const st = () => useProjectStore.getState();
    st().setSiteOuter(rect(0, 0, 30, 50), 9, 'manual');
    st().setBuilding(
      createRectBuilding({
        center: { x: 15, y: 25 },
        widthM: 10,
        depthM: 8,
        rotationDeg: 0,
        walkwayM: { front: 0, back: 0, left: 0, right: 0 },
      }),
    );
    st().updateBuilding({ center: { x: 15, y: 26 } });
    vi.advanceTimersByTime(HISTORY.coalesceMs / 2);
    st().updateBuilding({ center: { x: 15, y: 27 } });
    vi.advanceTimersByTime(HISTORY.coalesceMs / 2);
    st().updateBuilding({ center: { x: 15, y: 28 } });
    // 3 回の移動は 1 つ。戻すと置いた位置
    st().undo();
    expect(st().project.building?.center).toEqual({ x: 15, y: 25 });
    st().redo();
    // 間隔があけば別の操作
    vi.advanceTimersByTime(HISTORY.coalesceMs + 1);
    st().updateBuilding({ center: { x: 15, y: 29 } });
    st().undo();
    expect(st().project.building?.center).toEqual({ x: 15, y: 28 });
  });

  it('プロジェクトを読み込むと履歴は消える', () => {
    const st = () => useProjectStore.getState();
    st().setFeeCharged(true);
    st().loadProject(useProjectStore.getInitialState().project);
    expect(st().canUndo).toBe(false);
    expect(st().canRedo).toBe(false);
  });
});

describe('区画の手動編集の操作（projectStore）', () => {
  const stall = (id: string, x: number): Stall => ({
    id,
    kind: 'standard',
    polygon: rect(x, 0, 2.5, 5),
    angleDeg: 90,
    aisleId: 'a1',
    rowId: 'r1',
    number: 1,
    locked: false,
  });
  const basis = { axisDeg: 12, stallAngleDeg: 90 as const };

  beforeEach(() => {
    useProjectStore.getState().loadProject(useProjectStore.getInitialState().project);
  });

  it('ロックすると lk の番号を付けて記録し、最初のロックの軸の角度と駐車角度を記録する', () => {
    const st = () => useProjectStore.getState();
    const ids = st().lockStalls([stall('s1', 0), stall('s2', 2.5)], basis);
    expect(ids).toEqual(['lk1', 'lk2']);
    expect(st().project.edits.lockedStalls.map((s) => [s.id, s.locked])).toEqual([
      ['lk1', true],
      ['lk2', true],
    ]);
    expect(st().project.edits.lockBasis).toEqual(basis);
    // 2 回目のロックでは基準を変えない
    const more = st().lockStalls([stall('s3', 5)], { axisDeg: 40, stallAngleDeg: 60 });
    expect(more).toEqual(['lk3']);
    expect(st().project.edits.lockBasis).toEqual(basis);
  });

  it('種類を変えるとロックする。ロックした区画の種類を変えても id は変えない', () => {
    const st = () => useProjectStore.getState();
    const [id] = st().lockStalls([stall('s1', 0)], basis, 'kei');
    expect(st().project.edits.lockedStalls[0]?.kind).toBe('kei');
    const locked = st().project.edits.lockedStalls[0] as Stall;
    expect(st().lockStalls([locked], basis, 'accessible')).toEqual([id]);
    expect(st().project.edits.lockedStalls).toHaveLength(1);
    expect(st().project.edits.lockedStalls[0]?.kind).toBe('accessible');
  });

  it('ロックを外すと、ロックがなくなれば基準も消す。削除は跡を記録し、ロックも外す', () => {
    const st = () => useProjectStore.getState();
    const [a, b] = st().lockStalls([stall('s1', 0), stall('s2', 2.5)], basis);
    st().unlockStalls([a as string]);
    expect(st().project.edits.lockBasis).toEqual(basis);
    const lb = st().project.edits.lockedStalls.find((s) => s.id === b) as Stall;
    st().deleteStalls([lb, stall('s9', 10)]);
    expect(st().project.edits.lockedStalls).toHaveLength(0);
    expect(st().project.edits.lockBasis).toBeNull();
    expect(st().project.edits.deletedFootprints).toHaveLength(2);
  });

  it('リセットで手動編集を空にする。Undo で戻せる', () => {
    const st = () => useProjectStore.getState();
    st().lockStalls([stall('s1', 0)], basis);
    st().deleteStalls([stall('s2', 5)]);
    st().resetEdits();
    expect(st().project.edits).toEqual(emptyEdits());
    st().undo();
    expect(st().project.edits.lockedStalls).toHaveLength(1);
    expect(st().project.edits.deletedFootprints).toHaveLength(1);
  });
});

describe('区画の寸法と車路', () => {
  it('同じ位置：頂点の順と始点に関係なく、1cm 以内', () => {
    const a = rect(0, 0, 2.5, 5);
    const b = [...a.slice(2), ...a.slice(0, 2)].map((p) => ({ x: p.x + 0.004, y: p.y }));
    expect(sameFootprint(a, b)).toBe(true);
    expect(sameFootprint(a, rect(0.05, 0, 2.5, 5))).toBe(false);
  });

  it('角度付きの区画（平行四辺形）の幅は前辺の幅 P·sinθ、長さは長い辺', () => {
    // 60°：前辺のピッチ P = 2.5 / sin60°、長い辺は奥行き 5.58 の方向
    const s = Math.sin(Math.PI / 3);
    const P = 2.5 / s;
    const D = 5.58;
    const side = { x: D / Math.tan(Math.PI / 3), y: D };
    const poly: Ring = [
      { x: 0, y: 0 },
      { x: P, y: 0 },
      { x: P + side.x, y: side.y },
      { x: side.x, y: side.y },
    ];
    const e = stallExtent(poly);
    expect(e.widthM).toBeCloseTo(2.5, 6);
    expect(e.lengthM).toBeCloseTo(D / s, 6);
    expect(stallFitsKind(poly, 'standard', STANDARDS)).toBe(true);
    // 車いす使用者用（3.5m）には幅が足りない
    expect(stallFitsKind(poly, 'accessible', STANDARDS)).toBe(false);
  });

  it('区画の辺の外側すぐに車路があるか', () => {
    const aisle = {
      id: 'a',
      kind: 'main' as const,
      centerline: [
        { x: 0, y: 8 },
        { x: 30, y: 8 },
      ],
      widthM: 6,
      oneWay: false,
    };
    expect(facesAisle(rect(0, 0, 2.5, 5), [aisle])).toBe(true);
    expect(facesAisle(rect(0, -2, 2.5, 5), [aisle])).toBe(false);
  });
});

describe('applyEdits：手動編集を案に反映する', () => {
  const fx = loadFixture('rect_30x50');
  const plan: LayoutResult = placeCandidate(fx.input, P90(0), STANDARDS).result;
  const ctx: EditContext = {
    site: fx.input.site,
    building: fx.input.building,
    feeCharged: false,
    std: STANDARDS,
  };
  const edits = (e: Partial<ManualEdits>): ManualEdits => ({ ...emptyEdits(), ...e });
  const nth = (i: number): Stall => plan.stalls[i] as Stall;

  it('前提：rect_30x50・軸 0°・横断車路なしは 72 台', () => {
    expect(plan.metrics.total).toBe(72);
  });

  it('手動編集がなければ、案をそのまま返す', () => {
    expect(applyEdits(plan, emptyEdits(), ctx)).toBe(plan);
  });

  it('削除した跡の区画を除き、番号を 1 から振り直す。集計も計算し直す', () => {
    const r = applyEdits(plan, edits({ deletedFootprints: [nth(10).polygon] }), ctx);
    expect(r.metrics.total).toBe(71);
    expect(r.scoreVector[0]).toBe(71);
    expect(r.stalls.map((s) => s.number)).toEqual(Array.from({ length: 71 }, (_, i) => i + 1));
    expect(r.stalls.some((s) => s.id === nth(10).id)).toBe(false);
    expect(r.edited).toBe(true);
    // 駐車場の面積は区画 1 台分（12.5㎡）減る
    expect(r.metrics.parkingAreaM2).toBeCloseTo(plan.metrics.parkingAreaM2 - 12.5, 3);
  });

  it('同じ位置にロックした区画は置き換え、番号を保つ。軽自動車は上限の割合を超えると知らせる', () => {
    const locked: Stall = { ...nth(5), id: 'lk1', kind: 'kei', locked: true };
    const r = applyEdits(plan, edits({ lockedStalls: [locked] }), ctx);
    expect(r.metrics.total).toBe(72);
    expect(r.metrics.kei).toBe(1);
    const s = r.stalls.find((x) => x.id === 'lk1');
    expect(s?.number).toBe(nth(5).number);
    expect(s?.locked).toBe(true);
    // 既定の割合は 0（軽自動車の区画を置かない）→ 1 台でも超える
    expect(r.warnings.map((w) => w.code)).toContain('KEI_RATIO_EXCEEDED');
    // 割合を 10% にすると超えない
    const std10 = resolveStandards({ keiRatioDefault: 0.1 });
    const r10 = applyEdits(plan, edits({ lockedStalls: [locked] }), { ...ctx, std: std10 });
    expect(r10.warnings.map((w) => w.code)).not.toContain('KEI_RATIO_EXCEEDED');
  });

  it('幅 2.5m の区画を車いす使用者用にすると、寸法が足りないと知らせる', () => {
    const locked: Stall = { ...nth(0), id: 'lk1', kind: 'accessible', locked: true };
    const r = applyEdits(plan, edits({ lockedStalls: [locked] }), ctx);
    expect(r.metrics.accessible).toBe(1);
    const w = r.warnings.find((x) => x.code === 'STALL_TOO_SMALL');
    expect(w?.targetIds).toEqual(['lk1']);
  });

  it('位置のずれたロックした区画は、重なる案の区画を除いて加える', () => {
    const shifted = nth(3).polygon.map((p) => ({ x: p.x + 1.25, y: p.y }));
    const locked: Stall = { ...nth(3), id: 'lk1', polygon: shifted, locked: true };
    const r = applyEdits(plan, edits({ lockedStalls: [locked] }), ctx);
    // 重なる 2 台を除き、1 台を加える
    expect(r.metrics.total).toBe(71);
    const others = r.stalls.filter((s) => s.id !== 'lk1');
    expect(others.some((s) => convexRingsOverlap(s.polygon, shifted, EPS_M))).toBe(false);
  });

  it('車路に面していないロックした区画は、残したうえで知らせる', () => {
    // 案の区画はすべて車路に面している
    expect(plan.stalls.every((s) => facesAisle(s.polygon, plan.aisles))).toBe(true);
    // 車路から離れた場所に置く
    const locked: Stall = { ...nth(0), id: 'lk1', polygon: rect(100, 100, 2.5, 5), locked: true };
    const r = applyEdits(plan, edits({ lockedStalls: [locked] }), ctx);
    expect(r.stalls.some((s) => s.id === 'lk1')).toBe(true);
    expect(r.warnings.find((w) => w.code === 'LOCKED_STALL_ORPHAN')?.targetIds).toEqual(['lk1']);
  });
});

describe('ロックした区画があるときの探索（DECISIONS Q2）', () => {
  const fx = loadFixture('rect_30x50');

  it('軸の角度を固定すると、すべての案がその角度。ロックした区画と削除の跡には区画を置かない', async () => {
    const plan = placeCandidate(fx.input, P90(0), STANDARDS).result;
    const locked: Stall = { ...(plan.stalls[0] as Stall), id: 'lk1', locked: true };
    const deleted = (plan.stalls[20] as Stall).polygon;
    const input = {
      ...fx.input,
      edits: { lockedStalls: [locked], deletedFootprints: [deleted], lockBasis: null },
    };
    const { evaluator } = localEvaluator(input, STANDARDS);
    const res = await runSearch(input.site, input.building, STANDARDS, evaluator, {
      stallAngles: [90],
      concurrency: 1,
      buildableAreaM2: fx.buildableAreaM2 ?? 1500,
      params: { ...SEARCH, ...LOCKED_SEARCH },
      fixedAxisDeg: 0,
    });
    expect(res.plans.length).toBeGreaterThan(1);
    for (const p of res.plans) {
      expect(p.axisDeg).toBe(0);
      for (const s of p.stalls) {
        expect(convexRingsOverlap(s.polygon, locked.polygon, EPS_M)).toBe(false);
        expect(convexRingsOverlap(s.polygon, deleted, EPS_M)).toBe(false);
      }
    }
  });
});
