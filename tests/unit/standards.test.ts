/**
 * 基準値（config/standards.ts）のテスト。
 */

import { describe, expect, it } from 'vitest';
import {
  ACCESSIBLE_RULE_AT_LEAST_ONE,
  ACCESSIBLE_RULE_BARRIER_FREE_2024,
  STANDARDS,
  resolveStandards,
} from '../../src/config/standards';

describe('resolveStandards', () => {
  it('差分がなければ既定値と同じ', () => {
    expect(resolveStandards()).toEqual(STANDARDS);
  });

  it('入れ子の値を部分的に上書きできる', () => {
    const s = resolveStandards({
      stall: { standard: { w: 2.6 } },
      aisleWidth: { 90: { twoWay: 6.5 } },
    });
    expect(s.stall.standard).toEqual({ w: 2.6, l: 5.0 });
    expect(s.stall.kei).toEqual(STANDARDS.stall.kei);
    expect(s.aisleWidth[90]).toEqual({ twoWay: 6.5, oneWay: 5.0 });
    expect(s.aisleWidth[60]).toEqual(STANDARDS.aisleWidth[60]);
  });

  it('車いす使用者用区画のルールは丸ごと置き換える', () => {
    const s = resolveStandards({ accessibleCountRule: ACCESSIBLE_RULE_AT_LEAST_ONE });
    expect(s.accessibleCountRule).toEqual({ kind: 'atLeastOne' });
  });

  it('既定値そのものは変更されない', () => {
    const s = resolveStandards({ maxDeadEndLengthM: 20 });
    s.stall.standard.w = 99;
    expect(STANDARDS.maxDeadEndLengthM).toBe(15);
    expect(STANDARDS.stall.standard.w).toBe(2.5);
  });
});

describe('車いす使用者用区画の既定ルール（令和 6 年改正後の令第18条。DECISIONS Q12）', () => {
  it('200 台以下は 2/100、200 台超は 1/100 + 2', () => {
    expect(ACCESSIBLE_RULE_BARRIER_FREE_2024).toEqual({
      kind: 'tiered',
      tiers: [
        { upTo: 200, ratio: 0.02, add: 0 },
        { upTo: null, ratio: 0.01, add: 2 },
      ],
    });
  });
});
