/**
 * プロジェクトの状態（入力・設定・手動編集）。Undo/Redo の対象（Undo/Redo 自体は M5 で実装）。
 *
 * 座標は平面直角座標（m）で持つ。系番号を変えたときは、すべての座標を変換し直す。
 * 敷地の頂点が変わったときは、道路の辺・出入口・「交差点」の印を付け替える（domain/siteEdit.ts）。
 */

import { create } from 'zustand';
import { immer } from 'zustand/middleware/immer';
import { createEmptyProject, createSite, type Project } from '../domain/project';
import type { Building, Entrance, Exclusion, PlaneZone, Ring, StallAngle } from '../domain/types';
import { reprojectBuilding } from '../domain/building';
import { remapSiteRefs } from '../domain/siteEdit';
import { reprojectRing } from '../geo/projection';
import { distance, nearlyEqual, normalize, sub, type Vec2 } from '../geo/vec';
import { ensureCCW, isSimpleRing, signedArea } from '../geo/polygon';

export type ZoneSource = Project['zoneSource'];

/** 敷地の頂点数の下限 */
export const MIN_SITE_VERTICES = 3;

/** 敷地の編集の結果。removedEntrances は付け替えられずに消えた出入口の数 */
export type SiteEditResult = { ok: false } | { ok: true; removedEntrances: number };

export interface ProjectState {
  project: Project;
  /**
   * 新しい敷地にする（作図の完了・数値での作図）。頂点列は反時計回りにそろえる。
   * 道路の辺・出入口・「交差点」の印は消す。建物と除外エリアは残す（系が変われば変換する）。
   */
  setSiteOuter: (outer: Ring, zone: PlaneZone, zoneSource: ZoneSource) => void;
  /** 敷地の頂点列を編集する（地図上のドラッグ・追加・削除）。自己交差するなら変えない */
  editSiteOuter: (outer: Ring) => SiteEditResult;
  /** 系番号を変える。座標は変換し直す */
  setZone: (zone: PlaneZone, zoneSource: ZoneSource) => void;
  /** 頂点 i を動かす。自己交差する場合は動かさず false を返す */
  moveVertex: (i: number, v: Vec2) => boolean;
  /** 辺 i（頂点 i → i+1）の長さを変える。終点の頂点 i+1 を辺の向きに沿って動かす */
  setEdgeLength: (i: number, lengthM: number) => boolean;
  /** 辺 i の中点に頂点を追加する */
  insertVertexOnEdge: (i: number) => void;
  /** 頂点 i を削除する（3 頂点未満にはしない） */
  deleteVertex: (i: number) => SiteEditResult;
  /** 敷地を消す（出入口・建物・除外エリアも消す） */
  clearSite: () => void;

  /** 辺 i を道路に接する辺にする／しない。しないときは、その辺の出入口を消し、消した数を返す */
  setRoadEdge: (i: number, on: boolean) => number;
  /** 頂点 i に「交差点」の印を付ける／外す（出入口の角の判定に使う） */
  setIntersectionVertex: (i: number, on: boolean) => void;
  setSetback: (m: number) => void;
  setFeeCharged: (fee: boolean) => void;
  /** 探索する駐車角度（90・60・45 の順にそろえる） */
  setStallAngles: (angles: readonly StallAngle[]) => void;

  setBuilding: (b: Building | null) => void;
  updateBuilding: (patch: Partial<Building>) => void;

  addEntrance: (e: Entrance) => void;
  updateEntrance: (id: string, patch: Partial<Omit<Entrance, 'id'>>) => void;
  removeEntrance: (id: string) => void;

  addExclusion: (x: Exclusion) => void;
  updateExclusion: (id: string, polygon: Ring) => boolean;
  removeExclusion: (id: string) => void;
}

function withVertex(outer: Ring, i: number, v: Vec2): Ring {
  return outer.map((p, j) => (j === i ? { x: v.x, y: v.y } : { x: p.x, y: p.y }));
}

function copyRing(r: Ring): Ring {
  return r.map((v) => ({ x: v.x, y: v.y }));
}

export const useProjectStore = create<ProjectState>()(
  immer((set, get) => {
    /** 敷地の頂点列を next に替え、道路の辺と出入口を付け替える */
    const replaceOuter = (next: Ring): SiteEditResult => {
      const site = get().project.site;
      if (!site || next.length < MIN_SITE_VERTICES || !isSimpleRing(next)) return { ok: false };
      // 編集で向きが変わることはないが、念のため反時計回りにそろえる（そろえた場合は付け替えられない）
      const ring = signedArea(next) < 0 ? [...next].reverse() : next;
      const r = remapSiteRefs(
        site.boundary.outer,
        ring,
        site.roadEdges,
        get().project.entrances,
        site.intersectionVertices,
      );
      set((s) => {
        const st = s.project.site;
        if (!st) return;
        st.boundary.outer = copyRing(ring);
        st.roadEdges = r.roadEdges;
        st.intersectionVertices = r.intersectionVertices;
        s.project.entrances = r.entrances;
      });
      return { ok: true, removedEntrances: r.removed.length };
    };

    return {
      project: createEmptyProject(),

      setSiteOuter: (outer, zone, zoneSource) =>
        set((s) => {
          const ring = ensureCCW(outer);
          const prev = s.project.site;
          if (prev) {
            const from = prev.epsgZone;
            if (from !== zone) {
              // 建物と除外エリアを新しい系の座標にする
              if (s.project.building)
                s.project.building = reprojectBuilding(s.project.building, from, zone);
              for (const x of s.project.exclusions)
                x.polygon = reprojectRing(x.polygon, from, zone);
            }
            prev.boundary = { outer: ring, holes: [] };
            prev.epsgZone = zone;
            prev.roadEdges = [];
            prev.intersectionVertices = [];
          } else {
            s.project.site = createSite(ring, zone);
          }
          s.project.entrances = [];
          s.project.zoneSource = zoneSource;
        }),

      editSiteOuter: (outer) => replaceOuter(outer),

      setZone: (zone, zoneSource) =>
        set((s) => {
          const site = s.project.site;
          if (site && site.epsgZone !== zone) {
            const from = site.epsgZone;
            site.boundary.outer = reprojectRing(site.boundary.outer, from, zone);
            site.boundary.holes = site.boundary.holes.map((h) => reprojectRing(h, from, zone));
            site.epsgZone = zone;
            const p = s.project;
            if (p.building) p.building = reprojectBuilding(p.building, from, zone);
            for (const x of p.exclusions) x.polygon = reprojectRing(x.polygon, from, zone);
            for (const st of p.edits.lockedStalls)
              st.polygon = reprojectRing(st.polygon, from, zone);
            p.edits.deletedFootprints = p.edits.deletedFootprints.map((r) =>
              reprojectRing(r, from, zone),
            );
          }
          s.project.zoneSource = zoneSource;
        }),

      moveVertex: (i, v) => {
        const site = get().project.site;
        if (!site || i < 0 || i >= site.boundary.outer.length) return false;
        return replaceOuter(withVertex(site.boundary.outer, i, v)).ok;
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

      insertVertexOnEdge: (i) => {
        const site = get().project.site;
        if (!site) return;
        const outer = site.boundary.outer;
        const a = outer[i];
        const b = outer[(i + 1) % outer.length];
        if (!a || !b) return;
        const next = copyRing(outer);
        next.splice(i + 1, 0, { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 });
        replaceOuter(next);
      },

      deleteVertex: (i) => {
        const site = get().project.site;
        if (!site || site.boundary.outer.length <= MIN_SITE_VERTICES) return { ok: false };
        return replaceOuter(site.boundary.outer.filter((_, j) => j !== i));
      },

      clearSite: () =>
        set((s) => {
          s.project.site = null;
          s.project.zoneSource = 'provisional';
          s.project.entrances = [];
          s.project.building = null;
          s.project.exclusions = [];
        }),

      setRoadEdge: (i, on) => {
        const p = get().project;
        const site = p.site;
        if (!site || i < 0 || i >= site.boundary.outer.length) return 0;
        const removed = on ? 0 : p.entrances.filter((e) => e.edgeIndex === i).length;
        set((s) => {
          const st = s.project.site;
          if (!st) return;
          const edges = new Set(st.roadEdges);
          if (on) edges.add(i);
          else edges.delete(i);
          st.roadEdges = [...edges].sort((a, b) => a - b);
          if (!on) s.project.entrances = s.project.entrances.filter((e) => e.edgeIndex !== i);
        });
        return removed;
      },

      setIntersectionVertex: (i, on) =>
        set((s) => {
          const st = s.project.site;
          if (!st || i < 0 || i >= st.boundary.outer.length) return;
          const marks = new Set(st.intersectionVertices);
          if (on) marks.add(i);
          else marks.delete(i);
          st.intersectionVertices = [...marks].sort((a, b) => a - b);
        }),

      setSetback: (m) =>
        set((s) => {
          if (s.project.site && m >= 0) s.project.site.setbackM = m;
        }),

      setFeeCharged: (fee) =>
        set((s) => {
          s.project.feeCharged = fee;
        }),

      setStallAngles: (angles) =>
        set((s) => {
          s.project.settings.stallAngles = ([90, 60, 45] as const).filter((a) =>
            angles.includes(a),
          );
        }),

      setBuilding: (b) =>
        set((s) => {
          s.project.building = b
            ? { ...b, center: { ...b.center }, walkwayM: { ...b.walkwayM } }
            : null;
        }),

      updateBuilding: (patch) =>
        set((s) => {
          const b = s.project.building;
          if (!b) return;
          Object.assign(b, patch);
          if (patch.center) b.center = { ...patch.center };
          if (patch.walkwayM) b.walkwayM = { ...patch.walkwayM };
        }),

      addEntrance: (e) =>
        set((s) => {
          s.project.entrances.push({ ...e });
        }),

      updateEntrance: (id, patch) =>
        set((s) => {
          const e = s.project.entrances.find((x) => x.id === id);
          if (e) Object.assign(e, patch);
        }),

      removeEntrance: (id) =>
        set((s) => {
          s.project.entrances = s.project.entrances.filter((e) => e.id !== id);
        }),

      addExclusion: (x) =>
        set((s) => {
          s.project.exclusions.push({ id: x.id, polygon: copyRing(ensureCCW(x.polygon)) });
        }),

      updateExclusion: (id, polygon) => {
        if (polygon.length < 3 || !isSimpleRing(polygon)) return false;
        set((s) => {
          const x = s.project.exclusions.find((e) => e.id === id);
          if (x) x.polygon = copyRing(ensureCCW(polygon));
        });
        return true;
      },

      removeExclusion: (id) =>
        set((s) => {
          s.project.exclusions = s.project.exclusions.filter((x) => x.id !== id);
        }),
    };
  }),
);
