/**
 * 右側のパネル：敷地。作図の開始・中止、系番号、辺（道路に接する辺の指定）と頂点の数値編集、
 * セットバック、有料／無料、数値での作図。
 */

import { useMemo, useRef, useState } from 'react';
import { ZONES, nearestZoneByOrigin, ringToPlane, zoneLabel } from '../geo/projection';
import { siteMetrics } from '../geo/siteMetrics';
import { isPlaneZone } from '../geo/projection';
import { useProjectStore } from '../store/projectStore';
import { useUiStore } from '../store/uiStore';
import { NumberField } from './NumberField';
import { formatArea, formatDeg, formatLength } from './format';
import {
  cancelDrawing,
  clearSite,
  createSiteFromLegs,
  removedEntrancesNotice,
  setZoneManually,
  startDrawing,
} from './siteActions';
import { toggleRoadEdge } from './inputActions';
import { useStandards } from './derived';
import { roadCornerVertices } from '../domain/entrance';
import { openDxfFile } from './importActions';

function ZoneBlock() {
  const site = useProjectStore((s) => s.project.site);
  const zoneSource = useProjectStore((s) => s.project.zoneSource);
  const detection = useUiStore((s) => s.zoneDetection);
  if (!site) return null;

  let status: string;
  if (detection.status === 'running') status = '国土地理院の逆ジオコーダで判定中…';
  else if (zoneSource === 'api')
    status = `自動判定（地方公共団体コード ${detection.result?.muniCd ?? '—'}）`;
  else if (zoneSource === 'manual') status = '手動で選択';
  else if (zoneSource === 'fallback') status = '仮の判定（原点が最も近い系）';
  else status = '仮の判定（判定前）';

  return (
    <div className="block">
      <label className="row">
        <span className="label">平面直角座標系</span>
        <select
          aria-label="平面直角座標系"
          value={site.epsgZone}
          onChange={(e) => {
            const z = Number(e.target.value);
            if (isPlaneZone(z)) setZoneManually(z);
          }}
        >
          {ZONES.map((z) => (
            <option key={z} value={z}>
              {zoneLabel(z)}
            </option>
          ))}
        </select>
      </label>
      <p className="muted small" data-testid="zone-status">
        {status}
      </p>
      {zoneSource === 'fallback' && detection.result?.reason && (
        <p className="warn small" role="alert">
          系番号を自動で判定できませんでした（{detection.result.reason}）。
          原点が最も近い系を仮に選んでいます。正しい系を選んでください。
        </p>
      )}
    </div>
  );
}

function DraftSummary() {
  const draft = useUiStore((s) => s.draft);
  const m = useMemo(() => {
    const first = draft[0];
    if (!first) return null;
    const zone = nearestZoneByOrigin(first[0], first[1]);
    return siteMetrics(ringToPlane(draft, zone), false);
  }, [draft]);
  return (
    <div className="block" data-testid="draft-summary">
      <p className="small">
        作図中：頂点 {m?.vertices.length ?? 0} 個／面積（閉じた場合） {formatArea(m?.areaM2 ?? 0)}
      </p>
      {m && m.edges.length > 0 && (
        <ol className="small draft-edges">
          {m.edges.map((e) => (
            <li key={e.index}>
              {formatLength(e.lengthM)}（方位 {formatDeg(e.bearingDeg)}）
            </li>
          ))}
        </ol>
      )}
    </div>
  );
}

function SiteTables() {
  const site = useProjectStore((s) => s.project.site);
  const setEdgeLength = useProjectStore((s) => s.setEdgeLength);
  const moveVertex = useProjectStore((s) => s.moveVertex);
  const insertVertexOnEdge = useProjectStore((s) => s.insertVertexOnEdge);
  const deleteVertex = useProjectStore((s) => s.deleteVertex);
  const setSetback = useProjectStore((s) => s.setSetback);
  const feeCharged = useProjectStore((s) => s.project.feeCharged);
  const setFeeCharged = useProjectStore((s) => s.setFeeCharged);
  const setIntersectionVertex = useProjectStore((s) => s.setIntersectionVertex);
  const setNotice = useUiStore((s) => s.setNotice);
  const std = useStandards();
  const m = useMemo(() => (site ? siteMetrics(site.boundary.outer, true) : null), [site]);
  const { corners, autoCorners } = useMemo(() => {
    if (!site) return { corners: new Set<number>(), autoCorners: new Set<number>() };
    const ring = site.boundary.outer;
    const min = std.roadCornerMinTurnDeg;
    return {
      corners: roadCornerVertices(ring, site.roadEdges, site.intersectionVertices, min),
      autoCorners: roadCornerVertices(ring, site.roadEdges, [], min),
    };
  }, [site, std]);
  if (!site || !m) return null;

  const rejectCrossing = (ok: boolean): boolean => {
    setNotice(ok ? null : '辺が交差するため、その値にはできません。');
    return ok;
  };

  return (
    <>
      <div className="block summary" data-testid="site-summary">
        <div>
          面積 <strong data-testid="site-area">{formatArea(m.areaM2)}</strong>
        </div>
        <div>
          周長 {formatLength(m.perimeterM)}／頂点 {m.vertices.length} 個
        </div>
      </div>

      <div className="block form-grid">
        <span className="label">セットバック [m]</span>
        <span>
          <NumberField
            value={site.setbackM}
            digits={2}
            min={0}
            ariaLabel="セットバック"
            onCommit={(v) => {
              setSetback(v);
              return true;
            }}
          />
        </span>
        <span className="label">料金</span>
        <label className="row gap-small">
          <input
            type="checkbox"
            checked={feeCharged}
            onChange={(e) => setFeeCharged(e.target.checked)}
          />
          料金を徴収する（駐車場法の届出の判定に使う）
        </label>
      </div>

      <h3>辺</h3>
      <table className="grid" data-testid="edge-table">
        <thead>
          <tr>
            <th>辺</th>
            <th>道路</th>
            <th>長さ [m]</th>
            <th>方位角</th>
            <th />
          </tr>
        </thead>
        <tbody>
          {m.edges.map((e) => (
            <tr key={e.index} className={site.roadEdges.includes(e.index) ? 'road' : ''}>
              <td>
                {e.index + 1}（{e.index + 1}→{((e.index + 1) % m.vertices.length) + 1}）
              </td>
              <td className="center">
                <input
                  type="checkbox"
                  aria-label={`辺 ${e.index + 1} は道路に接する`}
                  checked={site.roadEdges.includes(e.index)}
                  onChange={(ev) => toggleRoadEdge(e.index, ev.target.checked)}
                />
              </td>
              <td>
                <NumberField
                  value={e.lengthM}
                  digits={3}
                  min={0.001}
                  ariaLabel={`辺 ${e.index + 1} の長さ`}
                  onCommit={(v) => rejectCrossing(setEdgeLength(e.index, v))}
                />
              </td>
              <td>{formatDeg(e.bearingDeg)}</td>
              <td>
                <button
                  type="button"
                  className="small-btn"
                  title="この辺の中点に頂点を追加"
                  onClick={() => insertVertexOnEdge(e.index)}
                >
                  ＋頂点
                </button>
              </td>
            </tr>
          ))}
        </tbody>
      </table>
      <p className="muted small">
        「道路」は道路に接する辺です（出入口はこの辺にだけ置けます）。
        辺の長さを変えると、終点の頂点が辺の向きに沿って動きます。方位角は北から時計回り。
      </p>

      <h3>頂点（平面直角座標 [m]。x＝東、y＝北）</h3>
      <p className="muted small">
        「交差点」は出入口の角の判定に使います（交差点の側端・道路の曲がり角から 5m
        以内に出入口を設けない）。道路の辺どうしが接する角（角地）は自動で印が付きます。
        隣地との境界で終わる頂点は、印を付けなければ角としません。
      </p>
      <table className="grid" data-testid="vertex-table">
        <thead>
          <tr>
            <th>#</th>
            <th>x（東）</th>
            <th>y（北）</th>
            <th>内角</th>
            <th title="出入口の「角」の判定に使う（駐車場法施行令 第7条）">交差点</th>
            <th />
          </tr>
        </thead>
        <tbody>
          {m.vertices.map((v, i) => (
            <tr key={i} className={corners.has(i) ? 'corner' : ''}>
              <td>{i + 1}</td>
              <td>
                <NumberField
                  value={v.x}
                  digits={3}
                  ariaLabel={`頂点 ${i + 1} の x`}
                  onCommit={(x) => rejectCrossing(moveVertex(i, { x, y: v.y }))}
                />
              </td>
              <td>
                <NumberField
                  value={v.y}
                  digits={3}
                  ariaLabel={`頂点 ${i + 1} の y`}
                  onCommit={(y) => rejectCrossing(moveVertex(i, { x: v.x, y }))}
                />
              </td>
              <td>{formatDeg(m.interiorAnglesDeg[i] ?? Number.NaN)}</td>
              <td className="center">
                <input
                  type="checkbox"
                  aria-label={`頂点 ${i + 1} は交差点・道路の曲がり角`}
                  title={
                    autoCorners.has(i)
                      ? '道路の辺どうしが接する角（角地）なので、自動で角とします'
                      : '交差点・道路の曲がり角なら印を付けます'
                  }
                  checked={corners.has(i)}
                  disabled={autoCorners.has(i)}
                  onChange={(ev) => setIntersectionVertex(i, ev.target.checked)}
                />
              </td>
              <td>
                <button
                  type="button"
                  className="small-btn"
                  disabled={m.vertices.length <= 3}
                  onClick={() => {
                    const r = deleteVertex(i);
                    setNotice(
                      r.ok
                        ? removedEntrancesNotice(r.removedEntrances)
                        : 'この頂点を削除すると辺が交差します。',
                    );
                  }}
                >
                  削除
                </button>
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </>
  );
}

interface Leg {
  lengthM: number;
  bearingDeg: number;
}

function NumericDraw() {
  const mapCenter = useUiStore((s) => s.mapCenter);
  const [legs, setLegs] = useState<Leg[]>([
    { lengthM: 30, bearingDeg: 90 },
    { lengthM: 50, bearingDeg: 0 },
    { lengthM: 30, bearingDeg: 270 },
  ]);
  const update = (i: number, patch: Partial<Leg>): boolean => {
    setLegs((ls) => ls.map((l, j) => (j === i ? { ...l, ...patch } : l)));
    return true;
  };

  return (
    <details className="block" data-testid="numeric-draw">
      <summary>数値で作図する</summary>
      <p className="muted small">
        地図の中心を最初の頂点にして、辺の長さと方位角（北から時計回り）を順に入力します。
        最後の頂点から最初の頂点への辺は自動で閉じます。
      </p>
      <table className="grid">
        <thead>
          <tr>
            <th>辺</th>
            <th>長さ [m]</th>
            <th>方位角 [°]</th>
            <th />
          </tr>
        </thead>
        <tbody>
          {legs.map((l, i) => (
            <tr key={i}>
              <td>{i + 1}</td>
              <td>
                <NumberField
                  value={l.lengthM}
                  digits={3}
                  min={0.001}
                  ariaLabel={`数値作図 辺 ${i + 1} の長さ`}
                  onCommit={(v) => update(i, { lengthM: v })}
                />
              </td>
              <td>
                <NumberField
                  value={l.bearingDeg}
                  digits={2}
                  ariaLabel={`数値作図 辺 ${i + 1} の方位角`}
                  onCommit={(v) => update(i, { bearingDeg: v })}
                />
              </td>
              <td>
                <button
                  type="button"
                  className="small-btn"
                  disabled={legs.length <= 2}
                  onClick={() => setLegs((ls) => ls.filter((_, j) => j !== i))}
                >
                  削除
                </button>
              </td>
            </tr>
          ))}
        </tbody>
      </table>
      <div className="row gap">
        <button
          type="button"
          onClick={() => setLegs((ls) => [...ls, { lengthM: 10, bearingDeg: 0 }])}
        >
          辺を追加
        </button>
        <button
          type="button"
          className="primary"
          onClick={() => createSiteFromLegs(mapCenter, legs)}
        >
          閉じて敷地にする
        </button>
      </div>
    </details>
  );
}

/** 図面（DXF）を読み込むボタン（ファイルを選ぶと取り込みのダイアログを開く） */
function DxfImportButton({ disabled }: { disabled: boolean }) {
  const input = useRef<HTMLInputElement>(null);
  return (
    <>
      <button type="button" disabled={disabled} onClick={() => input.current?.click()}>
        図面（DXF）を読み込む
      </button>
      <input
        ref={input}
        type="file"
        accept=".dxf,.DXF"
        hidden
        data-testid="dxf-file-input"
        onChange={(e) => {
          const f = e.target.files?.[0];
          e.target.value = '';
          if (f) void openDxfFile(f);
        }}
      />
    </>
  );
}

export function SitePanel() {
  const site = useProjectStore((s) => s.project.site);
  const drawMode = useUiStore((s) => s.drawMode);
  const drawTarget = useUiStore((s) => s.drawTarget);
  const notice = useUiStore((s) => s.notice);
  const drawingSite = drawMode === 'drawing' && drawTarget === 'site';

  return (
    <section className="panel-section" aria-labelledby="site-heading">
      <h2 id="site-heading">1. 敷地</h2>
      <div className="row gap">
        {drawingSite ? (
          <button type="button" onClick={cancelDrawing}>
            作図をやめる
          </button>
        ) : (
          <button
            type="button"
            className="primary"
            disabled={drawMode === 'drawing'}
            onClick={() => startDrawing('site')}
          >
            {site ? '敷地を描き直す' : '地図上で敷地を描く'}
          </button>
        )}
        {site && drawMode !== 'drawing' && (
          <button type="button" onClick={clearSite}>
            敷地を消す
          </button>
        )}
        <DxfImportButton disabled={drawMode === 'drawing'} />
      </div>
      {notice && (
        <p className="warn small" role="alert">
          {notice}
        </p>
      )}
      {drawingSite && <DraftSummary />}
      <ZoneBlock />
      <SiteTables />
      {drawMode !== 'drawing' && <NumericDraw />}
      {site && drawMode !== 'drawing' && (
        <p className="muted small">
          地図上の頂点をドラッグして動かせます。辺の中点の印をドラッグすると頂点を追加できます。
          敷地を描き直すと、道路の辺と出入口は消えます（建物と除外エリアは残ります）。
        </p>
      )}
    </section>
  );
}
