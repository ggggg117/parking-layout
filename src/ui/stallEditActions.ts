/**
 * 区画の手動編集の操作（地図のツールバー・キーボードから呼ぶ。DECISIONS Q2）。
 *
 *   - 選択：区画をクリック（タップ）すると選ぶ。Shift・Ctrl（⌘）を押しながら、または「複数選択」を
 *     オンにしてタップすると、選択に足す・外す
 *   - 削除：区画の跡を記録する（再計算でも区画を置かない）
 *   - 種類の変更：種類を変えた区画は自動でロックする
 *   - ロック・ロックの解除：ロックした区画は再計算でもそのまま残す
 *   - リセット：手動編集をすべて取り消す（Undo できる）
 *
 * 手動編集は Undo/Redo の対象（projectStore）。選択は対象外（uiStore）。
 */

import type { Stall, StallKind } from '../domain/types';
import { sameFootprint } from '../layout/edits';
import { useProjectStore } from '../store/projectStore';
import { useUiStore } from '../store/uiStore';
import { currentEffectivePlan } from './effectivePlans';

/** 選択している区画の id（区画を選んでいなければ空） */
export function selectedStallIds(): string[] {
  const sel = useUiStore.getState().selection;
  return sel?.kind === 'stalls' ? sel.ids : [];
}

/** 選択している区画（手動編集を反映した、選択中の案の区画） */
export function selectedStalls(): Stall[] {
  const ids = new Set(selectedStallIds());
  if (ids.size === 0) return [];
  return currentEffectivePlan()?.stalls.filter((s) => ids.has(s.id)) ?? [];
}

function selectStalls(ids: string[]): void {
  useUiStore.getState().setSelection(ids.length > 0 ? { kind: 'stalls', ids } : null);
}

/**
 * 区画をクリック（タップ）したとき。additive なら選択に足す・外す。そうでなければ、その区画だけを選ぶ
 * （選んでいる区画を 1 つだけ選んでいるときにもう一度押すと、選択を外す）
 */
export function clickStall(id: string, additive: boolean): void {
  const cur = selectedStallIds();
  if (additive) {
    selectStalls(cur.includes(id) ? cur.filter((x) => x !== id) : [...cur, id]);
    return;
  }
  selectStalls(cur.length === 1 && cur[0] === id ? [] : [id]);
}

export function clearStallSelection(): void {
  if (useUiStore.getState().selection?.kind === 'stalls') selectStalls([]);
}

/** 選択から、いまの案にない区画を外す（Undo・再計算・案の切り替えの後） */
export function pruneStallSelection(existing: readonly Stall[]): void {
  const cur = selectedStallIds();
  if (cur.length === 0) return;
  const ids = new Set(existing.map((s) => s.id));
  const next = cur.filter((x) => ids.has(x));
  if (next.length !== cur.length) selectStalls(next);
}

/** ロックの基準（はじめてロックするときの、選択中の案の軸の角度と駐車角度） */
function basis(): { axisDeg: number; stallAngleDeg: 90 | 60 | 45 } | null {
  const plan = currentEffectivePlan();
  return plan ? { axisDeg: plan.axisDeg, stallAngleDeg: plan.stallAngleDeg } : null;
}

/** 選択している区画を削除する。削除したら true */
export function deleteSelectedStalls(): boolean {
  const stalls = selectedStalls();
  if (stalls.length === 0) return false;
  useProjectStore.getState().deleteStalls(stalls);
  selectStalls([]);
  return true;
}

/** 選択している区画の種類を変える（自動でロックする） */
export function setSelectedKind(kind: StallKind): void {
  const stalls = selectedStalls();
  const b = basis();
  if (stalls.length === 0 || !b) return;
  selectStalls(useProjectStore.getState().lockStalls(stalls, b, kind));
}

/** 選択している区画をロックする */
export function lockSelected(): void {
  const stalls = selectedStalls().filter((s) => !s.locked);
  const b = basis();
  if (stalls.length === 0 || !b) return;
  const ids = useProjectStore.getState().lockStalls(stalls, b);
  const keep = selectedStalls()
    .filter((s) => s.locked)
    .map((s) => s.id);
  selectStalls([...keep, ...ids]);
}

/** 選択している区画のロックを外す（案の同じ位置の区画に戻る。案になければ消える） */
export function unlockSelected(): void {
  const stalls = selectedStalls().filter((s) => s.locked);
  if (stalls.length === 0) return;
  const others = selectedStallIds().filter((id) => !stalls.some((s) => s.id === id));
  useProjectStore.getState().unlockStalls(stalls.map((s) => s.id));
  const after = currentEffectivePlan()?.stalls ?? [];
  const back = after
    .filter((a) => stalls.some((s) => sameFootprint(s.polygon, a.polygon)))
    .map((a) => a.id);
  selectStalls([...others, ...back]);
}

/** 手動編集をすべて取り消す（DECISIONS Q2。Undo できる） */
export function resetEdits(): void {
  useProjectStore.getState().resetEdits();
  selectStalls([]);
}
