/**
 * プロジェクトの状態（入力・設定・手動編集）。Undo/Redo の対象（仕様 8、設計書 §5.12）。
 *
 * Undo/Redo は履歴スタックで行う。変更の前の project を積む（immer で変わっていない部分は同じ
 * オブジェクトのまま共有するので、丸ごと積んでも軽い）。ドラッグのように同じ操作が続くときは、
 * HISTORY.coalesceMs 以内の同じ種類の変更を 1 つにまとめる。系番号の自動判定の結果のように、
 * 利用者の操作でない変更は履歴に積まない。
 *
 * 座標は平面直角座標（m）で持つ。系番号を変えたときは、すべての座標を変換し直す。
 * 敷地の頂点が変わったときは、道路の辺・出入口・「交差点」の印を付け替える（domain/siteEdit.ts）。
 */

import { create } from 'zustand';
import { immer } from 'zustand/middleware/immer';
import {
  createEmptyProject,
  createSite,
  emptyEdits,
  type LockBasis,
  type Project,
  type Settings,
} from '../domain/project';
import type {
  Building,
  BuildingShape,
  Entrance,
  Exclusion,
  PlaneZone,
  Ring,
  Stall,
  StallAngle,
  StallKind,
} from '../domain/types';
import { SCORING, type ScoringWeights } from '../config/scoring';
import { STANDARDS } from '../config/standards';
import { reprojectBuilding } from '../domain/building';
import { remapSiteRefs } from '../domain/siteEdit';
import { reprojectRing } from '../geo/projection';
import { distance, nearlyEqual, normalize, sub, type Vec2 } from '../geo/vec';
import { ensureCCW, isSimpleRing, signedArea } from '../geo/polygon';

export type ZoneSource = Project['zoneSource'];

/** 敷地の頂点数の下限 */
export const MIN_SITE_VERTICES = 3;

/**
 * 図面（DXF）の取り込みで置き換えるもの（DECISIONS M7-E：割り当てた種類だけを置き換える）。
 * 座標は site があればその系、なければ今の敷地の系の平面直角座標
 */
export interface ImportPayload {
  site?: { outer: Ring; zone: PlaneZone; zoneSource: ZoneSource };
  building?: Building;
  exclusions?: Exclusion[];
}

/** 敷地の編集の結果。removedEntrances は付け替えられずに消えた出入口の数 */
export type SiteEditResult = { ok: false } | { ok: true; removedEntrances: number };

/** 履歴の設定（画面の操作の定数。基準値ではない） */
export const HISTORY = {
  /** 積む履歴の上限 */
  limit: 200,
  /** 同じ種類の変更をまとめる間隔 [ms]（ドラッグ中の連続した変更） */
  coalesceMs: 800,
} as const;

export interface ProjectState {
  project: Project;
  /** 元に戻せる／やり直せる操作があるか */
  canUndo: boolean;
  canRedo: boolean;
  undo: () => void;
  redo: () => void;
  /** 履歴を消す（プロジェクトを読み込んだとき） */
  clearHistory: () => void;
  /** プロジェクトを丸ごと置き換える（JSON の読み込み）。履歴は消す */
  loadProject: (p: Project) => void;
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

  /** 図面（DXF）から取り込む。1 回の Undo で戻せる */
  applyImport: (p: ImportPayload) => void;

  setBuilding: (b: Building | null) => void;
  updateBuilding: (patch: Partial<Building>) => void;

  addEntrance: (e: Entrance) => void;
  updateEntrance: (id: string, patch: Partial<Omit<Entrance, 'id'>>) => void;
  removeEntrance: (id: string) => void;

  addExclusion: (x: Exclusion) => void;
  updateExclusion: (id: string, polygon: Ring) => boolean;
  removeExclusion: (id: string) => void;

  /** 設定を変える（基準値の差分・評価の重み・PDF の縮尺など） */
  updateSettings: (patch: Partial<Settings>) => void;
  /**
   * 基準値の 1 つの項目を変える（path は STANDARDS の中の位置）。既定値と同じなら差分から消す
   */
  setStandardOverride: (path: readonly string[], value: unknown) => void;
  /** 基準値をすべて既定に戻す */
  resetStandards: () => void;
  /** 評価の重みを変える（DECISIONS P7） */
  setScoring: (patch: Partial<ScoringWeights>) => void;
  /** 評価の重みを既定に戻す */
  resetScoring: () => void;

  /**
   * 区画をロックする（手動編集。DECISIONS Q2）。kind を渡すと種類も変える（種類を変えた区画は自動でロック）。
   * basis は、まだロックがないときに記録する軸の角度と駐車角度。ロックした区画の id を、渡した順に返す
   */
  lockStalls: (stalls: readonly Stall[], basis: LockBasis, kind?: StallKind) => string[];
  /** ロックを外す（ロックした区画を取り除く。案の区画に戻る） */
  unlockStalls: (ids: readonly string[]) => void;
  /** 区画を削除する（跡を記録し、再計算でも区画を置かない） */
  deleteStalls: (stalls: readonly Stall[]) => void;
  /** 手動編集をすべて取り消す（ロックをすべて外し、削除の跡を消す。DECISIONS Q2） */
  resetEdits: () => void;
}

function withVertex(outer: Ring, i: number, v: Vec2): Ring {
  return outer.map((p, j) => (j === i ? { x: v.x, y: v.y } : { x: p.x, y: p.y }));
}

function copyRing(r: Ring): Ring {
  return r.map((v) => ({ x: v.x, y: v.y }));
}

function copyShape(shape: BuildingShape): BuildingShape {
  return shape.kind === 'rect'
    ? { ...shape }
    : { kind: 'polygon', outline: copyRing(shape.outline) };
}

function copyBuilding(b: Building): Building {
  return {
    ...b,
    center: { ...b.center },
    shape: copyShape(b.shape),
    entrance: { ...b.entrance },
    walkwayM: { ...b.walkwayM },
  };
}

/**
 * 新しい敷地にする（頂点列は反時計回りにそろえる）。道路の辺・出入口・「交差点」の印は消す。
 * 建物と除外エリアは残し、系が変われば変換する
 */
function replaceSite(p: Project, outer: Ring, zone: PlaneZone, zoneSource: ZoneSource): void {
  const ring = ensureCCW(outer);
  const prev = p.site;
  if (prev) {
    const from = prev.epsgZone;
    if (from !== zone) {
      // 建物と除外エリアを新しい系の座標にする
      if (p.building) p.building = reprojectBuilding(p.building, from, zone);
      for (const x of p.exclusions) x.polygon = reprojectRing(x.polygon, from, zone);
    }
    prev.boundary = { outer: copyRing(ring), holes: [] };
    prev.epsgZone = zone;
    prev.roadEdges = [];
    prev.intersectionVertices = [];
  } else {
    p.site = createSite(copyRing(ring), zone);
  }
  p.entrances = [];
  p.zoneSource = zoneSource;
}

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

/** obj の path の値（なければ undefined） */
function valueAt(obj: unknown, path: readonly string[]): unknown {
  let cur: unknown = obj;
  for (const k of path) {
    if (!isRecord(cur)) return undefined;
    cur = cur[k];
  }
  return cur;
}

/** 値が同じか（数値は許容誤差 1e-9、オブジェクトは JSON で比べる） */
function sameValue(a: unknown, b: unknown): boolean {
  if (typeof a === 'number' && typeof b === 'number') return Math.abs(a - b) < 1e-9;
  return JSON.stringify(a) === JSON.stringify(b);
}

/** obj の path に値を入れる。undefined なら消し、空になった親も消す */
function setPath(obj: Record<string, unknown>, path: readonly string[], value: unknown): void {
  const [head, ...rest] = path;
  if (head === undefined) return;
  if (rest.length === 0) {
    if (value === undefined) Reflect.deleteProperty(obj, head);
    else obj[head] = value;
    return;
  }
  const child = obj[head];
  const next: Record<string, unknown> = isRecord(child) ? child : {};
  if (!isRecord(child)) {
    if (value === undefined) return;
    obj[head] = next;
  }
  setPath(next, rest, value);
  if (Object.keys(next).length === 0) Reflect.deleteProperty(obj, head);
}

/** 変更の種類（同じ種類の連続した変更を 1 つの履歴にまとめる）。null ならまとめない */
type HistoryKey = string | null;

export const useProjectStore = create<ProjectState>()(
  immer((rawSet, get) => {
    let past: Project[] = [];
    let future: Project[] = [];
    let lastKey: HistoryKey = null;
    let lastTime = 0;
    const flags = (): Pick<ProjectState, 'canUndo' | 'canRedo'> => ({
      canUndo: past.length > 0,
      canRedo: future.length > 0,
    });
    /**
     * project を変える。変わったら、変更の前の project を履歴に積む。
     * key が直前の変更と同じで、HISTORY.coalesceMs 以内なら、新しく積まない（1 つの操作として戻す）
     */
    const commit = (
      recipe: (s: ProjectState) => void,
      opts: { key?: HistoryKey; history?: boolean } = {},
    ): void => {
      const before = get().project;
      rawSet(recipe);
      const after = get().project;
      if (after === before) return;
      if (opts.history === false) return;
      const key = opts.key ?? null;
      const now = Date.now();
      const merge = key !== null && key === lastKey && now - lastTime < HISTORY.coalesceMs;
      lastKey = key;
      lastTime = now;
      if (!merge) {
        past.push(before);
        if (past.length > HISTORY.limit) past = past.slice(past.length - HISTORY.limit);
      }
      future = [];
      rawSet(flags());
    };
    const set = (recipe: (s: ProjectState) => void): void => commit(recipe);
    /** ドラッグなど連続した変更（同じ key は 1 つの履歴にまとめる） */
    const setKeyed =
      (key: string) =>
      (recipe: (s: ProjectState) => void): void =>
        commit(recipe, { key });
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
      setKeyed('site-outer')((s) => {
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
      canUndo: false,
      canRedo: false,

      undo: () => {
        const prev = past.pop();
        if (!prev) return;
        future.push(get().project);
        lastKey = null;
        rawSet((s) => {
          s.project = prev;
        });
        rawSet(flags());
      },

      redo: () => {
        const next = future.pop();
        if (!next) return;
        past.push(get().project);
        lastKey = null;
        rawSet((s) => {
          s.project = next;
        });
        rawSet(flags());
      },

      clearHistory: () => {
        past = [];
        future = [];
        lastKey = null;
        rawSet(flags());
      },

      loadProject: (p) => {
        rawSet((s) => {
          s.project = p;
        });
        get().clearHistory();
      },

      setSiteOuter: (outer, zone, zoneSource) =>
        set((s) => replaceSite(s.project, outer, zone, zoneSource)),

      applyImport: (p) =>
        set((s) => {
          if (p.site) replaceSite(s.project, p.site.outer, p.site.zone, p.site.zoneSource);
          if (p.building) s.project.building = copyBuilding(p.building);
          if (p.exclusions)
            s.project.exclusions = p.exclusions.map((x) => ({
              id: x.id,
              polygon: copyRing(ensureCCW(x.polygon)),
            }));
        }),

      editSiteOuter: (outer) => replaceOuter(outer),

      setZone: (zone, zoneSource) =>
        commit(
          (s) => {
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
          },
          { history: zoneSource === 'manual' },
        ),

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
          s.project.building = b ? copyBuilding(b) : null;
        }),

      updateBuilding: (patch) =>
        setKeyed(`building:${Object.keys(patch).sort().join(',')}`)((s) => {
          const b = s.project.building;
          if (!b) return;
          Object.assign(b, patch);
          if (patch.center) b.center = { ...patch.center };
          if (patch.walkwayM) b.walkwayM = { ...patch.walkwayM };
          if (patch.entrance) b.entrance = { ...patch.entrance };
          if (patch.shape) b.shape = copyShape(patch.shape);
        }),

      addEntrance: (e) =>
        set((s) => {
          s.project.entrances.push({ ...e });
        }),

      updateEntrance: (id, patch) =>
        setKeyed(`entrance:${id}:${Object.keys(patch).sort().join(',')}`)((s) => {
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
        setKeyed(`exclusion:${id}`)((s) => {
          const x = s.project.exclusions.find((e) => e.id === id);
          if (x) x.polygon = copyRing(ensureCCW(polygon));
        });
        return true;
      },

      removeExclusion: (id) =>
        set((s) => {
          s.project.exclusions = s.project.exclusions.filter((x) => x.id !== id);
        }),

      updateSettings: (patch) =>
        set((s) => {
          Object.assign(s.project.settings, patch);
        }),

      setStandardOverride: (path, value) =>
        set((s) => {
          const def = valueAt(STANDARDS, path);
          setPath(
            s.project.settings.standards as Record<string, unknown>,
            path,
            sameValue(def, value) ? undefined : structuredClone(value),
          );
        }),

      resetStandards: () =>
        set((s) => {
          s.project.settings.standards = {};
        }),

      setScoring: (patch) =>
        set((s) => {
          Object.assign(s.project.settings.scoring, patch);
        }),

      resetScoring: () =>
        set((s) => {
          s.project.settings.scoring = { ...SCORING };
        }),

      lockStalls: (stalls, basis, kind) => {
        const cur = get().project.edits.lockedStalls;
        let next = cur.reduce((m, l) => Math.max(m, Number(l.id.replace(/^lk/, '')) || 0), 0);
        const ids: string[] = [];
        const added: Stall[] = [];
        const changed = new Map<string, StallKind>();
        for (const st of stalls) {
          if (cur.some((l) => l.id === st.id)) {
            ids.push(st.id);
            if (kind) changed.set(st.id, kind);
            continue;
          }
          next++;
          const id = `lk${next}`;
          ids.push(id);
          added.push({
            ...st,
            id,
            kind: kind ?? st.kind,
            polygon: copyRing(st.polygon),
            locked: true,
          });
        }
        set((s) => {
          const e = s.project.edits;
          for (const l of e.lockedStalls) {
            const k = changed.get(l.id);
            if (k) l.kind = k;
          }
          e.lockedStalls.push(...added);
          if (!e.lockBasis && e.lockedStalls.length > 0) e.lockBasis = { ...basis };
        });
        return ids;
      },

      unlockStalls: (ids) =>
        set((s) => {
          const e = s.project.edits;
          e.lockedStalls = e.lockedStalls.filter((l) => !ids.includes(l.id));
          if (e.lockedStalls.length === 0) e.lockBasis = null;
        }),

      deleteStalls: (stalls) =>
        set((s) => {
          const e = s.project.edits;
          const ids = new Set(stalls.map((x) => x.id));
          e.lockedStalls = e.lockedStalls.filter((l) => !ids.has(l.id));
          for (const st of stalls) e.deletedFootprints.push(copyRing(st.polygon));
          if (e.lockedStalls.length === 0) e.lockBasis = null;
        }),

      resetEdits: () =>
        set((s) => {
          s.project.edits = emptyEdits();
        }),
    };
  }),
);
