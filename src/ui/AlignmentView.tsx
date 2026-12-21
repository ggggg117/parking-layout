/**
 * 独自の座標の図面の位置合わせ（設計書 M7 §6、M7-3）の画面。
 *
 *   - AlignmentMapLayer：地図に取り込む図形を出し、ドラッグで移動、回転のハンドルで回転、
 *     2 点合わせの点を押す操作を受ける（マウス・タッチ）
 *   - AlignmentBar：地図の下のツールバー（操作の説明・回転角・2 点合わせ・確定・やめる）
 *
 * 状態は importStore の session.align。操作は alignActions に任せる。
 */

import * as maplibregl from 'maplibre-gl';
import { useEffect, useMemo, useRef, useState } from 'react';
import { toLngLat, toPlane, type LngLat } from '../geo/projection';
import { sub } from '../geo/vec';
import {
  alignCenter,
  alignPoint,
  alignRing,
  handlePosition,
  handleRadius,
  moveAlign,
  rotationTowards,
  scaleMismatch,
  withRotation,
} from '../import/align';
import { useImportStore, type AlignSession } from '../store/importStore';
import { useProjectStore } from '../store/projectStore';
import { AlignLayer, ALIGN_FILL_LAYER, type AlignOverlayData } from './alignLayer';
import {
  backToImportDialog,
  baseRings,
  cancelAlignment,
  cancelTwoPoint,
  commitAlignment,
  pickAlignPoint,
  resetAlignment,
  setAlignRotation,
  setAlignTransform,
  snapDistanceM,
  startTwoPoint,
} from './alignActions';
import { useStandards } from './derived';
import { metersPerPixel } from './edgeLabelPlacement';
import { NumberField } from './NumberField';
import { UI } from '../config/ui';

function getAlign(): AlignSession | null {
  return useImportStore.getState().session?.align ?? null;
}

function useAlign(): AlignSession | null {
  return useImportStore((s) => s.session?.align ?? null);
}

/** 地図の点（経緯度）を、位置合わせの系の座標にする */
function planeAt(al: AlignSession, ll: maplibregl.LngLat) {
  return toPlane([ll.lng, ll.lat], al.plan.targetZone);
}

/** 押したのが地図上の印（回転のハンドルなど）か。印の操作で図形を動かさない */
function onMarker(ev: Event): boolean {
  return ev.target instanceof Element && ev.target.closest('.maplibregl-marker') !== null;
}

function overlayData(al: AlignSession): AlignOverlayData {
  const t = al.transform;
  const z = al.plan.targetZone;
  const ll = (r: readonly { x: number; y: number }[]): LngLat[] =>
    alignRing([...r], t).map((p) => toLngLat(p, z));
  const p = al.plan.placed;
  return {
    shapes: [
      ...(p.site ? [{ kind: 'site' as const, ring: ll(p.site) }] : []),
      ...(p.building ? [{ kind: 'building' as const, ring: ll(p.building) }] : []),
      ...p.exclusions.map((r) => ({ kind: 'exclusion' as const, ring: ll(r) })),
    ],
    context: al.context.map(ll),
  };
}

/**
 * 位置合わせのツールバーが地図に重なっている高さ [px]。狭い画面ではツールバーを地図の下に出すので 0
 */
function barOverlapPx(map: maplibregl.Map): number {
  const bar = map.getContainer().parentElement?.querySelector('.align-bar');
  if (!bar) return 0;
  const overlap =
    map.getContainer().getBoundingClientRect().bottom - bar.getBoundingClientRect().top;
  return Math.max(0, overlap);
}

function makeMarkerEl(className: string, text: string, title: string): HTMLDivElement {
  const el = document.createElement('div');
  el.className = className;
  el.textContent = text;
  el.title = title;
  return el;
}

export function AlignmentMapLayer({ map, ready }: { map: maplibregl.Map | null; ready: boolean }) {
  const align = useAlign();
  const active = align !== null;
  const layerRef = useRef<AlignLayer | null>(null);
  const rotateRef = useRef<maplibregl.Marker | null>(null);
  const rotatingRef = useRef(false);
  const picksRef = useRef(new Map<string, maplibregl.Marker>());
  const fittedRef = useRef<AlignSession['plan'] | null>(null);

  // 図形の表示
  useEffect(() => {
    if (!map || !ready) return;
    layerRef.current ??= new AlignLayer(map);
    const layer = layerRef.current;
    if (!align) layer.clear();
    else layer.update(overlayData(align));
  }, [map, ready, align]);

  // 位置合わせを始めたら、取り込む図形（と今の敷地）が見えるように地図を寄せる
  useEffect(() => {
    if (!map || !ready || !align) {
      fittedRef.current = null;
      return;
    }
    if (fittedRef.current === align.plan) return;
    fittedRef.current = align.plan;
    layerRef.current?.raise();
    const b = new maplibregl.LngLatBounds();
    for (const s of overlayData(align).shapes) for (const p of s.ring) b.extend(p);
    // 回転のハンドルは、どの向きに回しても見えるようにする
    const c = alignCenter(align.transform);
    const r = handleRadius(baseRings(align).flat(), align.transform.pivot);
    for (const [dx, dy] of [
      [r, 0],
      [-r, 0],
      [0, r],
      [0, -r],
    ] as const)
      b.extend(toLngLat({ x: c.x + dx, y: c.y + dy }, align.plan.targetZone));
    const site = useProjectStore.getState().project.site;
    if (site) for (const p of site.boundary.outer) b.extend(toLngLat(p, site.epsgZone));
    if (b.isEmpty()) return;
    const pad = UI.fitPaddingPx;
    map.fitBounds(b, {
      padding: { top: pad, left: pad, right: pad, bottom: pad + barOverlapPx(map) },
      maxZoom: 19,
      animate: false,
    });
  }, [map, ready, align]);

  // ドラッグで移動、2 点合わせの点を押す
  useEffect(() => {
    if (!map || !ready || !active) return;
    const begin = (at: maplibregl.LngLat): ((ll: maplibregl.LngLat) => void) | null => {
      const al = getAlign();
      if (!al || al.pick.step !== 'idle') return null;
      const t0 = al.transform;
      const p0 = planeAt(al, at);
      return (ll) => setAlignTransform(moveAlign(t0, sub(planeAt(al, ll), p0)));
    };
    const onDown = (e: maplibregl.MapLayerMouseEvent) => {
      if (onMarker(e.originalEvent)) return;
      const moveTo = begin(e.lngLat);
      if (!moveTo) return;
      e.preventDefault(); // 地図を動かさない
      const onMove = (ev: maplibregl.MapMouseEvent) => moveTo(ev.lngLat);
      map.on('mousemove', onMove);
      map.once('mouseup', () => map.off('mousemove', onMove));
    };
    // タッチ：1 本の指で図形をつかんだときだけ動かす（2 本の指の拡大・縮小は地図に任せる）
    const onTouch = (e: maplibregl.MapLayerTouchEvent) => {
      if (e.points.length !== 1 || onMarker(e.originalEvent)) return;
      const moveTo = begin(e.lngLat);
      if (!moveTo) return;
      e.preventDefault();
      const onMove = (ev: maplibregl.MapTouchEvent) => {
        if (ev.points.length !== 1) {
          end();
          return;
        }
        ev.preventDefault();
        moveTo(ev.lngLat);
      };
      const end = () => {
        map.off('touchmove', onMove);
        map.off('touchend', end);
        map.off('touchcancel', end);
      };
      map.on('touchmove', onMove);
      map.on('touchend', end);
      map.on('touchcancel', end);
    };
    const onClick = (e: maplibregl.MapMouseEvent) => {
      const al = getAlign();
      if (!al || al.pick.step === 'idle') return;
      const mPerPx = metersPerPixel(e.lngLat.lat, map.getZoom());
      pickAlignPoint(planeAt(al, e.lngLat), snapDistanceM(mPerPx));
    };
    const onEnter = () => {
      if (getAlign()?.pick.step === 'idle') map.getCanvas().style.cursor = 'move';
    };
    const onLeave = () => {
      if (getAlign()?.pick.step === 'idle') map.getCanvas().style.cursor = '';
    };
    map.on('mousedown', ALIGN_FILL_LAYER, onDown);
    map.on('touchstart', ALIGN_FILL_LAYER, onTouch);
    map.on('mouseenter', ALIGN_FILL_LAYER, onEnter);
    map.on('mouseleave', ALIGN_FILL_LAYER, onLeave);
    map.on('click', onClick);
    return () => {
      map.off('mousedown', ALIGN_FILL_LAYER, onDown);
      map.off('touchstart', ALIGN_FILL_LAYER, onTouch);
      map.off('mouseenter', ALIGN_FILL_LAYER, onEnter);
      map.off('mouseleave', ALIGN_FILL_LAYER, onLeave);
      map.off('click', onClick);
      map.getCanvas().style.cursor = '';
    };
  }, [map, ready, active]);

  // 2 点合わせのあいだは十字のカーソル
  const picking = align !== null && align.pick.step !== 'idle';
  useEffect(() => {
    if (!map || !ready || !active) return;
    map.getCanvas().style.cursor = picking ? 'crosshair' : '';
  }, [map, ready, active, picking]);

  // 回転のハンドル
  const plan = align?.plan ?? null;
  const pivot = align?.transform.pivot ?? null;
  const radius = useMemo(
    () => (plan && pivot ? handleRadius(baseRings({ plan }).flat(), pivot) : 0),
    [plan, pivot],
  );
  useEffect(() => {
    if (!map || !ready) return;
    if (!align) {
      rotateRef.current?.remove();
      rotateRef.current = null;
      rotatingRef.current = false;
      return;
    }
    let mk = rotateRef.current;
    if (!mk) {
      const el = makeMarkerEl('rotate-handle align-rotate', '⟳', '図面を回転（ドラッグ）');
      el.dataset['testid'] = 'align-rotate-handle';
      const created = new maplibregl.Marker({ element: el, draggable: true, anchor: 'center' })
        .setLngLat([0, 0])
        .addTo(map);
      created.on('dragstart', () => {
        rotatingRef.current = true;
      });
      created.on('drag', () => {
        const al = getAlign();
        if (!al) return;
        const p = planeAt(al, created.getLngLat());
        setAlignTransform(withRotation(al.transform, rotationTowards(al.transform, p)));
      });
      created.on('dragend', () => {
        rotatingRef.current = false;
        const al = getAlign();
        if (al)
          created.setLngLat(
            toLngLat(
              handlePosition(al.transform, handleRadius(baseRings(al).flat(), al.transform.pivot)),
              al.plan.targetZone,
            ),
          );
      });
      rotateRef.current = created;
      mk = created;
    }
    if (!rotatingRef.current)
      mk.setLngLat(toLngLat(handlePosition(align.transform, radius), align.plan.targetZone));
  }, [map, ready, align, radius]);

  // 2 点合わせで押した点の印（図面の点は図形といっしょに動く）
  useEffect(() => {
    const markers = picksRef.current;
    const want = new Map<string, { at: LngLat; cls: string; text: string }>();
    if (map && ready && align) {
      const { pick, transform } = align;
      const z = align.plan.targetZone;
      if (pick.step === 'm1' && pick.d1)
        want.set('d1', {
          at: toLngLat(alignPoint(pick.d1, transform), z),
          cls: 'align-pick draw',
          text: '1',
        });
      if ((pick.step === 'd2' || pick.step === 'm2') && pick.m1)
        want.set('m1', { at: toLngLat(pick.m1, z), cls: 'align-pick map', text: '1' });
      if (pick.step === 'm2' && pick.d2)
        want.set('d2', {
          at: toLngLat(alignPoint(pick.d2, transform), z),
          cls: 'align-pick draw',
          text: '2',
        });
    }
    for (const [key, w] of want) {
      let mk = markers.get(key);
      if (!mk && map) {
        const el = makeMarkerEl(w.cls, w.text, key.startsWith('d') ? '図面の点' : '地図の点');
        el.dataset['testid'] = `align-pick-${key}`;
        mk = new maplibregl.Marker({ element: el, anchor: 'center' }).setLngLat(w.at).addTo(map);
        markers.set(key, mk);
      }
      mk?.setLngLat(w.at);
    }
    for (const [key, mk] of markers) {
      if (!want.has(key)) {
        mk.remove();
        markers.delete(key);
      }
    }
  }, [map, ready, align]);

  return null;
}

const STEP_TEXT: Readonly<Record<AlignSession['pick']['step'], string>> = {
  idle: '図形をドラッグして動かし、⟳ をドラッグして回します。「2 点で合わせる」では、図面の 2 点を地図（空中写真）の 2 点に合わせます。',
  d1: '1/4：図面の点 1 を押してください（図形の頂点に吸い付きます）。',
  m1: '2/4：地図（空中写真）で、点 1 の場所を押してください。',
  d2: '3/4：図面の点 2 を押してください（点 1 から離れた頂点のほうが、向きを正しく合わせられます）。',
  m2: '4/4：地図で、点 2 の場所を押してください。',
};

/** 2 点合わせの距離の比の説明 */
export function ratioText(ratio: number): string {
  const pct = (ratio - 1) * 100;
  if (Math.abs(pct) < 0.05) return '2 点の距離は、地図と図面でほぼ同じです。';
  return `2 点の距離は、地図上のほうが図面より ${Math.abs(pct).toFixed(1)}% ${pct > 0 ? '長い' : '短い'}です（図面の寸法のまま置きました）。`;
}

export function AlignmentBar() {
  const align = useAlign();
  const std = useStandards();
  const [error, setError] = useState<string | null>(null);
  const picking = align !== null && align.pick.step !== 'idle';

  // Esc で 2 点合わせをやめる
  useEffect(() => {
    if (!picking) return;
    const onKey = (e: KeyboardEvent): void => {
      if (e.key === 'Escape') cancelTwoPoint();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [picking]);

  if (!align) return null;
  const mismatch = align.ratio !== null && scaleMismatch(align.ratio);
  return (
    <div className="align-bar" role="region" aria-label="図面の位置合わせ" data-testid="align-bar">
      <div className="align-title">図面の位置合わせ</div>
      <p className="small align-hint" data-testid="align-hint">
        {STEP_TEXT[align.pick.step]}
      </p>
      {align.pickNote && (
        <p className="warn small" role="alert">
          {align.pickNote}
        </p>
      )}
      {align.ratio !== null && (
        <p className={mismatch ? 'warn small' : 'muted small'} data-testid="align-ratio">
          {ratioText(align.ratio)}
          {mismatch && ' 単位か縮尺が違う可能性があります（「設定に戻る」で確かめてください）。'}
        </p>
      )}
      {error && (
        <p className="warn small" role="alert">
          {error}
        </p>
      )}
      <div className="row gap align-controls">
        <label className="row gap-small small">
          回転角 [°]
          <NumberField
            value={align.transform.rotationDeg}
            digits={1}
            ariaLabel="図面の回転角"
            onCommit={(v) => {
              setAlignRotation(v);
              return true;
            }}
          />
        </label>
        {picking ? (
          <button type="button" onClick={cancelTwoPoint}>
            2 点合わせをやめる
          </button>
        ) : (
          <button type="button" onClick={startTwoPoint}>
            2 点で合わせる
          </button>
        )}
        <button type="button" onClick={resetAlignment}>
          初めの位置に戻す
        </button>
        <button type="button" onClick={backToImportDialog}>
          設定に戻る
        </button>
        <span className="align-spacer" />
        <button
          type="button"
          className="primary"
          onClick={() => setError(commitAlignment(std))}
          disabled={picking}
        >
          確定
        </button>
        <button type="button" onClick={cancelAlignment}>
          やめる
        </button>
      </div>
    </div>
  );
}
