/**
 * 取り込む図形の割り当て（設計書 M7 §6、DECISIONS M7-D・M7-E）。純粋関数。
 *
 *   - 割り当てはレイヤーごとに決め、図形ごとにも変えられる（図形ごとの割り当てが優先）
 *   - レイヤーの初期値は名前から決める（IMPORT.layerKeywords）。オフ・フリーズのレイヤーは「使わない」
 *   - 敷地は 1 つ、建物は 1 つまで。どちらかが 2 つ以上なら、1 つに絞るまで取り込めない
 */

import { IMPORT } from '../config/import';
import type { DrawingShape } from './dxf/types';

export type Assignment = 'site' | 'building' | 'exclusion' | 'unused';

export const ASSIGNMENTS: readonly Assignment[] = ['site', 'building', 'exclusion', 'unused'];

export const ASSIGNMENT_LABEL: Readonly<Record<Assignment, string>> = {
  site: '敷地',
  building: '建物',
  exclusion: '除外エリア',
  unused: '使わない',
};

/** レイヤーの名前から割り当ての初期値を決める */
export function defaultLayerAssignment(name: string, hidden = false): Assignment {
  if (hidden) return 'unused';
  const upper = name.toUpperCase();
  for (const k of IMPORT.layerKeywords)
    if (k.words.some((w) => upper.includes(w.toUpperCase()))) return k.assign;
  return 'unused';
}

export function shapeAssignment(
  shape: DrawingShape,
  layerAssign: Readonly<Record<string, Assignment>>,
  shapeAssign: Readonly<Record<string, Assignment>>,
): Assignment {
  return shapeAssign[shape.id] ?? layerAssign[shape.layer] ?? 'unused';
}

export interface AssignedShapes {
  site: DrawingShape[];
  building: DrawingShape[];
  exclusion: DrawingShape[];
}

export function groupShapes(
  shapes: readonly DrawingShape[],
  layerAssign: Readonly<Record<string, Assignment>>,
  shapeAssign: Readonly<Record<string, Assignment>>,
): AssignedShapes {
  const g: AssignedShapes = { site: [], building: [], exclusion: [] };
  for (const s of shapes) {
    const a = shapeAssignment(s, layerAssign, shapeAssign);
    if (a !== 'unused') g[a].push(s);
  }
  return g;
}

/** 取り込めない理由 */
export type ImportBlocker = 'nothing' | 'multi-site' | 'multi-building' | 'no-site';

export const BLOCKER_TEXT: Readonly<Record<ImportBlocker, string>> = {
  nothing:
    '取り込む図形がありません。レイヤーか図形に「敷地」「建物」「除外エリア」を割り当ててください。',
  'multi-site':
    '敷地に割り当てた図形が 2 つ以上あります。プレビューで図形を押し、1 つだけを敷地にしてください。',
  'multi-building':
    '建物に割り当てた図形が 2 つ以上あります。建物は 1 つだけです。ほかは「除外エリア」か「使わない」にしてください。',
  'no-site':
    'まだ敷地がないため、建物・除外エリアだけでは取り込めません。図形を敷地に割り当てるか、先に敷地を描いてください。',
};

export function importBlockers(g: AssignedShapes, hasExistingSite: boolean): ImportBlocker[] {
  const out: ImportBlocker[] = [];
  const total = g.site.length + g.building.length + g.exclusion.length;
  if (total === 0) return ['nothing'];
  if (g.site.length > 1) out.push('multi-site');
  if (g.building.length > 1) out.push('multi-building');
  if (g.site.length === 0 && !hasExistingSite) out.push('no-site');
  return out;
}
