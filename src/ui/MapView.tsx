/**
 * 左側の地図。背景（地理院タイル）の切り替え、敷地の作図・頂点の編集、辺の長さ・内角・面積のラベル。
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
  type LngLat,
} from '../geo/projection';
import { siteMetrics, type SiteMetricsResult } from '../geo/siteMetrics';
import type { PlaneZone } from '../domain/types';
import { useProjectStore } from '../store/projectStore';
import { useUiStore, type Basemap } from '../store/uiStore';
import { BASEMAP_LAYER, INITIAL_VIEW, createMapStyle } from './mapStyle';
import { LabelLayer, type MapLabel } from './labelLayer';
import { SiteDrawController } from './siteDraw';
import { applyMapEdit, finishDrawing, registerSiteDraw } from './siteActions';
import { formatArea, formatDeg, formatLength } from './format';

function buildLabels(m: SiteMetricsResult, zone: PlaneZone, closed: boolean): MapLabel[] {
  const labels: MapLabel[] = [];
  for (const e of m.edges) {
    labels.push({
      key: `edge-${e.index}`,
      lngLat: toLngLat(e.mid, zone),
      text: formatLength(e.lengthM),
      className: 'edge',
    });
  }
  if (closed || m.vertices.length >= 3) {
    m.interiorAnglesDeg.forEach((a, i) => {
      const v = m.vertices[i];
      if (!v || !Number.isFinite(a)) return;
      labels.push({
        key: `angle-${i}`,
        lngLat: toLngLat(v, zone),
        text: formatDeg(a),
        className: 'angle',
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

export function MapView() {
  const containerRef = useRef<HTMLDivElement>(null);
  const [map, setMap] = useState<maplibregl.Map | null>(null);
  const [ready, setReady] = useState(false);
  const controllerRef = useRef<SiteDrawController | null>(null);
  const labelsRef = useRef<LabelLayer | null>(null);

  const basemap = useUiStore((s) => s.basemap);
  const setBasemap = useUiStore((s) => s.setBasemap);
  const draft = useUiStore((s) => s.draft);
  const drawMode = useUiStore((s) => s.drawMode);
  const site = useProjectStore((s) => s.project.site);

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
    });
    m.addControl(new maplibregl.NavigationControl({ showCompass: true }), 'top-right');
    m.addControl(new maplibregl.ScaleControl({ unit: 'metric' }), 'bottom-left');
    m.on('moveend', () => {
      const c = m.getCenter();
      useUiStore.getState().setMapCenter([c.lng, c.lat]);
    });
    m.on('load', () => {
      const ctrl = new SiteDrawController(m, {
        onDraft: (lngLats) => useUiStore.getState().setDraft(lngLats),
        onDrawn: finishDrawing,
        onEdited: applyMapEdit,
      });
      controllerRef.current = ctrl;
      registerSiteDraw(ctrl);
      labelsRef.current = new LabelLayer(m);
      setReady(true);
    });
    setMap(m);
    return () => {
      registerSiteDraw(null);
      controllerRef.current?.destroy();
      controllerRef.current = null;
      labelsRef.current?.clear();
      m.remove();
    };
  }, []);

  // 背景の切り替え
  useEffect(() => {
    if (!map || !ready) return;
    for (const [key, layer] of Object.entries(BASEMAP_LAYER) as Array<[Basemap, string]>) {
      map.setLayoutProperty(layer, 'visibility', key === basemap ? 'visible' : 'none');
    }
  }, [map, ready, basemap]);

  // ストアの敷地 → 地図
  const siteLngLats = useMemo<LngLat[] | null>(
    () => (site ? ringToLngLat(site.boundary.outer, site.epsgZone) : null),
    [site],
  );
  useEffect(() => {
    if (!ready) return;
    controllerRef.current?.showSite(siteLngLats);
  }, [ready, siteLngLats]);

  // 作図して最初に敷地ができたら、その位置へ地図を寄せる（数値での作図のため）
  const prevHadSite = useRef(false);
  useEffect(() => {
    if (!map || !siteLngLats) {
      prevHadSite.current = false;
      return;
    }
    if (!prevHadSite.current && drawMode === 'editing') {
      const b = new maplibregl.LngLatBounds();
      for (const p of siteLngLats) b.extend(p);
      if (!map.getBounds().contains(b.getCenter())) map.fitBounds(b, { padding: 80, maxZoom: 19 });
    }
    prevHadSite.current = true;
  }, [map, siteLngLats, drawMode]);

  // ラベル（作図中は作図中の形、それ以外は敷地）
  useEffect(() => {
    const layer = labelsRef.current;
    if (!layer || !ready) return;
    if (drawMode === 'drawing') {
      const first = draft[0];
      if (!first) {
        layer.clear();
        return;
      }
      const zone = nearestZoneByOrigin(first[0], first[1]);
      layer.update(buildLabels(siteMetrics(ringToPlane(draft, zone), false), zone, false));
      return;
    }
    if (!site) {
      layer.clear();
      return;
    }
    layer.update(buildLabels(siteMetrics(site.boundary.outer, true), site.epsgZone, true));
  }, [ready, drawMode, draft, site]);

  return (
    <div className="map-wrap">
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
      {drawMode === 'drawing' && (
        <div className="map-hint" role="status">
          クリックで頂点を追加します。最初の頂点をクリックするか Enter キーで閉じます（Esc
          で中止）。
        </div>
      )}
    </div>
  );
}
