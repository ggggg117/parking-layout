/**
 * プロジェクトの状態（入力・設定・手動編集）。Undo/Redo の対象（Undo/Redo 自体は M5 で実装）。
 *
 * 座標は平面直角座標（m）で持つ。系番号を変えたときは、すべての座標を変換し直す。
 */

import { create } from 'zustand';
import { immer } from 'zustand/middleware/immer';
import { createEmptyProject, createSite, type Project } from '../domain/project';
import type { PlaneZone, Ring } from '../domain/types';
import { reprojectRing } from '../geo/projection';
import { distance, nearlyEqual, normalize, sub, type Vec2 } from '../geo/vec';
import { ensureCCW, isSimpleRing } from '../geo/polygon';

export type ZoneSource = Project['zoneSource'];

/** 敷地の頂点数の下限 */
export const MIN_SITE_VERTICES = 3;

export interface ProjectState {
  project: Project;
  /** 敷地を置き換える（作図の完了・数値での作図）。頂点列は反時計回りにそろえる */
  setSiteOuter: (outer: Ring, zone: PlaneZone, zoneSource: ZoneSource) => void;
  /** 系番号を変える。座標は変換し直す */
  setZone: (zone: PlaneZone, zoneSource: ZoneSource) => void;
  /** 頂点 i を動かす。自己交差する場合は動かさず false を返す */
  moveVertex: (i: number, v: Vec2) => boolean;
  /** 辺 i（頂点 i → i+1）の長さを変える。終点の頂点 i+1 を辺の向きに沿って動かす */
  setEdgeLength: (i: number, lengthM: number) => boolean;
  /** 辺 i の中点に頂点を追加する */
  insertVertexOnEdge: (i: number) => void;
  /** 頂点 i を削除する（3 頂点未満にはしない） */
  deleteVertex: (i: number) => boolean;
  clearSite: () => void;
}

function withVertex(outer: Ring, i: number, v: Vec2): Ring {
  return outer.map((p, j) => (j === i ? { x: v.x, y: v.y } : { x: p.x, y: p.y }));
}

export const useProjectStore = create<ProjectState>()(
  immer((set, get) => ({
    project: createEmptyProject(),

    setSiteOuter: (outer, zone, zoneSource) =>
      set((s) => {
        const ring = ensureCCW(outer);
        const prev = s.project.site;
        if (prev) {
          prev.boundary = { outer: ring, holes: [] };
          prev.epsgZone = zone;
          // 頂点数が変わると辺の index がずれるので、道路に接する辺の指定は消す
          if (prev.roadEdges.some((e) => e >= ring.length)) prev.roadEdges = [];
        } else {
          s.project.site = createSite(ring, zone);
        }
        s.project.zoneSource = zoneSource;
      }),

    setZone: (zone, zoneSource) =>
      set((s) => {
        const site = s.project.site;
        if (site && site.epsgZone !== zone) {
          const from = site.epsgZone;
          site.boundary.outer = reprojectRing(site.boundary.outer, from, zone);
          site.boundary.holes = site.boundary.holes.map((h) => reprojectRing(h, from, zone));
          site.epsgZone = zone;
        }
        s.project.zoneSource = zoneSource;
      }),

    moveVertex: (i, v) => {
      const site = get().project.site;
      if (!site || i < 0 || i >= site.boundary.outer.length) return false;
      const next = withVertex(site.boundary.outer, i, v);
      if (!isSimpleRing(next)) return false;
      set((s) => {
        if (s.project.site) s.project.site.boundary.outer = ensureCCW(next);
      });
      return true;
    },

    setEdgeLength: (i, lengthM) => {
      const site = get().project.site;
      if (!site || !(lengthM > 0)) return false;
      const outer = site.boundary.outer;
      const n = outer.length;
      const a = outer[i];
      const j = (i + 1) % n;
      const b = outer[j];
      if (!a || !b) return false;
      const cur = distance(a, b);
      if (nearlyEqual(cur, lengthM, 1e-9)) return true;
      const dir = normalize(sub(b, a));
      const moved = { x: a.x + dir.x * lengthM, y: a.y + dir.y * lengthM };
      return get().moveVertex(j, moved);
    },

    insertVertexOnEdge: (i) =>
      set((s) => {
        const site = s.project.site;
        if (!site) return;
        const outer = site.boundary.outer;
        const a = outer[i];
        const b = outer[(i + 1) % outer.length];
        if (!a || !b) return;
        outer.splice(i + 1, 0, { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 });
        // 辺 i が 2 本に分かれるので、それより後ろの道路辺の index を 1 つずらす
        site.roadEdges = site.roadEdges.flatMap((e) =>
          e < i ? [e] : e === i ? [i, i + 1] : [e + 1],
        );
      }),

    deleteVertex: (i) => {
      const site = get().project.site;
      if (!site || site.boundary.outer.length <= MIN_SITE_VERTICES) return false;
      const next = site.boundary.outer.filter((_, j) => j !== i);
      if (!isSimpleRing(next)) return false;
      set((s) => {
        const st = s.project.site;
        if (!st) return;
        st.boundary.outer = ensureCCW(next);
        st.roadEdges = [];
      });
      return true;
    },

    clearSite: () =>
      set((s) => {
        s.project.site = null;
        s.project.zoneSource = 'provisional';
      }),
  })),
);
