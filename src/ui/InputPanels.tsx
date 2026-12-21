/**
 * 右側のパネル：建物・出入口・除外エリアの入力と、配置可能領域（仕様 7.1）・入力の警告。
 */

import { useState } from 'react';
import { BUILDING_PRESETS } from '../config/buildingPresets';
import type { BuildingSide, Entrance, Warning } from '../domain/types';
import { BUILDING_GEOMETRY } from '../config/building';
import { buildingAreaM2, buildingRing } from '../domain/building';
import { entranceGeometry } from '../domain/entrance';
import { edgeLengths, polygonArea, ringCentroid } from '../geo/polygon';
import { EPS_M } from '../geo/vec';
import { useProjectStore } from '../store/projectStore';
import { useUiStore } from '../store/uiStore';
import { NumberField } from './NumberField';
import { formatArea, formatLength } from './format';
import { useBuildable, useInputWarnings, useStandards } from './derived';
import {
  addRectExclusion,
  faceBuildingToRoad,
  parsePolygonText,
  placeBuildingPreset,
  placePolygonBuilding,
  rectShapeWithFrontage,
  removeExclusion,
  roundRotation,
  setPlacingEntrance,
} from './inputActions';
import { cancelDrawing, selectExclusion, startDrawing } from './siteActions';

const SIDE_LABEL: Record<BuildingSide, string> = {
  front: '正面',
  back: '背面',
  left: '左',
  right: '右',
};

/** 歩行帯の入力欄の並び */
const WALKWAY_SIDES: readonly BuildingSide[] = ['front', 'right', 'back', 'left'];

const KIND_LABEL: Record<Entrance['kind'], string> = {
  both: '入出庫',
  in: '入庫のみ',
  out: '出庫のみ',
};

const accept =
  (fn: (v: number) => void) =>
  (v: number): boolean => {
    fn(v);
    return true;
  };

function BuildingPanel() {
  const std = useStandards();
  const site = useProjectStore((s) => s.project.site);
  const b = useProjectStore((s) => s.project.building);
  const update = useProjectStore((s) => s.updateBuilding);
  const setBuilding = useProjectStore((s) => s.setBuilding);
  const setEdgeFocus = useUiStore((s) => s.setEntranceEdgeFocus);
  if (!site) return null;

  const ring = b ? buildingRing(b) : [];
  const lengths = edgeLengths(ring);
  const entranceEdge = b ? Math.min(Math.max(0, b.entrance.edgeIndex), ring.length - 1) : 0;
  const entranceLen = lengths[entranceEdge] ?? 0;

  return (
    <div className="block" data-testid="building-panel">
      <h3>建物</h3>
      <div className="row gap">
        {BUILDING_PRESETS.map((p) => (
          <button
            key={p.id}
            type="button"
            className="small-btn"
            onClick={() => placeBuildingPreset(p, std)}
            title={`間口 ${p.widthM} m × 奥行き ${p.depthM} m`}
          >
            {p.label} {p.widthM}×{p.depthM}
          </button>
        ))}
      </div>
      {!b ? (
        <p className="muted small">
          プリセットを選ぶと、敷地の重心に建物を置きます（道路の辺があれば、いちばん長い道路の辺に正面を向けます）。
        </p>
      ) : (
        <>
          <table className="grid form" data-testid="building-table">
            <tbody>
              {b.shape.kind === 'rect' ? (
                <RectSizeRows
                  edgeIndex={b.entrance.edgeIndex}
                  widthM={b.shape.widthM}
                  depthM={b.shape.depthM}
                />
              ) : (
                <tr>
                  <th>形</th>
                  <td data-testid="building-shape">多角形（頂点 {ring.length}）</td>
                </tr>
              )}
              <tr>
                <th>中心 x（東）[m]</th>
                <td>
                  <NumberField
                    value={b.center.x}
                    digits={3}
                    ariaLabel="建物の中心 x"
                    onCommit={accept((x) => update({ center: { x, y: b.center.y } }))}
                  />
                </td>
              </tr>
              <tr>
                <th>中心 y（北）[m]</th>
                <td>
                  <NumberField
                    value={b.center.y}
                    digits={3}
                    ariaLabel="建物の中心 y"
                    onCommit={accept((y) => update({ center: { x: b.center.x, y } }))}
                  />
                </td>
              </tr>
              <tr>
                <th>回転角 [°]（東から反時計回り）</th>
                <td>
                  <NumberField
                    value={b.rotationDeg}
                    digits={1}
                    ariaLabel="建物の回転角"
                    onCommit={accept((v) => update({ rotationDeg: roundRotation(v) }))}
                  />
                </td>
              </tr>
              <tr>
                <th>入口の辺（正面）</th>
                <td>
                  <select
                    aria-label="建物の入口の辺"
                    value={entranceEdge}
                    onFocus={() => setEdgeFocus(true)}
                    onBlur={() => setEdgeFocus(false)}
                    onChange={(e) =>
                      // 外形はそのまま。入口の辺が替わると、間口（入口の辺の長さ）と歩行帯の面が替わる
                      update({ entrance: { edgeIndex: Number(e.target.value), t: 0.5 } })
                    }
                  >
                    {lengths.map((len, i) => (
                      <option key={i} value={i}>
                        {`辺 ${i + 1}（${formatLength(len)}）`}
                      </option>
                    ))}
                  </select>
                </td>
              </tr>
              <tr>
                <th>入口の位置（辺の始点から）[m]</th>
                <td onFocus={() => setEdgeFocus(true)} onBlur={() => setEdgeFocus(false)}>
                  <NumberField
                    value={b.entrance.t * entranceLen}
                    digits={2}
                    min={0}
                    ariaLabel="建物の入口の位置"
                    onCommit={(v) => {
                      if (!(entranceLen > 0) || v > entranceLen + EPS_M) return false;
                      update({
                        entrance: { edgeIndex: entranceEdge, t: Math.min(1, v / entranceLen) },
                      });
                      return true;
                    }}
                  />
                </td>
              </tr>
              {WALKWAY_SIDES.map((side) => (
                <tr key={side}>
                  <th>歩行帯：{SIDE_LABEL[side]} [m]</th>
                  <td>
                    <NumberField
                      value={b.walkwayM[side]}
                      digits={2}
                      min={0}
                      ariaLabel={`建物の歩行帯（${SIDE_LABEL[side]}）`}
                      onCommit={accept((v) => update({ walkwayM: { ...b.walkwayM, [side]: v } }))}
                    />
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
          <p className="small">建物の面積 {formatArea(buildingAreaM2(b))}</p>
          <div className="row gap">
            {b.shape.kind === 'rect' && (
              <button
                type="button"
                className="small-btn"
                onClick={() => {
                  if (b.shape.kind !== 'rect') return;
                  update({
                    shape: { kind: 'rect', widthM: b.shape.depthM, depthM: b.shape.widthM },
                  });
                }}
              >
                間口と奥行きを入れ替える
              </button>
            )}
            <button
              type="button"
              className="small-btn"
              disabled={site.roadEdges.length === 0}
              onClick={faceBuildingToRoad}
            >
              正面を道路に向ける
            </button>
            <button type="button" className="small-btn" onClick={() => setBuilding(null)}>
              建物を削除
            </button>
          </div>
          <p className="muted small">
            地図上で建物をドラッグして動かし、⟳
            のハンドルをドラッグして回転できます。黄色の点が入口で、ドラッグして外形の辺に沿って動かせます。入口のある辺が正面で、外向きの向きが正面と
            {BUILDING_GEOMETRY.frontMaxDeg}° 以内の辺も正面、{BUILDING_GEOMETRY.backMinDeg}°
            以上の辺は背面、ほかは左右の歩行帯の幅になります。案を地図に表示しているあいだは、建物をクリック（タップ）して選んだときだけハンドルを出します（Esc
            キーか、ほかの場所のクリックで選択を外します）。建物を選んでいるときと、「入口の辺」「入口の位置」を入力しているときは、地図に建物の辺の番号（青緑）を出し、入力中は入口の辺を太く示します。
          </p>
        </>
      )}
      <PolygonBuildingInput />
    </div>
  );
}

/** 長方形の間口（入口のある辺の長さ）と奥行き */
function RectSizeRows({
  edgeIndex,
  widthM,
  depthM,
}: {
  edgeIndex: number;
  widthM: number;
  depthM: number;
}) {
  const update = useProjectStore((s) => s.updateBuilding);
  const even = edgeIndex % 2 === 0;
  const frontage = even ? widthM : depthM;
  const depth = even ? depthM : widthM;
  return (
    <>
      <tr>
        <th>間口（正面の辺）[m]</th>
        <td>
          <NumberField
            value={frontage}
            digits={2}
            min={0.1}
            ariaLabel="建物の間口"
            onCommit={accept((v) =>
              update({ shape: rectShapeWithFrontage(edgeIndex, { widthM: v, depthM: depth }) }),
            )}
          />
        </td>
      </tr>
      <tr>
        <th>奥行き [m]</th>
        <td>
          <NumberField
            value={depth}
            digits={2}
            min={0.1}
            ariaLabel="建物の奥行き"
            onCommit={accept((v) =>
              update({ shape: rectShapeWithFrontage(edgeIndex, { widthM: frontage, depthM: v }) }),
            )}
          />
        </td>
      </tr>
    </>
  );
}

/** 例：L 字（敷地の重心からの東・北の距離） */
const POLYGON_EXAMPLE = ['-15, -10', '15, -10', '15, 0', '0, 0', '0, 10', '-15, 10'].join('\n');

/** 多角形の建物を数値で入力する（L 字など。図面の読み込みは M7-2） */
function PolygonBuildingInput() {
  const std = useStandards();
  const [text, setText] = useState(POLYGON_EXAMPLE);
  const [error, setError] = useState<string | null>(null);
  return (
    <details className="small" data-testid="polygon-building-input">
      <summary>多角形の建物を数値で入力する</summary>
      <p className="muted small">
        1 行に 1 つの頂点を「x, y」で入力します（敷地の重心から東へ x m、北へ y
        m）。今の建物と置き換えます。
      </p>
      <textarea
        aria-label="多角形の建物の頂点"
        rows={6}
        value={text}
        onChange={(e) => setText(e.target.value)}
      />
      <div className="row gap">
        <button
          type="button"
          className="small-btn"
          onClick={() => {
            const pts = parsePolygonText(text);
            const err = pts ? placePolygonBuilding(pts, std) : '読めない行があります。';
            setError(err);
          }}
        >
          この形で置く
        </button>
      </div>
      {error && (
        <p className="warn small" role="alert">
          {error}
        </p>
      )}
    </details>
  );
}

function EntrancePanel() {
  const std = useStandards();
  const site = useProjectStore((s) => s.project.site);
  const entrances = useProjectStore((s) => s.project.entrances);
  const updateEntrance = useProjectStore((s) => s.updateEntrance);
  const removeEntrance = useProjectStore((s) => s.removeEntrance);
  const placing = useUiStore((s) => s.placing);
  const drawMode = useUiStore((s) => s.drawMode);
  if (!site) return null;
  const ring = site.boundary.outer;
  const noRoad = site.roadEdges.length === 0;

  return (
    <div className="block" data-testid="entrance-panel">
      <h3>出入口</h3>
      <div className="row gap">
        {placing === 'entrance' ? (
          <button type="button" onClick={() => setPlacingEntrance(false)}>
            置くのをやめる
          </button>
        ) : (
          <button
            type="button"
            disabled={noRoad || drawMode === 'drawing'}
            onClick={() => setPlacingEntrance(true)}
          >
            地図上で出入口を置く
          </button>
        )}
      </div>
      {noRoad && (
        <p className="muted small">先に、辺の表の「道路」で道路に接する辺を指定してください。</p>
      )}
      {entrances.length > 0 && (
        <table className="grid" data-testid="entrance-table">
          <thead>
            <tr>
              <th>#</th>
              <th>辺</th>
              <th>位置 [m]</th>
              <th>幅 [m]</th>
              <th>種類</th>
              <th />
            </tr>
          </thead>
          <tbody>
            {entrances.map((e, i) => {
              const g = entranceGeometry(ring, e);
              const posM = g ? g.t * g.edgeLengthM : 0;
              return (
                <tr key={e.id}>
                  <td>{i + 1}</td>
                  <td>
                    <select
                      aria-label={`出入口 ${i + 1} の辺`}
                      value={e.edgeIndex}
                      onChange={(ev) =>
                        updateEntrance(e.id, { edgeIndex: Number(ev.target.value) })
                      }
                    >
                      {site.roadEdges.map((k) => (
                        <option key={k} value={k}>
                          {k + 1}
                        </option>
                      ))}
                    </select>
                  </td>
                  <td>
                    <NumberField
                      value={posM}
                      digits={2}
                      min={0}
                      ariaLabel={`出入口 ${i + 1} の位置（辺の始点から中心まで）`}
                      onCommit={(v) => {
                        if (!g) return false;
                        updateEntrance(e.id, { t: v / g.edgeLengthM });
                        return true;
                      }}
                    />
                  </td>
                  <td>
                    <NumberField
                      value={e.widthM}
                      digits={2}
                      min={0.1}
                      ariaLabel={`出入口 ${i + 1} の幅`}
                      onCommit={accept((v) => updateEntrance(e.id, { widthM: v }))}
                    />
                  </td>
                  <td>
                    <select
                      aria-label={`出入口 ${i + 1} の種類`}
                      value={e.kind}
                      onChange={(ev) =>
                        updateEntrance(e.id, { kind: ev.target.value as Entrance['kind'] })
                      }
                    >
                      {(Object.keys(KIND_LABEL) as Array<Entrance['kind']>).map((k) => (
                        <option key={k} value={k}>
                          {KIND_LABEL[k]}
                        </option>
                      ))}
                    </select>
                  </td>
                  <td>
                    <button
                      type="button"
                      className="small-btn"
                      onClick={() => removeEntrance(e.id)}
                    >
                      削除
                    </button>
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      )}
      {entrances.length > 0 && (
        <p className="muted small">
          位置は辺の始点から開口の中心までの長さです。開口は辺からはみ出さないように収めます。
          既定の幅は {formatLength(std.entranceWidthM)}
          。地図上の番号の印をドラッグすると、道路の辺に沿って動きます。
        </p>
      )}
    </div>
  );
}

function ExclusionPanel() {
  const site = useProjectStore((s) => s.project.site);
  const exclusions = useProjectStore((s) => s.project.exclusions);
  const drawMode = useUiStore((s) => s.drawMode);
  const drawTarget = useUiStore((s) => s.drawTarget);
  const selected = useUiStore((s) => s.selectedExclusionId);
  const [rect, setRect] = useState({ w: 5, d: 5 });
  if (!site) return null;
  const drawingExclusion = drawMode === 'drawing' && drawTarget === 'exclusion';

  return (
    <div className="block" data-testid="exclusion-panel">
      <h3>除外エリア</h3>
      <div className="row gap">
        {drawingExclusion ? (
          <button type="button" onClick={cancelDrawing}>
            作図をやめる
          </button>
        ) : (
          <button
            type="button"
            disabled={drawMode === 'drawing'}
            onClick={() => startDrawing('exclusion')}
          >
            地図上で除外エリアを描く
          </button>
        )}
      </div>
      <div className="row gap small rect-form">
        <span>長方形を敷地の重心に追加：幅（東西）</span>
        <span className="num-inline">
          <NumberField
            value={rect.w}
            digits={2}
            min={0.1}
            ariaLabel="除外エリアの幅"
            onCommit={accept((w) => setRect((r) => ({ ...r, w })))}
          />
        </span>
        <span>× 奥行き（南北）</span>
        <span className="num-inline">
          <NumberField
            value={rect.d}
            digits={2}
            min={0.1}
            ariaLabel="除外エリアの奥行き"
            onCommit={accept((d) => setRect((r) => ({ ...r, d })))}
          />
        </span>
        <span>m</span>
        <button
          type="button"
          className="small-btn"
          disabled={drawMode === 'drawing'}
          onClick={() => {
            const id = addRectExclusion(ringCentroid(site.boundary.outer), rect.w, rect.d, 0);
            if (id) selectExclusion(id);
          }}
        >
          追加
        </button>
      </div>
      {exclusions.length > 0 && (
        <table className="grid" data-testid="exclusion-table">
          <thead>
            <tr>
              <th>#</th>
              <th>面積</th>
              <th>頂点</th>
              <th />
            </tr>
          </thead>
          <tbody>
            {exclusions.map((x, i) => (
              <tr key={x.id} className={selected === x.id ? 'selected' : ''}>
                <td>{i + 1}</td>
                <td>{formatArea(polygonArea({ outer: x.polygon, holes: [] }))}</td>
                <td>{x.polygon.length}</td>
                <td>
                  <button
                    type="button"
                    className="small-btn"
                    disabled={drawMode === 'drawing'}
                    onClick={() => selectExclusion(selected === x.id ? null : x.id)}
                  >
                    {selected === x.id ? '選択を外す' : '選択して編集'}
                  </button>{' '}
                  <button type="button" className="small-btn" onClick={() => removeExclusion(x.id)}>
                    削除
                  </button>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
      <p className="muted small">
        設備・植栽・既存の構造物など、区画や車路を置かない場所です。選択すると地図上で頂点を動かせます。
      </p>
    </div>
  );
}

const SEVERITY_LABEL: Record<Warning['severity'], string> = {
  error: 'エラー',
  warn: '注意',
  info: 'お知らせ',
};

function BuildablePanel() {
  const site = useProjectStore((s) => s.project.site);
  const buildable = useBuildable();
  const warnings = useInputWarnings(buildable);
  const showBuildable = useUiStore((s) => s.showBuildable);
  const setShowBuildable = useUiStore((s) => s.setShowBuildable);
  if (!site || !buildable) return null;

  return (
    <div className="block" data-testid="buildable-panel">
      <h3>配置可能領域</h3>
      <div className="summary">
        <div>
          面積 <strong data-testid="buildable-area">{formatArea(buildable.areaM2)}</strong>
          （島 <span data-testid="buildable-islands">{buildable.islands.length}</span> 個）
        </div>
        {buildable.fragments.length > 0 && (
          <div className="small muted">
            捨てた破片 {buildable.fragments.length} 個（{formatArea(buildable.fragmentsAreaM2)}）
          </div>
        )}
        <label className="row gap-small small">
          <input
            type="checkbox"
            checked={showBuildable}
            onChange={(e) => setShowBuildable(e.target.checked)}
          />
          地図に表示する
        </label>
      </div>
      <p className="muted small">
        敷地からセットバックを除き、建物＋歩行帯と除外エリアを除いた範囲です（仕様 7.1）。
      </p>
      {warnings.length > 0 && (
        <ul className="warnings" data-testid="input-warnings">
          {warnings.map((w, i) => (
            <li key={`${w.code}-${i}`} className={`w-${w.severity}`} data-code={w.code}>
              <span className="badge">{SEVERITY_LABEL[w.severity]}</span> {w.message}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

export function InputPanels() {
  const site = useProjectStore((s) => s.project.site);
  return (
    <section className="panel-section" aria-labelledby="inputs-heading">
      <h2 id="inputs-heading">2. 建物・出入口・除外エリア</h2>
      {!site ? (
        <p className="muted small">先に敷地を描いてください。</p>
      ) : (
        <>
          <BuildingPanel />
          <EntrancePanel />
          <ExclusionPanel />
          <BuildablePanel />
        </>
      )}
    </section>
  );
}
