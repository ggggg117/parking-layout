/**
 * 独自の座標の図面の位置合わせの操作（設計書 M7 §6、M7-3）：始める・動かす・回す・2 点で合わせる・
 * 確定・やめる・設定に戻る。計算は src/import/align の純粋関数に任せる。
 *
 * 位置合わせのあいだは uiStore.placing を 'align' にして、地図のほかの操作（敷地の編集・建物のドラッグ・
 * 選択）と、入力パネル・Undo を止める。プロジェクトには「確定」で初めて書き込む（1 回の Undo で戻る）。
 */

import { IMPORT } from '../config/import';
import type { Standards } from '../config/standards';
import { nearestZoneByOrigin, toLngLat } from '../geo/projection';
import { EPS_M, distance, type Vec2 } from '../geo/vec';
import {
  alignCenter,
  alignPoint,
  alignRing,
  identityAlign,
  nearestPoint,
  pinPoint,
  rezoneAlign,
  twoPointAlign,
  withRotation,
  type AlignTransform,
} from '../import/align';
import { boundsCenter, boundsOf } from '../import/dxf';
import { placePoint } from '../import/placement';
import { useImportStore, type AlignSession } from '../store/importStore';
import { useProjectStore } from '../store/projectStore';
import { useUiStore } from '../store/uiStore';
import { commitImport, currentPlan, type CommitZone, type PlacedShapes } from './importActions';

function alignSession(): AlignSession | null {
  return useImportStore.getState().session?.align ?? null;
}

/** 取り込む図形（位置合わせ前） */
export function baseRings(al: Pick<AlignSession, 'plan'>): Vec2[][] {
  const p = al.plan.placed;
  return [...(p.site ? [p.site] : []), ...(p.building ? [p.building] : []), ...p.exclusions];
}

/** 位置合わせ後の、取り込む図形 */
export function alignedShapes(al: Pick<AlignSession, 'plan' | 'transform'>): PlacedShapes {
  const p = al.plan.placed;
  const t = al.transform;
  return {
    site: p.site ? alignRing(p.site, t) : null,
    building: p.building ? alignRing(p.building, t) : null,
    exclusions: p.exclusions.map((r) => alignRing(r, t)),
  };
}

/** 2 点合わせで吸い付ける頂点（位置合わせ前の座標） */
export function snapCandidates(al: Pick<AlignSession, 'plan' | 'context'>): Vec2[] {
  return [...baseRings(al).flat(), ...al.context.flat()];
}

/**
 * 使わない線（薄く出して、2 点合わせで吸い付ける）。点が多すぎる図面では、動かすたびの描き直しが
 * 重くなるので出さない
 */
function contextLines(lines: Vec2[][]): Vec2[][] {
  const n = lines.reduce((k, l) => k + l.length, 0);
  return n <= IMPORT.alignContextMaxPoints ? lines : [];
}

/**
 * ダイアログから位置合わせに進む（独自の座標の図面）。背景を空中写真にする。
 * 進めなければ理由を返す
 */
export function startAlignment(): string | null {
  const session = useImportStore.getState().session;
  if (!session) return '読み込んだ図面がありません。';
  const r = currentPlan(session);
  if (!r) return '図面を読めませんでした。';
  const { plan, build } = r;
  if (plan.blockers.length > 0) return '取り込めない状態です。';
  const rings = baseRings({ plan });
  const b = boundsOf(rings.flat());
  if (!b) return '取り込む図形がありません。';
  const ui = useUiStore.getState();
  const align: AlignSession = {
    plan,
    context: contextLines(
      build.lines.map((l) => l.points.map((p) => placePoint(p, plan.placement))),
    ),
    transform: identityAlign(boundsCenter(b)),
    pick: { step: 'idle', d1: null, m1: null, d2: null },
    ratio: null,
    pickNote: null,
    prevBasemap: ui.basemap,
  };
  ui.setSelection(null);
  ui.setSelectedExclusionId(null);
  ui.setNotice(null);
  ui.setPlacing('align');
  ui.setBasemap('photo');
  useImportStore.getState().update({ align, confirming: false });
  return null;
}

/** 位置合わせの画面を閉じる（背景を戻す） */
function leaveAlignmentUi(al: AlignSession): void {
  const ui = useUiStore.getState();
  ui.setPlacing('none');
  ui.setBasemap(al.prevBasemap);
}

/** やめる：何も取り込まない */
export function cancelAlignment(): void {
  const al = alignSession();
  if (al) leaveAlignmentUi(al);
  useImportStore.getState().close();
}

/** 設定に戻る：ダイアログに戻る（割り当て・単位などをそのまま） */
export function backToImportDialog(): void {
  const al = alignSession();
  if (!al) return;
  leaveAlignmentUi(al);
  useImportStore.getState().update({ align: null });
}

export function setAlignTransform(transform: AlignTransform): void {
  useImportStore.getState().updateAlign({ transform });
}

/** 回転角を数値で決める（図形の中心は動かさない） */
export function setAlignRotation(deg: number): void {
  const al = alignSession();
  if (!al || !Number.isFinite(deg)) return;
  setAlignTransform(withRotation(al.transform, deg));
}

/** 初めの位置（取り込みのダイアログで決めた位置、回転なし）に戻す */
export function resetAlignment(): void {
  const al = alignSession();
  if (!al) return;
  useImportStore.getState().updateAlign({
    transform: identityAlign(al.transform.pivot),
    pick: { step: 'idle', d1: null, m1: null, d2: null },
    ratio: null,
    pickNote: null,
  });
}

/** 2 点合わせを始める・やめる */
export function startTwoPoint(): void {
  useImportStore.getState().updateAlign({
    pick: { step: 'd1', d1: null, m1: null, d2: null },
    ratio: null,
    pickNote: null,
  });
}

export function cancelTwoPoint(): void {
  useImportStore.getState().updateAlign({
    pick: { step: 'idle', d1: null, m1: null, d2: null },
    pickNote: null,
  });
}

/**
 * 2 点合わせで地図を押した（p は系 plan.targetZone の座標、snapM は頂点に吸い付ける距離 [m]）。
 * 図面の点 1 → 地図の点 1（ここで点 1 を重ねる）→ 図面の点 2 → 地図の点 2（向きをそろえる）の順
 */
export function pickAlignPoint(p: Vec2, snapM: number): void {
  const al = alignSession();
  if (!al) return;
  const update = useImportStore.getState().updateAlign;
  const { pick, transform } = al;
  const snap = (): Vec2 | null => {
    const base = snapCandidates(al);
    const moved = base.map((c) => alignPoint(c, transform));
    const hit = nearestPoint(moved, p, snapM);
    return hit ? (base[hit.index] ?? null) : null;
  };
  switch (pick.step) {
    case 'd1': {
      const d1 = snap();
      if (!d1) {
        update({ pickNote: '図形の頂点の近くを押してください。' });
        return;
      }
      update({ pick: { ...pick, step: 'm1', d1 }, pickNote: null });
      return;
    }
    case 'm1': {
      if (!pick.d1) return;
      update({
        transform: pinPoint(transform, pick.d1, p),
        pick: { ...pick, step: 'd2', m1: p },
        pickNote: null,
      });
      return;
    }
    case 'd2': {
      const d2 = snap();
      if (!d2) {
        update({ pickNote: '図形の頂点の近くを押してください。' });
        return;
      }
      if (pick.d1 && distance(d2, pick.d1) < EPS_M) {
        update({ pickNote: '点 1 とは別の頂点を押してください。' });
        return;
      }
      update({ pick: { ...pick, step: 'm2', d2 }, pickNote: null });
      return;
    }
    case 'm2': {
      if (!pick.d1 || !pick.m1 || !pick.d2) return;
      const res = twoPointAlign(transform, pick.d1, pick.d2, pick.m1, p);
      if (!res) {
        update({ pickNote: '地図の点 1 とは別の場所を押してください。' });
        return;
      }
      update({
        transform: res.transform,
        pick: { step: 'idle', d1: null, m1: null, d2: null },
        ratio: res.ratio,
        pickNote: null,
      });
      return;
    }
    case 'idle':
      return;
  }
}

/** 地図の 1px の長さ [m] から、頂点に吸い付ける距離 [m] */
export function snapDistanceM(mPerPx: number): number {
  return IMPORT.alignSnapPx * mPerPx;
}

/**
 * 確定：位置合わせした図形を取り込む。敷地を取り込むときは、図形の場所に原点が最も近い系で置き直し
 * （形は変えない）、取り込んだあとに逆ジオコーダで系を判定する
 */
export function commitAlignment(std: Standards): string | null {
  const al = alignSession();
  if (!al) return '位置合わせの途中ではありません。';
  const plan = al.plan;
  let transform = al.transform;
  let z: CommitZone = { zone: plan.targetZone, zoneSource: plan.zoneSource, detect: false };
  if (plan.placed.site) {
    const [lng, lat] = toLngLat(alignCenter(transform), plan.targetZone);
    const zone = nearestZoneByOrigin(lng, lat);
    transform = rezoneAlign(transform, plan.targetZone, zone);
    z = { zone, zoneSource: 'provisional', detect: true };
  } else if (!useProjectStore.getState().project.site) {
    return '敷地がありません。';
  }
  leaveAlignmentUi(al);
  commitImport(plan, alignedShapes({ plan, transform }), z, std);
  return null;
}
