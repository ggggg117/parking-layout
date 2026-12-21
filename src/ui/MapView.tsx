/**
 * 左側の地図。背景（地理院タイル）の切り替え、敷地と除外エリアの作図・頂点の編集、
 * 辺の長さ・内角・面積のラベル、建物（ドラッグで移動・ハンドルで回転）、出入口（道路の辺にスナップ）、
 * 配置可能領域の表示。
 */

import { useEffect, useMemo, useRef, useState } from 'react';
import './maplibreSetup';
import * as maplibregl from 'maplibre-gl';
import 'maplibre-gl/dist/maplibre-gl.css';
import {
  nearestZoneByOrigin,
  ringToLngLat,
  ringToPlane,
  toLngLat,
  toPlane,
  type LngLat,
} from '../geo/projection';
import { siteMetrics, type SiteMetricsResult } from '../geo/siteMetrics';
import type { Building, PlaneZone, PolygonM, Ring } from '../domain/types';
import {
  buildingAreaM2,
  buildingAxes,
  buildingEntrancePoint,
  buildingLocalYRange,
  buildingRing,
  nearestOnBuildingOutline,
  rotationFacing,
} from '../domain/building';
import { entranceGeometry, roadCornerVertices } from '../domain/entrance';
import { add, distance, scale, sub } from '../geo/vec';
import { useProjectStore } from '../store/projectStore';
import { useUiStore } from '../store/uiStore';
import { GSI_VECTOR_SOURCE, INITIAL_VIEW, applyBasemap, createMapStyle } from './mapStyle';
import { LabelLayer, type MapLabel } from './labelLayer';
import { SiteDrawController } from './siteDraw';
import {
  applyExclusionEdit,
  applyMapEdit,
  finishDrawing,
  finishExclusionDrawing,
  registerSiteDraw,
} from './siteActions';
import { moveEntranceTo, placeEntranceAt, roundRotation, setPlacingEntrance } from './inputActions';
import {
  BUILDING_FILL_LAYER,
  OverlayLayers,
  STALL_FILL_LAYER,
  type OverlayData,
} from './overlayLayers';
import { aisleArrows } from '../layout/drawing';
import { aisleRects } from '../layout/metrics';
import { currentStandards, useBuildable, useStandards } from './derived';
import { UI } from '../config/ui';
import { ringCentroid } from '../geo/polygon';
import { useResultStore } from '../store/resultStore';
import { useEffectivePlan } from './effectivePlans';
import { clickStall, pruneStallSelection } from './stallEditActions';
import { EditToolbar } from './EditToolbar';
import { AlignmentBar, AlignmentMapLayer } from './AlignmentView';
import type { LayoutResult } from '../domain/types';
import { formatArea, formatDeg, formatLength } from './format';
import {
  alongEdge,
  angleLabelBox,
  edgeLabelBox,
  edgeLabelOutside,
  edgeLabelPoint,
  metersPerPixel,
  outwardNormal,
  vertexLabelOutside,
  type EdgeLabelBox,
  type EdgeSpan,
} from './edgeLabelPlacement';
import { signedArea } from '../geo/polygon';
import { registerMap } from './mapRegistry';

/** 回転のハンドルを置く、建物の正面からの距離 [m]（画面の操作用。基準値ではない） */
const ROTATE_HANDLE_MIN_M = 5;
const ROTATE_HANDLE_DEPTH_RATIO = 0.3;
/** 新しい敷地の縦・横の大きい方が、画面上でこの大きさ [px] より小さければ、敷地に寄せる */
const FIT_MIN_PX = 160;

/** 辺の長さのラベルを、出入口の番号の印からずらすための情報 */
interface EdgeLabelShift {
  /** 辺ごとの出入口の開口 [m] */
  openings: ReadonlyMap<number, EdgeSpan[]>;
  mPerPx: number;
  ccw: boolean;
  /** ラベルをいつも敷地の外側に置く（案を地図に表示しているとき） */
  outside: boolean;
}

function buildLabels(
  m: SiteMetricsResult,
  zone: PlaneZone,
  closed: boolean,
  shift: EdgeLabelShift | null = null,
): MapLabel[] {
  const labels: MapLabel[] = [];
  // 画面上でラベルより短い辺（取り込んだ図面の円弧を分けた辺など）には、長さのラベルを出さない。
  // その辺の両端の頂点の角度のラベルも出さない（重なって読めなくなるため。ズームすると出る）
  const shortEdge = (lengthM: number, box: EdgeLabelBox): boolean =>
    shift !== null && lengthM / shift.mPerPx < box.widthPx;
  for (const e of m.edges) {
    const text = formatLength(e.lengthM);
    if (shortEdge(e.lengthM, edgeLabelBox(text))) continue;
    const openings = shift?.openings.get(e.index) ?? [];
    const p = !shift
      ? e.mid
      : shift.outside
        ? edgeLabelOutside(
            e.from,
            e.to,
            openings,
            edgeLabelBox(text),
            outwardNormal(e.from, e.to, shift.ccw),
            shift.mPerPx,
          )
        : openings.length > 0
          ? edgeLabelPoint(
              e.from,
              e.to,
              openings,
              edgeLabelBox(text),
              outwardNormal(e.from, e.to, shift.ccw),
              shift.mPerPx,
            )
          : e.mid;
    labels.push({
      key: `edge-${e.index}`,
      lngLat: toLngLat(p, zone),
      text,
      className: 'edge',
    });
  }
  if (closed || m.vertices.length >= 3) {
    const n = m.vertices.length;
    m.interiorAnglesDeg.forEach((a, i) => {
      const v = m.vertices[i];
      if (!v || !Number.isFinite(a)) return;
      const text = formatDeg(a);
      const prev = m.vertices[(i - 1 + n) % n];
      const next = m.vertices[(i + 1) % n];
      const box = angleLabelBox(text);
      const before = m.edges[(i - 1 + n) % n];
      const after = m.edges[i];
      if ((before && shortEdge(before.lengthM, box)) || (after && shortEdge(after.lengthM, box)))
        return;
      const outside = shift?.outside === true && prev !== undefined && next !== undefined;
      labels.push({
        key: `angle-${i}`,
        lngLat: toLngLat(
          outside ? vertexLabelOutside(prev, v, next, shift.ccw, box, shift.mPerPx) : v,
          zone,
        ),
        text,
        className: outside ? 'angle outside' : 'angle',
      });
    });
  }
  if (m.centroid && m.areaM2 > 0) {
    labels.push({
      key: 'area',
      lngLat: toLngLat(m.centroid, zone),
      text: formatArea(m.areaM2),
      className: 'area',
    });
  }
  return labels;
}

/** 回転のハンドルの位置：建物のローカル +y の側の外（外形の y の最大から、奥行きの割合か最小の距離だけ離す） */
function rotateHandlePlane(b: Building) {
  const { uy } = buildingAxes(b);
  const { minY, maxY } = buildingLocalYRange(b);
  const dist = maxY + Math.max(ROTATE_HANDLE_MIN_M, ROTATE_HANDLE_DEPTH_RATIO * (maxY - minY));
  return add(b.center, scale(uy, dist));
}

/** 建物の入口の辺の両端（経緯度） */
function entranceEdgeLngLat(b: Building, zone: PlaneZone): [LngLat, LngLat] | null {
  const ring = buildingRing(b);
  const i = b.entrance.edgeIndex;
  const p = ring[i];
  const q = ring[(i + 1) % ring.length];
  return p && q ? [toLngLat(p, zone), toLngLat(q, zone)] : null;
}

/**
 * 建物の辺の番号のラベル（M7-1-B。パネルの「辺 1」などと同じ番号）。辺の中点から外へ少し離して置く。
 * 画面上で番号の印より短い辺は、入口の辺を除いて出さない（円弧を分けた辺などで重ならないように）
 */
function buildingEdgeLabels(b: Building, zone: PlaneZone, mPerPx: number): MapLabel[] {
  const ring = buildingRing(b);
  const ccw = signedArea(ring) > 0;
  const n = ring.length;
  const out: MapLabel[] = [];
  for (let i = 0; i < n; i++) {
    const p = ring[i];
    const q = ring[(i + 1) % n];
    if (!p || !q) continue;
    const text = `辺 ${i + 1}`;
    const box = edgeLabelBox(text);
    const isEntrance = i === b.entrance.edgeIndex;
    if (!isEntrance && distance(p, q) / mPerPx < box.widthPx) continue;
    const mid = scale(add(p, q), 0.5);
    const off = (UI.labelGapPx + box.heightPx / 2) * mPerPx;
    out.push({
      key: `bedge-${i}`,
      lngLat: toLngLat(add(mid, scale(outwardNormal(p, q, ccw), off)), zone),
      text,
      className: `building-edge${isEntrance ? ' entrance' : ''}`,
    });
  }
  return out;
}

/** 地図のラベルの建物の大きさ（長方形は間口×奥行き、多角形は面積） */
function buildingLabel(b: Building): string {
  if (b.shape.kind !== 'rect') return `建物 ${formatArea(buildingAreaM2(b))}`;
  const even = b.entrance.edgeIndex % 2 === 0;
  const front = even ? b.shape.widthM : b.shape.depthM;
  const depth = even ? b.shape.depthM : b.shape.widthM;
  return `建物 ${front}×${depth} m`;
}

function polygonToLngLat(p: PolygonM, zone: PlaneZone): LngLat[][] {
  return [ringToLngLat(p.outer, zone), ...p.holes.map((h) => ringToLngLat(h, zone))];
}

function ringsToLngLat(rings: Ring[], zone: PlaneZone): LngLat[][] {
  return rings.map((r) => ringToLngLat(r, zone));
}

/** 地図を点の範囲へ寄せる。下は、案を表示したときの編集のツールバー（地図の下の中央）の分を空ける */
function fitToLngLats(map: maplibregl.Map, lngLats: readonly LngLat[], animate = true): void {
  const b = new maplibregl.LngLatBounds();
  for (const p of lngLats) b.extend(p);
  map.fitBounds(b, {
    padding: {
      top: UI.fitPaddingPx,
      left: UI.fitPaddingPx,
      right: UI.fitPaddingPx,
      bottom: UI.fitPaddingPx + UI.fitToolbarPx,
    },
    maxZoom: 19,
    animate,
  });
}

function makeHandleEl(className: string, title: string, text = ''): HTMLDivElement {
  const el = document.createElement('div');
  el.className = className;
  el.title = title;
  el.textContent = text;
  return el;
}

export function MapView() {
  const containerRef = useRef<HTMLDivElement>(null);
  const [map, setMap] = useState<maplibregl.Map | null>(null);
  const [ready, setReady] = useState(false);
  const controllerRef = useRef<SiteDrawController | null>(null);
  const labelsRef = useRef<LabelLayer | null>(null);
  const overlayRef = useRef<OverlayLayers | null>(null);
  const rotateMarkerRef = useRef<maplibregl.Marker | null>(null);
  const rotatingRef = useRef(false);
  const buildingEntranceMarkerRef = useRef<maplibregl.Marker | null>(null);
  const draggingBuildingEntranceRef = useRef(false);
  const entranceMarkersRef = useRef(new Map<string, maplibregl.Marker>());
  const draggingEntranceRef = useRef<string | null>(null);

  const basemap = useUiStore((s) => s.basemap);
  const vectorBasemapFailed = useUiStore((s) => s.vectorBasemapFailed);
  const setBasemap = useUiStore((s) => s.setBasemap);
  const draft = useUiStore((s) => s.draft);
  const drawMode = useUiStore((s) => s.drawMode);
  const drawTarget = useUiStore((s) => s.drawTarget);
  const placing = useUiStore((s) => s.placing);
  const aligning = placing === 'align';
  const showBuildable = useUiStore((s) => s.showBuildable);
  const showLayout = useUiStore((s) => s.showLayout);
  const selection = useUiStore((s) => s.selection);
  const entranceEdgeFocus = useUiStore((s) => s.entranceEdgeFocus);
  const site = useProjectStore((s) => s.project.site);
  const building = useProjectStore((s) => s.project.building);
  const entrances = useProjectStore((s) => s.project.entrances);
  const exclusions = useProjectStore((s) => s.project.exclusions);
  const buildable = useBuildable();
  const plan = useEffectivePlan();
  const faded = useResultStore((s) => s.status === 'running' || s.stale);
  const std = useStandards();
  const stallLabelsRef = useRef<LabelLayer | null>(null);
  /** 区画の番号を表示しているか（そのズームでは、敷地の面積のラベルを隠す。重なるため） */
  const [stallNumbersShown, setStallNumbersShown] = useState(false);
  /** 地図のズーム（辺の長さのラベルを出入口の印からずらす量を、画面の px で決めるため） */
  const [zoom, setZoom] = useState<number | null>(null);

  // 地図と Terra Draw を 1 回だけ作る
  useEffect(() => {
    const el = containerRef.current;
    if (!el) return;
    const m = new maplibregl.Map({
      container: el,
      style: createMapStyle(),
      center: INITIAL_VIEW.center,
      zoom: INITIAL_VIEW.zoom,
      maxZoom: 21,
      // PNG 出力（M5）のため描画バッファを保持する
      canvasContextAttributes: { preserveDrawingBuffer: true },
      // Shift を押しながらのクリックは区画の複数選択に使う（Shift＋ドラッグの範囲ズームは使わない）
      boxZoom: false,
    });
    m.addControl(new maplibregl.NavigationControl({ showCompass: true }), 'top-right');
    m.addControl(new maplibregl.ScaleControl({ unit: 'metric' }), 'bottom-left');
    m.on('moveend', () => {
      const c = m.getCenter();
      useUiStore.getState().setMapCenter([c.lng, c.lat]);
    });
    m.on('zoomend', () => setZoom(m.getZoom()));
    // 最適化ベクトルタイルを読めないとき（国土地理院の公開が止まった、通信の失敗など）は、標準地図を画像のタイルに
    // 戻す（DECISIONS V-4）。ほかのエラーは、リスナーがないときの MapLibre と同じくコンソールに出す
    m.on('error', (e) => {
      if ('sourceId' in e && e.sourceId === GSI_VECTOR_SOURCE) {
        const ui = useUiStore.getState();
        if (!ui.vectorBasemapFailed) {
          console.warn(
            '最適化ベクトルタイルを読めないため、標準地図を画像のタイルにします',
            e.error,
          );
          ui.setVectorBasemapFailed(true);
        }
        return;
      }
      console.error(e.error ?? e);
    });
    m.on('load', () => {
      const ctrl = new SiteDrawController(m, {
        onDraft: (lngLats) => useUiStore.getState().setDraft(lngLats),
        onDrawn: finishDrawing,
        onEdited: applyMapEdit,
        onExclusionDrawn: finishExclusionDrawing,
        onExclusionEdited: applyExclusionEdit,
      });
      controllerRef.current = ctrl;
      registerSiteDraw(ctrl);
      overlayRef.current = new OverlayLayers(m);
      labelsRef.current = new LabelLayer(m);
      stallLabelsRef.current = new LabelLayer(m);
      setZoom(m.getZoom());
      setReady(true);
    });

    // 建物の本体をドラッグして動かす
    m.on('mouseenter', BUILDING_FILL_LAYER, () => {
      const ui = useUiStore.getState();
      if (ui.drawMode !== 'drawing' && ui.placing === 'none') m.getCanvas().style.cursor = 'move';
    });
    m.on('mouseleave', BUILDING_FILL_LAYER, () => {
      m.getCanvas().style.cursor = '';
    });
    /** 建物のドラッグを始める。始められなければ null。返す関数は、指・マウスの位置で建物を動かす */
    const beginBuildingDrag = (at: maplibregl.LngLat): ((ll: maplibregl.LngLat) => void) | null => {
      const ui = useUiStore.getState();
      const st = useProjectStore.getState();
      const b = st.project.building;
      const s = st.project.site;
      if (ui.drawMode === 'drawing' || ui.placing !== 'none' || !b || !s) return null;
      const zone = s.epsgZone;
      const start = toPlane([at.lng, at.lat], zone);
      const c0 = b.center;
      return (ll) => {
        const p = toPlane([ll.lng, ll.lat], zone);
        useProjectStore.getState().updateBuilding({ center: add(c0, sub(p, start)) });
      };
    };
    /** 地図上の印（建物の入口・回転のハンドルなど）を押したか。印のドラッグで建物を動かさない */
    const onMarker = (ev: Event): boolean =>
      ev.target instanceof Element && ev.target.closest('.maplibregl-marker') !== null;
    m.on('mousedown', BUILDING_FILL_LAYER, (e) => {
      if (onMarker(e.originalEvent)) return;
      const moveTo = beginBuildingDrag(e.lngLat);
      if (!moveTo) return;
      e.preventDefault(); // 地図を動かさない
      useUiStore.getState().setSelection({ kind: 'building' });
      const onMove = (ev: maplibregl.MapMouseEvent) => moveTo(ev.lngLat);
      m.on('mousemove', onMove);
      m.once('mouseup', () => {
        m.off('mousemove', onMove);
      });
    });
    // タッチ：1 本の指で建物をつかんだときだけ動かす（2 本の指の拡大・縮小は地図に任せる）
    m.on('touchstart', BUILDING_FILL_LAYER, (e) => {
      if (e.points.length !== 1 || onMarker(e.originalEvent)) return;
      const moveTo = beginBuildingDrag(e.lngLat);
      if (!moveTo) return;
      e.preventDefault(); // 地図を動かさない
      useUiStore.getState().setSelection({ kind: 'building' });
      const onMove = (ev: maplibregl.MapTouchEvent) => {
        if (ev.points.length !== 1) {
          end();
          return;
        }
        ev.preventDefault();
        moveTo(ev.lngLat);
      };
      const end = () => {
        m.off('touchmove', onMove);
        m.off('touchend', end);
        m.off('touchcancel', end);
      };
      m.on('touchmove', onMove);
      m.on('touchend', end);
      m.on('touchcancel', end);
    });

    // 出入口を置くモードのクリック。それ以外は、建物をクリック（タップ）すると選択し、
    // ほかの場所をクリックすると選択を外す
    m.on('click', (e) => {
      const ui = useUiStore.getState();
      // 図面の位置合わせのあいだは、AlignmentMapLayer が地図のクリックを受ける
      if (ui.placing === 'align') return;
      if (ui.placing === 'entrance') {
        if (placeEntranceAt([e.lngLat.lng, e.lngLat.lat], currentStandards()))
          setPlacingEntrance(false);
        return;
      }
      if (ui.drawMode === 'drawing') return;
      const onBuilding =
        m.getLayer(BUILDING_FILL_LAYER) !== undefined &&
        m.queryRenderedFeatures(e.point, { layers: [BUILDING_FILL_LAYER] }).length > 0;
      if (onBuilding) {
        ui.setSelection({ kind: 'building' });
        return;
      }
      // 区画をクリック（タップ）すると選ぶ（M5 の手動編集）。Shift・Ctrl（⌘）か「複数選択」で足す・外す
      const hit =
        m.getLayer(STALL_FILL_LAYER) !== undefined
          ? m.queryRenderedFeatures(e.point, { layers: [STALL_FILL_LAYER] })[0]
          : undefined;
      const id: unknown = hit?.properties['id'];
      if (typeof id === 'string') {
        const oe = e.originalEvent;
        const mod = oe.shiftKey || oe.ctrlKey || oe.metaKey;
        clickStall(id, ui.multiSelect || mod);
        return;
      }
      // 複数選択のあいだは、区画の外をタップしても選択を外さない（押し間違えで選び直しにならないように）
      if (ui.selection && !(ui.multiSelect && ui.selection.kind === 'stalls')) {
        ui.setSelection(null);
      }
    });
    // Esc キーで選択を外す
    const onKey = (ev: KeyboardEvent) => {
      if (ev.key === 'Escape' && useUiStore.getState().selection) {
        useUiStore.getState().setSelection(null);
      }
    };
    window.addEventListener('keydown', onKey);

    setMap(m);
    registerMap(m);
    const entranceMarkers = entranceMarkersRef.current;
    return () => {
      window.removeEventListener('keydown', onKey);
      registerMap(null);
      registerSiteDraw(null);
      controllerRef.current?.destroy();
      controllerRef.current = null;
      labelsRef.current?.clear();
      rotateMarkerRef.current?.remove();
      for (const mk of entranceMarkers.values()) mk.remove();
      entranceMarkers.clear();
      m.remove();
    };
  }, []);

  // 背景の切り替え
  useEffect(() => {
    if (!map || !ready) return;
    applyBasemap(map, basemap, vectorBasemapFailed);
  }, [map, ready, basemap, vectorBasemapFailed]);

  // ストアの敷地 → 地図
  const siteLngLats = useMemo<LngLat[] | null>(
    () => (site ? ringToLngLat(site.boundary.outer, site.epsgZone) : null),
    [site],
  );
  useEffect(() => {
    if (!ready) return;
    controllerRef.current?.showSite(siteLngLats);
  }, [ready, siteLngLats]);

  // ストアの除外エリア → 地図
  const zone = site?.epsgZone ?? null;
  useEffect(() => {
    if (!ready) return;
    const items =
      zone === null
        ? []
        : exclusions.map((x) => ({ id: x.id, ring: ringToLngLat(x.polygon, zone) }));
    controllerRef.current?.showExclusions(items);
  }, [ready, exclusions, zone, drawMode]);

  // 出入口を置くあいだ・図面の位置合わせのあいだと、区画を選んでいるあいだ（手動編集）は Terra Draw を止める。
  // 案を地図に表示しているあいだは、敷地を選んだ状態にしない（辺の中点の印が区画に重なるため）
  const editingStalls = selection?.kind === 'stalls';
  const layoutOnMap = plan !== null && showLayout;
  useEffect(() => {
    if (!ready || !map) return;
    const ctrl = controllerRef.current;
    if (placing === 'align') {
      // カーソルは AlignmentMapLayer が決める
      ctrl?.pause();
    } else if (placing === 'entrance') {
      ctrl?.pause();
      map.getCanvas().style.cursor = 'crosshair';
    } else {
      map.getCanvas().style.cursor = '';
      if (drawMode !== 'drawing') {
        const sel = useUiStore.getState().selectedExclusionId;
        if (editingStalls) ctrl?.pause();
        else if (sel) ctrl?.selectExclusion(sel);
        else if (layoutOnMap) ctrl?.enterSelectModeWithoutSite();
        else ctrl?.enterEditMode();
      }
    }
    // drawMode は依存に入れない（作図の開始・終了は siteActions が Terra Draw を切り替える）
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [ready, map, placing, editingStalls, layoutOnMap]);

  // 作図して最初に敷地ができたら、その位置へ地図を寄せる（数値での作図のため）。
  // 画面の外にあるか、小さすぎて操作しにくいときだけ寄せる
  const prevHadSite = useRef(false);
  useEffect(() => {
    if (!map || !siteLngLats) {
      prevHadSite.current = false;
      return;
    }
    if (!prevHadSite.current && drawMode === 'editing') {
      const b = new maplibregl.LngLatBounds();
      for (const p of siteLngLats) b.extend(p);
      const sw = map.project(b.getSouthWest());
      const ne = map.project(b.getNorthEast());
      const tooSmall = Math.max(Math.abs(ne.x - sw.x), Math.abs(ne.y - sw.y)) < FIT_MIN_PX;
      if (!map.getBounds().contains(b.getCenter()) || tooSmall) fitToLngLats(map, siteLngLats);
    }
    prevHadSite.current = true;
  }, [map, siteLngLats, drawMode]);

  // プロジェクトを開いたら、敷地へ寄せる
  const fitSeq = useUiStore((s) => s.fitSeq);
  useEffect(() => {
    if (!map || fitSeq === 0) return;
    const s = useProjectStore.getState().project.site;
    if (s) fitToLngLats(map, ringToLngLat(s.boundary.outer, s.epsgZone), false);
  }, [map, fitSeq]);

  // ラベル（作図中は作図中の形、それ以外は敷地）
  useEffect(() => {
    const layer = labelsRef.current;
    if (!layer || !ready) return;
    if (drawMode === 'drawing' && drawTarget === 'site') {
      const first = draft[0];
      if (!first) {
        layer.clear();
        return;
      }
      const z = nearestZoneByOrigin(first[0], first[1]);
      layer.update(buildLabels(siteMetrics(ringToPlane(draft, z), false), z, false));
      return;
    }
    if (!site) {
      layer.clear();
      return;
    }
    // 出入口の番号の印に重ならないように、辺の長さのラベルをずらす。案を地図に表示しているときは、
    // 区画と番号に重ならないように、辺と頂点のラベルを敷地の外側に置く
    const ring = site.boundary.outer;
    const openings = new Map<number, EdgeSpan[]>();
    for (const e of entrances) {
      const g = entranceGeometry(ring, e);
      const a = ring[e.edgeIndex];
      const b = ring[(e.edgeIndex + 1) % ring.length];
      if (!g || !a || !b) continue;
      const list = openings.get(e.edgeIndex) ?? [];
      list.push([alongEdge(a, b, g.start), alongEdge(a, b, g.end)]);
      openings.set(e.edgeIndex, list);
    }
    const lat = toLngLat(ringCentroid(ring), site.epsgZone)[1];
    const shift: EdgeLabelShift | null =
      zoom !== null
        ? {
            openings,
            mPerPx: metersPerPixel(lat, zoom),
            ccw: signedArea(ring) > 0,
            outside: layoutOnMap,
          }
        : null;
    const labels = buildLabels(siteMetrics(ring, true), site.epsgZone, true, shift).filter(
      (l) => !(stallNumbersShown && l.key === 'area'),
    );
    if (building) {
      labels.push({
        key: 'building',
        lngLat: toLngLat(building.center, site.epsgZone),
        text: buildingLabel(building),
        className: 'building',
      });
      // 建物を選んでいるとき・パネルで入口の辺を選んでいるときは、建物の辺の番号を出す（M7-1-B）
      if (shift && (selection?.kind === 'building' || entranceEdgeFocus))
        labels.push(...buildingEdgeLabels(building, site.epsgZone, shift.mPerPx));
    }
    layer.update(labels);
  }, [
    ready,
    drawMode,
    drawTarget,
    draft,
    site,
    building,
    entrances,
    zoom,
    stallNumbersShown,
    layoutOnMap,
    selection,
    entranceEdgeFocus,
  ]);

  // 重ね表示（配置可能領域・セットバック・建物・出入口）
  useEffect(() => {
    const ov = overlayRef.current;
    if (!ov || !ready) return;
    if (!site || !buildable) {
      ov.update({
        buildable: [],
        fragments: [],
        setback: [],
        walkway: null,
        building: null,
        buildingSelected: false,
        buildingEntrance: null,
        buildingEntranceEdge: null,
        corners: [],
        entrances: [],
        showBuildable,
        layout: null,
      });
      return;
    }
    const z = site.epsgZone;
    const selectedIds = new Set(selection?.kind === 'stalls' ? selection.ids : []);
    const data: OverlayData = {
      buildable: buildable.islands.map((p) => polygonToLngLat(p, z)),
      fragments: buildable.fragments.map((p) => polygonToLngLat(p, z)),
      setback: site.setbackM > 0 ? buildable.inner.map((p) => polygonToLngLat(p, z)) : [],
      walkway:
        buildable.walkway && buildable.building
          ? ringsToLngLat([buildable.walkway, [...buildable.building].reverse()], z)
          : null,
      building: buildable.building ? ringsToLngLat([buildable.building], z) : null,
      buildingSelected: selection?.kind === 'building',
      buildingEntrance: building ? toLngLat(buildingEntrancePoint(building), z) : null,
      buildingEntranceEdge: building && entranceEdgeFocus ? entranceEdgeLngLat(building, z) : null,
      corners: [
        ...roadCornerVertices(
          site.boundary.outer,
          site.roadEdges,
          site.intersectionVertices,
          std.roadCornerMinTurnDeg,
        ),
      ].flatMap((v) => {
        const p = site.boundary.outer[v];
        return p ? [toLngLat(p, z)] : [];
      }),
      entrances: entrances.flatMap((e) => {
        const g = entranceGeometry(site.boundary.outer, e);
        return g
          ? [{ id: e.id, line: [toLngLat(g.start, z), toLngLat(g.end, z)], kind: e.kind }]
          : [];
      }),
      showBuildable,
      // 図面の位置合わせのあいだは、案を隠す（取り込む図形と空中写真を見やすくするため）
      layout:
        plan && showLayout && !aligning
          ? {
              stalls: plan.stalls.map((st) => ({
                id: st.id,
                coords: ringsToLngLat([st.polygon], z),
                kind: st.kind,
                locked: st.locked,
                selected: selectedIds.has(st.id),
              })),
              aisles: [...plan.aisles, ...plan.connectors].flatMap((a) =>
                aisleRects(a).map((r) => ({ coords: ringsToLngLat([r], z), kind: a.kind })),
              ),
              arrows: [...plan.aisles, ...plan.connectors].flatMap((a) =>
                aisleArrows(a).map((r) => ringsToLngLat([r], z)),
              ),
              turnarounds: plan.turnarounds.map((r) => ringsToLngLat([r], z)),
              cornerCuts: plan.cornerCuts.map((r) => ringsToLngLat([r], z)),
              opacity: faded ? UI.staleOpacity : 1,
            }
          : null,
    };
    ov.update(data);
  }, [
    ready,
    site,
    building,
    entrances,
    buildable,
    showBuildable,
    std,
    plan,
    showLayout,
    aligning,
    faded,
    selection,
    entranceEdgeFocus,
  ]);

  // 区画の番号（ズームしたときだけ、画面に見えている区画に出す）
  useEffect(() => {
    const layer = stallLabelsRef.current;
    if (!map || !ready || !layer) return;
    const zone = site?.epsgZone;
    const shown: LayoutResult | null = plan && showLayout && !aligning ? plan : null;
    const centers =
      shown && zone !== undefined
        ? shown.stalls.map((st) => ({
            id: st.id,
            number: st.number,
            locked: st.locked,
            lngLat: toLngLat(ringCentroid(st.polygon), zone),
          }))
        : [];
    const refresh = (): void => {
      if (centers.length === 0 || map.getZoom() < UI.stallLabelMinZoom) {
        layer.clear();
        setStallNumbersShown(false);
        return;
      }
      setStallNumbersShown(true);
      const b = map.getBounds();
      const labels: MapLabel[] = [];
      for (const c of centers) {
        if (!b.contains(c.lngLat)) continue;
        labels.push({
          key: `stall-${c.id}`,
          lngLat: c.lngLat,
          text: String(c.number),
          className: `stall-number${c.locked ? ' locked' : ''}${faded ? ' faded' : ''}`,
        });
        if (labels.length >= UI.stallLabelMax) break;
      }
      layer.update(labels);
    };
    refresh();
    map.on('moveend', refresh);
    return () => {
      map.off('moveend', refresh);
    };
  }, [map, ready, site, plan, showLayout, aligning, faded]);

  // 案が変わったら（Undo・再計算・案の切り替え）、案にない区画を選択から外す
  useEffect(() => {
    pruneStallSelection(plan && showLayout ? plan.stalls : []);
  }, [plan, showLayout]);

  // 建物がなくなったら選択を外す
  useEffect(() => {
    if (!building && useUiStore.getState().selection?.kind === 'building') {
      useUiStore.getState().setSelection(null);
    }
  }, [building]);

  // 建物の回転のハンドル。案を地図に表示しているあいだは、区画に重なるので、建物を選択したときだけ出す
  const layoutShown = plan !== null && showLayout;
  const showRotateHandle =
    building !== null && !aligning && (!layoutShown || selection?.kind === 'building');
  useEffect(() => {
    if (!map || !ready) return;
    if (!site || !building || !showRotateHandle) {
      if (!rotatingRef.current) {
        rotateMarkerRef.current?.remove();
        rotateMarkerRef.current = null;
      }
      return;
    }
    const z = site.epsgZone;
    let mk = rotateMarkerRef.current;
    if (!mk) {
      const el = makeHandleEl('rotate-handle', '建物を回転（ドラッグ）', '⟳');
      el.dataset['testid'] = 'rotate-handle';
      mk = new maplibregl.Marker({ element: el, draggable: true, anchor: 'center' })
        .setLngLat(toLngLat(rotateHandlePlane(building), z))
        .addTo(map);
      mk.on('dragstart', () => {
        rotatingRef.current = true;
      });
      const onDrag = (target: maplibregl.Marker) => {
        const st = useProjectStore.getState();
        const b = st.project.building;
        const s = st.project.site;
        if (!b || !s) return;
        const ll = target.getLngLat();
        const p = toPlane([ll.lng, ll.lat], s.epsgZone);
        const d = sub(p, b.center);
        if (Math.hypot(d.x, d.y) < 1e-6) return;
        st.updateBuilding({ rotationDeg: roundRotation(rotationFacing(d)) });
      };
      mk.on('drag', () => {
        if (rotateMarkerRef.current) onDrag(rotateMarkerRef.current);
      });
      mk.on('dragend', () => {
        rotatingRef.current = false;
        const st = useProjectStore.getState();
        const b = st.project.building;
        const s = st.project.site;
        if (b && s) rotateMarkerRef.current?.setLngLat(toLngLat(rotateHandlePlane(b), s.epsgZone));
      });
      rotateMarkerRef.current = mk;
    }
    if (!rotatingRef.current) mk.setLngLat(toLngLat(rotateHandlePlane(building), z));
  }, [map, ready, site, building, showRotateHandle]);

  // 建物の入口の印（ドラッグで外形の辺に沿って動かす。回転のハンドルと同じときに出す）
  useEffect(() => {
    if (!map || !ready) return;
    if (!site || !building || !showRotateHandle) {
      if (!draggingBuildingEntranceRef.current) {
        buildingEntranceMarkerRef.current?.remove();
        buildingEntranceMarkerRef.current = null;
      }
      return;
    }
    const z = site.epsgZone;
    let mk = buildingEntranceMarkerRef.current;
    if (!mk) {
      const el = makeHandleEl('building-entrance-handle', '建物の入口を動かす（ドラッグ）');
      el.dataset['testid'] = 'building-entrance-handle';
      mk = new maplibregl.Marker({ element: el, draggable: true, anchor: 'center' })
        .setLngLat(toLngLat(buildingEntrancePoint(building), z))
        .addTo(map);
      const marker = mk;
      marker.on('dragstart', () => {
        draggingBuildingEntranceRef.current = true;
      });
      marker.on('drag', () => {
        const st = useProjectStore.getState();
        const b = st.project.building;
        const s = st.project.site;
        if (!b || !s) return;
        const ll = marker.getLngLat();
        const p = toPlane([ll.lng, ll.lat], s.epsgZone);
        st.updateBuilding({ entrance: nearestOnBuildingOutline(b, p) });
      });
      marker.on('dragend', () => {
        draggingBuildingEntranceRef.current = false;
        const st = useProjectStore.getState();
        const b = st.project.building;
        const s = st.project.site;
        if (b && s) marker.setLngLat(toLngLat(buildingEntrancePoint(b), s.epsgZone));
      });
      buildingEntranceMarkerRef.current = mk;
    }
    if (!draggingBuildingEntranceRef.current) {
      mk.setLngLat(toLngLat(buildingEntrancePoint(building), z));
    }
  }, [map, ready, site, building, showRotateHandle]);

  // 出入口の印（ドラッグで道路の辺に沿って動かす）
  useEffect(() => {
    if (!map || !ready) return;
    const markers = entranceMarkersRef.current;
    const keep = new Set<string>();
    if (site) {
      const z = site.epsgZone;
      entrances.forEach((e, idx) => {
        const g = entranceGeometry(site.boundary.outer, e);
        if (!g) return;
        keep.add(e.id);
        let mk = markers.get(e.id);
        if (!mk) {
          const el = makeHandleEl('entrance-handle', '出入口を動かす（ドラッグ）');
          el.dataset['testid'] = 'entrance-handle';
          const id = e.id;
          mk = new maplibregl.Marker({ element: el, draggable: true, anchor: 'center' })
            .setLngLat(toLngLat(g.center, z))
            .addTo(map);
          const marker = mk;
          marker.on('dragstart', () => {
            draggingEntranceRef.current = id;
          });
          marker.on('drag', () => {
            const ll = marker.getLngLat();
            moveEntranceTo(id, [ll.lng, ll.lat]);
          });
          marker.on('dragend', () => {
            draggingEntranceRef.current = null;
            const st = useProjectStore.getState();
            const s = st.project.site;
            const cur = st.project.entrances.find((x) => x.id === id);
            const gg = s && cur ? entranceGeometry(s.boundary.outer, cur) : null;
            if (s && gg) marker.setLngLat(toLngLat(gg.center, s.epsgZone));
          });
          markers.set(e.id, mk);
        }
        const el = mk.getElement();
        el.textContent = String(idx + 1);
        el.dataset['kind'] = e.kind;
        if (draggingEntranceRef.current !== e.id) mk.setLngLat(toLngLat(g.center, z));
      });
    }
    for (const [id, mk] of markers) {
      if (!keep.has(id)) {
        mk.remove();
        markers.delete(id);
      }
    }
  }, [map, ready, site, entrances]);

  return (
    <div className={aligning ? 'map-wrap aligning' : 'map-wrap'}>
      <div ref={containerRef} className="map" data-testid="map" />
      <div className="basemap-switch" role="group" aria-label="背景地図">
        <button
          type="button"
          className={basemap === 'std' ? 'active' : ''}
          onClick={() => setBasemap('std')}
        >
          標準地図
        </button>
        <button
          type="button"
          className={basemap === 'photo' ? 'active' : ''}
          onClick={() => setBasemap('photo')}
        >
          空中写真
        </button>
      </div>
      <EditToolbar />
      <AlignmentMapLayer map={map} ready={ready} />
      <AlignmentBar />
      {drawMode === 'drawing' && (
        <div className="map-hint" role="status">
          {drawTarget === 'site' ? '敷地' : '除外エリア'}
          ：クリックで頂点を追加します。最初の頂点をクリックするか Enter キーで閉じます（Esc
          で中止）。
        </div>
      )}
      {placing === 'entrance' && (
        <div className="map-hint" role="status">
          道路に接する辺の近くをクリックして出入口を置きます（いちばん近い道路の辺に吸い付きます）。
        </div>
      )}
    </div>
  );
}
