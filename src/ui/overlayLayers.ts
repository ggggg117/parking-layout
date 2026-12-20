/**
 * 地図の重ね表示（MapLibre の GeoJSON レイヤー）：配置可能領域、配置（区画・車路・一方通行の矢印）、
 * セットバックの線、建物と歩行帯、建物の入口、敷地の出入口の開口。React には依存しない。
 * 座標は経緯度で受け取る。
 *
 * Terra Draw のレイヤー（td-polygon など）より下に置き、敷地の頂点の操作を妨げないようにする。
 */

import type { GeoJSONSource, Map as MapLibreMap } from 'maplibre-gl';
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
  buildingEntrance: LngLat | null;
  /** 出入口の角（交差点の側端・道路の曲がり角）とみなす頂点 */
  corners: LngLat[];
  /** 出入口の開口（線分）と種類 */
  entrances: Array<{ id: string; line: [LngLat, LngLat]; kind: 'in' | 'out' | 'both' }>;
  showBuildable: boolean;
  /** 1 つの候補の配置（M3）。表示しないときは null */
  layout: LayoutOverlay | null;
}

export interface LayoutOverlay {
  stalls: PolygonCoords[];
  aisles: Array<{ coords: PolygonCoords; kind: 'main' | 'cross' | 'connector' }>;
  arrows: PolygonCoords[];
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
  aisle: '#868e96',
  crossAisle: '#5c677d',
  arrow: '#2f9e44',
} as const;

/** 建物のレイヤーの id（ドラッグの判定に使う） */
export const BUILDING_FILL_LAYER = 'pl-building-fill';

const SOURCES = [
  'pl-buildable',
  'pl-fragments',
  'pl-setback',
  'pl-walkway',
  'pl-building',
  'pl-building-entrance',
  'pl-entrances',
  'pl-corners',
  'pl-aisles',
  'pl-stalls',
  'pl-arrows',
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

export class OverlayLayers {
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
    // 配置（M3）：車路 → 区画 → 矢印の順に重ねる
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
          OVERLAY_COLORS.aisle,
        ],
        'fill-opacity': 0.35,
      },
    });
    add({
      id: 'pl-stalls-fill',
      type: 'fill',
      source: 'pl-stalls',
      paint: { 'fill-color': OVERLAY_COLORS.stall, 'fill-opacity': 0.22 },
    });
    add({
      id: 'pl-stalls-line',
      type: 'line',
      source: 'pl-stalls',
      paint: { 'line-color': OVERLAY_COLORS.stall, 'line-width': 1.2 },
    });
    add({
      id: 'pl-arrows-fill',
      type: 'fill',
      source: 'pl-arrows',
      paint: { 'fill-color': OVERLAY_COLORS.arrow, 'fill-opacity': 0.9 },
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
    this.setData('pl-stalls', polygonFeatures(d.layout?.stalls ?? []));
    this.setData('pl-arrows', polygonFeatures(d.layout?.arrows ?? []));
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
