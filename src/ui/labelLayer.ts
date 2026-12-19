/**
 * 地図上の文字ラベル（辺の長さ・内角・面積）。
 * MapLibre の symbol レイヤーはフォントのサーバーが必要なので、HTML のマーカーで描く。
 */

import * as maplibregl from 'maplibre-gl';
import type { Map as MapLibreMap } from 'maplibre-gl';
import type { LngLat } from '../geo/projection';

export interface MapLabel {
  key: string;
  lngLat: LngLat;
  text: string;
  className: string;
}

export class LabelLayer {
  /**
   * el はラベルの文字を入れる内側の要素。外側（マーカーの要素）の class は
   * MapLibre が位置合わせに使う（maplibregl-marker）ので触らない。
   */
  private readonly markers = new Map<string, { marker: maplibregl.Marker; el: HTMLDivElement }>();

  constructor(private readonly map: MapLibreMap) {}

  update(labels: readonly MapLabel[]): void {
    const keep = new Set<string>();
    for (const l of labels) {
      keep.add(l.key);
      let m = this.markers.get(l.key);
      if (!m) {
        const outer = document.createElement('div');
        outer.className = 'map-label-anchor';
        const el = document.createElement('div');
        outer.appendChild(el);
        const marker = new maplibregl.Marker({ element: outer, anchor: 'center' })
          .setLngLat(l.lngLat)
          .addTo(this.map);
        m = { marker, el };
        this.markers.set(l.key, m);
      }
      m.marker.setLngLat(l.lngLat);
      if (m.el.textContent !== l.text) m.el.textContent = l.text;
      const cls = `map-label ${l.className}`;
      if (m.el.className !== cls) m.el.className = cls;
    }
    for (const [key, m] of this.markers) {
      if (!keep.has(key)) {
        m.marker.remove();
        this.markers.delete(key);
      }
    }
  }

  clear(): void {
    this.update([]);
  }
}
