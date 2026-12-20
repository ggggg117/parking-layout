/**
 * コネクタ（出入口と車路、島と島をつなぐ通路。仕様 7.5 の 1、設計書 §5.7）。純粋関数。
 *
 * - 経路の中心線は「通れる空間 F を幅の半分だけ縮めた領域」の中の最短経路（可視グラフ）。
 *   中心線がこの領域にあれば、通路の帯（中心線から幅の半分以内）は F に収まる。
 * - 出入口のコネクタは、開口の中点から敷地の内側へ幅の半分だけ進んだ点から始め、
 *   最も近い車路の中心線（主車路・横断車路）までを結ぶ。
 * - 幅は STANDARDS.connectorWidthM（と出入口の開口の幅）から始め、通れなければ刻みごとに狭める。
 *   下限は一方通行の法定最小値（DECISIONS Q7）。
 * - 出入口の種類が「入口」「出口」のコネクタは一方通行、「入口・出口」は両面通行。
 */

import { CIRCULATION } from '../config/search';
import type { Standards } from '../config/standards';
import { entranceGeometry, type EntranceGeometry } from '../domain/entrance';
import type { Entrance, PolygonM, Ring } from '../domain/types';
import { LocalFrame, offset, splitIslands, union } from '../geo/polygon';
import { EPS_M, add, scale, type Vec2 } from '../geo/vec';
import {
  clipSegment,
  createDomain,
  insideOrOn,
  shortestPath,
  type Seg,
  type VisDomain,
} from './visibility';

export interface EntranceInfo {
  entrance: Entrance;
  geom: EntranceGeometry;
  /** 敷地の内側への単位法線 */
  inward: Vec2;
  /** 車が入れる・出られる */
  entry: boolean;
  exit: boolean;
}

export interface Connector {
  id: string;
  /** 中心線。出入口のコネクタは出入口の開口の中点から始まる */
  path: Vec2[];
  widthM: number;
  oneWay: boolean;
  /** 一方通行の向き（path の順方向が 1） */
  direction?: 1 | -1;
  /** 出入口のコネクタなら出入口の id */
  entranceId?: string;
  /** 設定の幅より狭めた */
  narrowed: boolean;
}

export interface ConnectorContext {
  std: Standards;
  entrances: EntranceInfo[];
  /** 幅 w の通路の中心線が通れる領域（memo） */
  domain(widthM: number): VisDomain;
}

/** 出入口の情報。辺がない出入口は除く。外周は反時計回り（内側は辺の左） */
export function entranceInfos(ring: Ring, entrances: readonly Entrance[]): EntranceInfo[] {
  const out: EntranceInfo[] = [];
  for (const e of entrances) {
    const geom = entranceGeometry(ring, e);
    if (!geom) continue;
    out.push({
      entrance: e,
      geom,
      inward: { x: -geom.dir.y, y: geom.dir.x },
      entry: e.kind !== 'out',
      exit: e.kind !== 'in',
    });
  }
  // 入口・出口の片方しかない場合は、すべての出入口を両方に使えるものとみなす（入力の不備で全滅しないように）
  if (out.length > 0 && !out.some((x) => x.entry)) out.forEach((x) => (x.entry = true));
  if (out.length > 0 && !out.some((x) => x.exit)) out.forEach((x) => (x.exit = true));
  return out;
}

export function createConnectorContext(
  free: readonly PolygonM[],
  ring: Ring,
  entrances: readonly Entrance[],
  std: Standards,
): ConnectorContext {
  const memo = new Map<number, VisDomain>();
  const frame = LocalFrame.fromRings(free.map((p) => p.outer));
  const paths = free.length > 0 ? union(frame.polygonsToPaths(free)) : [];
  return {
    std,
    entrances: entranceInfos(ring, entrances),
    domain(widthM: number): VisDomain {
      const k = Math.round(widthM * 1000);
      let d = memo.get(k);
      if (!d) {
        const delta = Math.max(0, widthM / 2 - CIRCULATION.connectorErodeTolM);
        const eroded = paths.length > 0 ? offset(paths, -delta) : [];
        const polys = splitIslands(eroded).map((is) => frame.islandToPolygon(is));
        d = createDomain(polys);
        memo.set(k, d);
      }
      return d;
    },
  };
}

/** 試す幅：最大の幅から刻みごとに狭め、一方通行の法定最小値まで（DECISIONS Q7） */
export function connectorWidths(maxWidthM: number, std: Standards): number[] {
  const min = std.legalMinAisle.oneWay;
  if (maxWidthM < min - EPS_M) return [maxWidthM];
  const step = CIRCULATION.connectorWidthStepM;
  const out: number[] = [];
  for (let w = maxWidthM; w > min + EPS_M; w -= step) out.push(Math.round(w * 1000) / 1000);
  out.push(min);
  return out;
}

/** 出入口から車路の中心線（network）までのコネクタ。通れなければ null */
export function routeEntrance(
  ctx: ConnectorContext,
  info: EntranceInfo,
  network: readonly Seg[],
): Connector | null {
  const { std } = ctx;
  const maxW = Math.min(std.connectorWidthM, info.geom.widthM);
  const p = info.geom.center;
  for (const w of connectorWidths(maxW, std)) {
    const dom = ctx.domain(w);
    if (dom.polys.length === 0) continue;
    const p1 = add(p, scale(info.inward, w / 2));
    if (!insideOrOn(dom, p1)) continue;
    const targets = network.flatMap((s) => clipSegment(dom, s));
    const res = shortestPath(dom, [{ a: p1, b: p1 }], targets);
    if (!res) continue;
    const e = info.entrance;
    // 向きは entranceInfos の entry / exit に従う（入口・出口の片方しかないときは両面通行）
    const oneWay = !(info.entry && info.exit);
    return {
      id: `cn-${e.id}`,
      path: [p, ...res.path],
      widthM: w,
      oneWay,
      ...(oneWay ? { direction: info.entry ? 1 : -1 } : {}),
      entranceId: e.id,
      narrowed: w < std.connectorWidthM - EPS_M,
    };
  }
  return null;
}

/** 到達済みの車路（sources）から、まだ到達できない島の車路（targets）へのコネクタ（両面通行） */
export function routeBetween(
  ctx: ConnectorContext,
  id: string,
  sources: readonly Seg[],
  targets: readonly Seg[],
): Connector | null {
  const { std } = ctx;
  for (const w of connectorWidths(std.connectorWidthM, std)) {
    const dom = ctx.domain(w);
    if (dom.polys.length === 0) continue;
    const src = sources.flatMap((s) => clipSegment(dom, s));
    const dst = targets.flatMap((s) => clipSegment(dom, s));
    const res = shortestPath(dom, src, dst);
    if (!res || res.path.length < 2) continue;
    return {
      id,
      path: res.path,
      widthM: w,
      oneWay: false,
      narrowed: w < std.connectorWidthM - EPS_M,
    };
  }
  return null;
}
