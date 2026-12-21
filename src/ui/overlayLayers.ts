/**
 * 地図の重ね表示（MapLibre の GeoJSON レイヤー）：配置可能領域、配置（区画・車路・コネクタ・一方通行の
 * 矢印・転回スペース・隅切り）、セットバックの線、建物と歩行帯、建物の入口、敷地の出入口の開口。
 * React には依存しない。座標は経緯度で受け取る。
 *
 * Terra Draw のレイヤー（td-polygon など）より下に置き、敷地の頂点の操作を妨げないようにする。
 */

import type { ExpressionSpecification, GeoJSONSource, Map as MapLibreMap } from 'maplibre-gl';
import type { StallKind } from '../domain/types';
import type { LngLat } from '../geo/projection';

type Position = [number, number];
type PolygonCoords = Position[][];

export interface OverlayData {
  /** 配置可能領域 A の島（外周と穴） */
  buildable: PolygonCoords[];
  /** 捨てた破片 */
  fragments: PolygonCoords[];
  /** セットバックの内側の境界 */
  setback: PolygonCoords[];
  /** 建物＋歩行帯（建物の部分は穴） */
  walkway: PolygonCoords | null;
  building: PolygonCoords | null;
  /** 建物を選択している（輪郭を強調する） */
  buildingSelected: boolean;
  buildingEntrance: LngLat | null;
  /** 強調する建物の入口の辺（パネルで入口の辺を選んでいるとき。M7-1-B） */
  buildingEntranceEdge: [LngLat, LngLat] | null;
  /** 出入口の角（交差点の側端・道路の曲がり角）とみなす頂点 */
  corners: LngLat[];
  /** 出入口の開口（線分）と種類 */
  entrances: Array<{ id: string; line: [LngLat, LngLat]; kind: 'in' | 'out' | 'both' }>;
  showBuildable: boolean;
  /** 選んだ案の配置（M4）。表示しないときは null */
  layout: LayoutOverlay | null;
}

export interface StallOverlay {
  id: string;
  coords: PolygonCoords;
  kind: StallKind;
  /** ロックした区画（手動編集） */
  locked: boolean;
  /** 選択している区画（手動編集） */
  selected: boolean;
}

export interface LayoutOverlay {
  stalls: StallOverlay[];
  aisles: Array<{ coords: PolygonCoords; kind: 'main' | 'cross' | 'connector' }>;
  arrows: PolygonCoords[];
  /** 行き止まりの転回スペース */
  turnarounds: PolygonCoords[];
  /** 回転のための隅切り（扇形） */
  cornerCuts: PolygonCoords[];
  /** 不透明度の倍率（計算中・古い結果は薄くする） */
  opacity: number;
}

export const OVERLAY_COLORS = {
  buildable: '#2b8a3e',
  fragment: '#868e96',
  setback: '#e8590c',
  walkway: '#adb5bd',
  building: '#495057',
  entrance: { in: '#1971c2', out: '#c2255c', both: '#5f3dc4' },
  corner: '#d6336c',
  stall: '#0c8599',
  stallKei: '#66a80f',
  stallAccessible: '#1c7ed6',
  locked: '#212529',
  aisle: '#868e96',
  crossAisle: '#5c677d',
  connector: '#7048e8',
  arrow: '#2f9e44',
  turnaround: '#f08c00',
  cornerCut: '#e03131',
  /** 建物の辺の番号と、強調する入口の辺（敷地の辺のラベルのオレンジと見分ける。styles.css の .map-label.building-edge） */
  buildingEdge: '#0b7285',
} as const;

/** 建物のレイヤーの id（ドラッグの判定に使う） */
export const BUILDING_FILL_LAYER = 'pl-building-fill';
/** 区画のレイヤーの id（クリック・タップで区画を選ぶ） */
export const STALL_FILL_LAYER = 'pl-stalls-fill';
/** 選択しているものの輪郭の色 */
export const SELECTED_COLOR = '#f08c00';

const SOURCES = [
  'pl-buildable',
  'pl-fragments',
  'pl-setback',
  'pl-walkway',
  'pl-building',
  'pl-building-entrance',
  'pl-building-edge',
  'pl-entrances',
  'pl-corners',
  'pl-aisles',
  'pl-stalls',
  'pl-arrows',
  'pl-turnarounds',
  'pl-cuts',
] as const;

type SourceId = (typeof SOURCES)[number];

function close(ring: Position[]): Position[] {
  const first = ring[0];
  return first ? [...ring, first] : ring;
}

function polygonFeatures(polys: PolygonCoords[]): GeoJSON.FeatureCollection {
  return {
    type: 'FeatureCollection',
    features: polys.map((rings) => ({
      type: 'Feature',
      properties: {},
      geometry: { type: 'Polygon', coordinates: rings.map(close) },
    })),
  };
}

const EMPTY: GeoJSON.FeatureCollection = { type: 'FeatureCollection', features: [] };

/** 配置のレイヤーと、不透明度の基準値（薄く表示するときは倍率を掛ける） */
const LAYOUT_OPACITY: ReadonlyArray<[string, 'fill-opacity' | 'line-opacity', number]> = [
  ['pl-aisles-fill', 'fill-opacity', 0.35],
  ['pl-turnarounds-fill', 'fill-opacity', 0.35],
  ['pl-stalls-fill', 'fill-opacity', 0.22],
  ['pl-stalls-line', 'line-opacity', 1],
  ['pl-stalls-kind-fill', 'fill-opacity', 0.5],
  ['pl-stalls-locked', 'line-opacity', 1],
  ['pl-stalls-sel-fill', 'fill-opacity', 0.45],
  ['pl-stalls-sel-line', 'line-opacity', 1],
  ['pl-arrows-fill', 'fill-opacity', 0.9],
  ['pl-cuts-line', 'line-opacity', 1],
];

export class OverlayLayers {
  private layoutOpacity = 1;
  private buildingSelected = false;

  constructor(private readonly map: MapLibreMap) {
    for (const id of SOURCES) map.addSource(id, { type: 'geojson', data: EMPTY });
    const before = map.getLayer('td-polygon') ? 'td-polygon' : undefined;
    const add = (layer: Parameters<MapLibreMap['addLayer']>[0]): void => {
      map.addLayer(layer, before);
    };
    add({
      id: 'pl-buildable-fill',
      type: 'fill',
      source: 'pl-buildable',
      paint: { 'fill-color': OVERLAY_COLORS.buildable, 'fill-opacity': 0.18 },
    });
    add({
      id: 'pl-buildable-line',
      type: 'line',
      source: 'pl-buildable',
      paint: { 'line-color': OVERLAY_COLORS.buildable, 'line-width': 1.5 },
    });
    add({
      id: 'pl-fragments-fill',
      type: 'fill',
      source: 'pl-fragments',
      paint: { 'fill-color': OVERLAY_COLORS.fragment, 'fill-opacity': 0.35 },
    });
    // 配置：車路 → 転回スペース → 区画 → 矢印 → 隅切りの順に重ねる
    add({
      id: 'pl-aisles-fill',
      type: 'fill',
      source: 'pl-aisles',
      paint: {
        'fill-color': [
          'match',
          ['get', 'kind'],
          'cross',
          OVERLAY_COLORS.crossAisle,
          'connector',
          OVERLAY_COLORS.connector,
          OVERLAY_COLORS.aisle,
        ],
        'fill-opacity': 0.35,
      },
    });
    add({
      id: 'pl-turnarounds-fill',
      type: 'fill',
      source: 'pl-turnarounds',
      paint: { 'fill-color': OVERLAY_COLORS.turnaround, 'fill-opacity': 0.35 },
    });
    const kindColor: ExpressionSpecification = [
      'match',
      ['get', 'kind'],
      'kei',
      OVERLAY_COLORS.stallKei,
      'accessible',
      OVERLAY_COLORS.stallAccessible,
      OVERLAY_COLORS.stall,
    ];
    add({
      id: STALL_FILL_LAYER,
      type: 'fill',
      source: 'pl-stalls',
      paint: { 'fill-color': kindColor, 'fill-opacity': 0.22 },
    });
    add({
      id: 'pl-stalls-line',
      type: 'line',
      source: 'pl-stalls',
      paint: { 'line-color': kindColor, 'line-width': 1.2 },
    });
    // 軽自動車・車いす使用者用の区画は濃く塗る（標準の区画と見分けやすいように）
    add({
      id: 'pl-stalls-kind-fill',
      type: 'fill',
      source: 'pl-stalls',
      filter: ['!=', ['get', 'kind'], 'standard'],
      paint: { 'fill-color': kindColor, 'fill-opacity': 0.5 },
    });
    // ロックした区画は黒の破線で囲む
    add({
      id: 'pl-stalls-locked',
      type: 'line',
      source: 'pl-stalls',
      filter: ['==', ['get', 'locked'], true],
      paint: { 'line-color': OVERLAY_COLORS.locked, 'line-width': 2, 'line-dasharray': [2, 1.5] },
    });
    // 選択している区画はオレンジで塗る
    add({
      id: 'pl-stalls-sel-fill',
      type: 'fill',
      source: 'pl-stalls',
      filter: ['==', ['get', 'selected'], true],
      paint: { 'fill-color': SELECTED_COLOR, 'fill-opacity': 0.45 },
    });
    add({
      id: 'pl-stalls-sel-line',
      type: 'line',
      source: 'pl-stalls',
      filter: ['==', ['get', 'selected'], true],
      paint: { 'line-color': SELECTED_COLOR, 'line-width': 3 },
    });
    add({
      id: 'pl-arrows-fill',
      type: 'fill',
      source: 'pl-arrows',
      paint: { 'fill-color': OVERLAY_COLORS.arrow, 'fill-opacity': 0.9 },
    });
    add({
      id: 'pl-cuts-line',
      type: 'line',
      source: 'pl-cuts',
      paint: {
        'line-color': OVERLAY_COLORS.cornerCut,
        'line-width': 1.5,
        'line-dasharray': [2, 1.5],
      },
    });
    add({
      id: 'pl-setback-line',
      type: 'line',
      source: 'pl-setback',
      paint: {
        'line-color': OVERLAY_COLORS.setback,
        'line-width': 1.5,
        'line-dasharray': [3, 2],
      },
    });
    add({
      id: 'pl-walkway-fill',
      type: 'fill',
      source: 'pl-walkway',
      paint: { 'fill-color': OVERLAY_COLORS.walkway, 'fill-opacity': 0.45 },
    });
    add({
      id: BUILDING_FILL_LAYER,
      type: 'fill',
      source: 'pl-building',
      paint: { 'fill-color': OVERLAY_COLORS.building, 'fill-opacity': 0.75 },
    });
    add({
      id: 'pl-building-line',
      type: 'line',
      source: 'pl-building',
      paint: { 'line-color': '#212529', 'line-width': 2 },
    });
    add({
      id: 'pl-building-edge',
      type: 'line',
      source: 'pl-building-edge',
      layout: { 'line-cap': 'round' },
      paint: { 'line-color': OVERLAY_COLORS.buildingEdge, 'line-width': 7, 'line-opacity': 0.9 },
    });
    add({
      id: 'pl-building-entrance',
      type: 'circle',
      source: 'pl-building-entrance',
      paint: {
        'circle-radius': 6,
        'circle-color': '#fab005',
        'circle-stroke-color': '#212529',
        'circle-stroke-width': 2,
      },
    });
    add({
      id: 'pl-entrances-line',
      type: 'line',
      source: 'pl-entrances',
      layout: { 'line-cap': 'butt' },
      paint: {
        'line-width': 8,
        'line-color': [
          'match',
          ['get', 'kind'],
          'in',
          OVERLAY_COLORS.entrance.in,
          'out',
          OVERLAY_COLORS.entrance.out,
          OVERLAY_COLORS.entrance.both,
        ],
      },
    });
    this.addCornerLayer();
  }

  private addCornerLayer(): void {
    // 頂点の操作の印（Terra Draw）より下に置く
    this.map.addLayer(
      {
        id: 'pl-corners',
        type: 'circle',
        source: 'pl-corners',
        paint: {
          'circle-radius': 9,
          'circle-color': 'rgba(0,0,0,0)',
          'circle-stroke-color': OVERLAY_COLORS.corner,
          'circle-stroke-width': 2.5,
        },
      },
      this.map.getLayer('td-polygon') ? 'td-polygon' : undefined,
    );
  }

  private setData(id: SourceId, data: GeoJSON.FeatureCollection): void {
    const src = this.map.getSource(id) as GeoJSONSource | undefined;
    src?.setData(data);
  }

  update(d: OverlayData): void {
    this.setData('pl-buildable', polygonFeatures(d.showBuildable ? d.buildable : []));
    this.setData('pl-fragments', polygonFeatures(d.showBuildable ? d.fragments : []));
    this.setData('pl-setback', polygonFeatures(d.setback));
    this.setData('pl-stalls', {
      type: 'FeatureCollection',
      features: (d.layout?.stalls ?? []).map((st) => ({
        type: 'Feature',
        properties: { id: st.id, kind: st.kind, locked: st.locked, selected: st.selected },
        geometry: { type: 'Polygon', coordinates: st.coords.map(close) },
      })),
    });
    this.setData('pl-arrows', polygonFeatures(d.layout?.arrows ?? []));
    this.setData('pl-turnarounds', polygonFeatures(d.layout?.turnarounds ?? []));
    this.setData('pl-cuts', polygonFeatures(d.layout?.cornerCuts ?? []));
    const op = d.layout?.opacity ?? 1;
    if (op !== this.layoutOpacity) {
      this.layoutOpacity = op;
      for (const [id, prop, base] of LAYOUT_OPACITY) {
        this.map.setPaintProperty(id, prop, base * op);
      }
    }
    this.setData('pl-aisles', {
      type: 'FeatureCollection',
      features: (d.layout?.aisles ?? []).map((a) => ({
        type: 'Feature',
        properties: { kind: a.kind },
        geometry: { type: 'Polygon', coordinates: a.coords.map(close) },
      })),
    });
    this.setData('pl-walkway', polygonFeatures(d.walkway ? [d.walkway] : []));
    this.setData('pl-building', polygonFeatures(d.building ? [d.building] : []));
    if (d.buildingSelected !== this.buildingSelected) {
      this.buildingSelected = d.buildingSelected;
      this.map.setPaintProperty(
        'pl-building-line',
        'line-color',
        d.buildingSelected ? SELECTED_COLOR : '#212529',
      );
      this.map.setPaintProperty('pl-building-line', 'line-width', d.buildingSelected ? 4 : 2);
    }
    this.setData('pl-building-entrance', {
      type: 'FeatureCollection',
      features: d.buildingEntrance
        ? [
            {
              type: 'Feature',
              properties: {},
              geometry: { type: 'Point', coordinates: d.buildingEntrance },
            },
          ]
        : [],
    });
    this.setData('pl-building-edge', {
      type: 'FeatureCollection',
      features: d.buildingEntranceEdge
        ? [
            {
              type: 'Feature',
              properties: {},
              geometry: { type: 'LineString', coordinates: d.buildingEntranceEdge },
            },
          ]
        : [],
    });
    this.setData('pl-corners', {
      type: 'FeatureCollection',
      features: d.corners.map((c) => ({
        type: 'Feature',
        properties: {},
        geometry: { type: 'Point', coordinates: c },
      })),
    });
    this.setData('pl-entrances', {
      type: 'FeatureCollection',
      features: d.entrances.map((e) => ({
        type: 'Feature',
        properties: { id: e.id, kind: e.kind },
        geometry: { type: 'LineString', coordinates: e.line },
      })),
    });
  }
}
