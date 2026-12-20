/**
 * 車いす使用者用区画（仕様 7.6、設計書 §5.8、DECISIONS Q5・Q12）。純粋関数。
 *
 * - 必要数は accessibleCountRule で決める（台数 0 なら 0）。
 * - 建物の入口までの経路が車路を横切らない区画を優先し、その中で歩行距離の短い区画から置き換える。
 * - 置き換えは列の区間の中で行う：車いす使用者用区画は幅が広いので、区間の余りで足りなければ、
 *   建物の入口から遠い側の隣の区画を削除してから詰める（区間の中央にそろえ直す）。
 * - 角度付きの列では、90° の W × L の長方形を置く（Q5）。区間の中で占める幅は W + L·cotθ。
 */

import type { AccessibleRule } from '../config/standards';
import { distance, type Vec2 } from '../geo/vec';
import { slotPositions, slotWidthU, slotsFit, type IslandFrame, type RowLayout } from './packer';

/** 車いす使用者用区画の必要数（DECISIONS Q12） */
export function requiredAccessible(total: number, rule: AccessibleRule): number {
  if (total <= 0) return 0;
  if (rule.kind === 'atLeastOne') return 1;
  const tier = rule.tiers.find((t) => t.upTo === null || total <= t.upTo) ?? rule.tiers.at(-1);
  if (!tier) return 0;
  // 2/100 × 150 = 3.0000000000000004 のような誤差で切り上げすぎないようにする
  return Math.ceil(total * tier.ratio - 1e-9) + tier.add;
}

/**
 * 列の区間 ii の index 番目の標準の区画を、車いす使用者用区画に置き換える。
 * 収まらなければ、隣の標準の区画のうち target から遠い方を削除して詰める。置き換えられなければ false。
 */
export function convertSlot(
  frame: IslandFrame,
  layout: RowLayout,
  ii: number,
  index: number,
  target: Vec2,
): boolean {
  if (!frame.accessible.fits) return false;
  const ri = layout.intervals[ii];
  if (!ri || ri.slots[index] !== 'standard') return false;
  const slots = [...ri.slots];
  slots[index] = 'accessible';
  let k = index;
  const { strip } = layout.row;
  const center = (j: number): Vec2 => {
    const xs = slotPositions(frame, ri.iv, slots);
    const x0 = xs[j] as number;
    return frame.toWorld({
      x: x0 + slotWidthU(frame, slots[j] ?? 'standard') / 2,
      y: strip.yFront,
    });
  };
  while (!slotsFit(frame, ri.iv, slots)) {
    let left = -1;
    for (let j = k - 1; j >= 0; j--) {
      if (slots[j] === 'standard') {
        left = j;
        break;
      }
    }
    let right = -1;
    for (let j = k + 1; j < slots.length; j++) {
      if (slots[j] === 'standard') {
        right = j;
        break;
      }
    }
    if (left < 0 && right < 0) return false;
    let pick = left < 0 ? right : right < 0 ? left : -1;
    if (pick < 0) {
      pick = distance(center(left), target) >= distance(center(right), target) ? left : right;
    }
    slots.splice(pick, 1);
    if (pick < k) k--;
  }
  ri.slots = slots;
  return true;
}

/** 列の区間 ii の index 番目の車いす使用者用区画を、標準の区画に戻す（必要数が減ったとき） */
export function revertSlot(layout: RowLayout, ii: number, index: number): boolean {
  const ri = layout.intervals[ii];
  if (!ri || ri.slots[index] !== 'accessible') return false;
  const slots = [...ri.slots];
  slots[index] = 'standard';
  ri.slots = slots;
  return true;
}
