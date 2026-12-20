/**
 * 建物のプリセット（仕様 §8）。
 * 「a×b」は「間口（正面の辺）× 奥行き」で、間口が長い辺（M2 の確認）。
 * 入れ替えは画面の「間口と奥行きを入れ替える」でできる。
 */

export interface BuildingPreset {
  id: string;
  label: string;
  /** 間口（正面の辺の長さ） */
  widthM: number;
  depthM: number;
}

export const BUILDING_PRESETS = [
  { id: 'cvs', label: 'コンビニ', widthM: 18, depthM: 13 },
  { id: 'drugstore', label: 'ドラッグストア', widthM: 40, depthM: 30 },
  { id: 'roadside', label: 'ロードサイド飲食', widthM: 25, depthM: 15 },
  { id: 'supermarket', label: 'スーパー', widthM: 60, depthM: 40 },
] as const satisfies readonly BuildingPreset[];
