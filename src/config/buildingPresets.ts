/**
 * 建物のプリセット（仕様 §8）。
 * 「13×18m」は「幅（正面の辺の長さ）× 奥行き」と解釈している（M2 の報告で確認）。
 * 入れ替えは画面の「幅と奥行きを入れ替える」でできる。
 */

export interface BuildingPreset {
  id: string;
  label: string;
  widthM: number;
  depthM: number;
}

export const BUILDING_PRESETS = [
  { id: 'cvs', label: 'コンビニ', widthM: 13, depthM: 18 },
  { id: 'drugstore', label: 'ドラッグストア', widthM: 30, depthM: 40 },
  { id: 'roadside', label: 'ロードサイド飲食', widthM: 15, depthM: 25 },
  { id: 'supermarket', label: 'スーパー', widthM: 40, depthM: 60 },
] as const satisfies readonly BuildingPreset[];
