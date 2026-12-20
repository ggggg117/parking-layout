/**
 * 右側のパネル「3. 配置と集計」（M3）：1 つの候補（軸の角度・開始位置・駐車角度・横断車路）を
 * 指定して配置し、集計と警告を表示する。自動の探索と上位 3 案の比較は M4 で加える。
 */

import type { CrossAisleMode, StallAngle, Warning } from '../domain/types';
import { longestEdgeAxisDeg, normalizeAxisDeg } from '../layout/axis';
import { effectiveCrossMode } from '../layout/packer';
import { mainAisleSpec, stallDims } from '../layout/stallGeometry';
import { useProjectStore } from '../store/projectStore';
import { useUiStore } from '../store/uiStore';
import { NumberField } from './NumberField';
import { useLayout, useStandards } from './derived';
import { formatArea, formatLength } from './format';

const SEVERITY_LABEL: Record<Warning['severity'], string> = {
  info: '情報',
  warn: '注意',
  error: 'エラー',
};

const CROSS_LABEL: Record<CrossAisleMode, string> = {
  none: 'なし',
  oneEnd: '片側の端',
  both: '両端',
};

const ANGLES: readonly StallAngle[] = [90, 60, 45];

const pct = new Intl.NumberFormat('ja-JP', { style: 'percent', maximumFractionDigits: 1 });
const int = new Intl.NumberFormat('ja-JP');

export function LayoutPanel() {
  const std = useStandards();
  const site = useProjectStore((s) => s.project.site);
  const candidate = useUiStore((s) => s.candidate);
  const setCandidate = useUiStore((s) => s.setCandidate);
  const showLayout = useUiStore((s) => s.showLayout);
  const setShowLayout = useUiStore((s) => s.setShowLayout);
  const setNotice = useUiStore((s) => s.setNotice);
  const layout = useLayout();

  if (!site) {
    return (
      <section className="panel-section" aria-labelledby="layout-heading">
        <h2 id="layout-heading">3. 配置と集計</h2>
        <p className="muted small">先に敷地を描いてください。</p>
      </section>
    );
  }

  const ring = site.boundary.outer;
  const angled = candidate.stallAngleDeg !== 90;
  const dims = stallDims('standard', candidate.stallAngleDeg, std);
  const aisle = mainAisleSpec(candidate.stallAngleDeg, std);
  const moduleWidth = 2 * dims.D + aisle.widthM;

  const alignTo = (edges: readonly number[] | undefined, missing: string) => {
    const deg = longestEdgeAxisDeg(ring, edges);
    if (deg === null) {
      setNotice(missing);
      return;
    }
    setCandidate({ axisDeg: Math.round(deg * 10) / 10 });
  };

  const result = layout?.result ?? null;
  const m = result?.metrics ?? null;
  const mains = result?.aisles.filter((a) => a.kind === 'main').length ?? 0;
  const crosses = result?.aisles.filter((a) => a.kind === 'cross').length ?? 0;

  return (
    <section className="panel-section" aria-labelledby="layout-heading">
      <h2 id="layout-heading">3. 配置と集計</h2>
      <p className="muted small">
        M3：角度などを指定して 1 案を配置します。自動の探索と上位 3 案の比較は M4 で加えます。
      </p>

      <div className="block" data-testid="candidate-panel">
        <h3>候補</h3>
        <table className="grid form">
          <tbody>
            <tr>
              <th className="wrap">軸の角度 [°]（主車路の向き。東から反時計回り）</th>
              <td>
                <NumberField
                  value={candidate.axisDeg}
                  digits={1}
                  ariaLabel="軸の角度"
                  onCommit={(v) => {
                    setCandidate({ axisDeg: normalizeAxisDeg(v) });
                    return true;
                  }}
                />
              </td>
            </tr>
            <tr>
              <td colSpan={2}>
                <div className="row gap-small">
                  <button
                    type="button"
                    className="small-btn"
                    onClick={() =>
                      alignTo(
                        site.roadEdges,
                        '道路の辺がありません。敷地の辺の表で「道路」に印を付けてください。',
                      )
                    }
                  >
                    道路の辺に平行
                  </button>
                  <button
                    type="button"
                    className="small-btn"
                    onClick={() => alignTo(undefined, '敷地の辺がありません。')}
                  >
                    いちばん長い辺に平行
                  </button>
                </div>
              </td>
            </tr>
            <tr>
              <th>開始位置 [m]</th>
              <td>
                <NumberField
                  value={candidate.offsetM}
                  digits={2}
                  min={0}
                  ariaLabel="開始位置"
                  onCommit={(v) => {
                    setCandidate({ offsetM: v });
                    return true;
                  }}
                />
              </td>
            </tr>
            <tr>
              <th>駐車角度</th>
              <td>
                <select
                  aria-label="駐車角度"
                  value={candidate.stallAngleDeg}
                  onChange={(e) => {
                    const v = Number(e.target.value);
                    const a = ANGLES.find((x) => x === v);
                    if (a !== undefined) setCandidate({ stallAngleDeg: a });
                  }}
                >
                  {ANGLES.map((a) => (
                    <option key={a} value={a}>
                      {a}°
                    </option>
                  ))}
                </select>
              </td>
            </tr>
            <tr>
              <th>横断車路</th>
              <td>
                <select
                  aria-label="横断車路"
                  value={effectiveCrossMode(candidate)}
                  disabled={angled}
                  onChange={(e) => {
                    const v = e.target.value;
                    if (v === 'none' || v === 'oneEnd' || v === 'both') {
                      setCandidate({ crossAisleMode: v });
                    }
                  }}
                >
                  {(Object.keys(CROSS_LABEL) as CrossAisleMode[]).map((k) => (
                    <option key={k} value={k}>
                      {CROSS_LABEL[k]}
                    </option>
                  ))}
                </select>
              </td>
            </tr>
          </tbody>
        </table>
        <p className="muted small">
          開始位置は、島のいちばん下（軸に直交する向き）から最初の帯までの距離です。 0〜
          {formatLength(moduleWidth)}（ダブルの幅）の範囲で一巡します。
          {angled
            ? ' 角度付きの区画は一方通行で、主車路の向きを交互にし、横断車路を両端に置いてループにします。'
            : ' 片側の端の横断車路は、出入口に近い側の端に置きます。'}
        </p>
        <label className="row gap-small small">
          <input
            type="checkbox"
            checked={showLayout}
            onChange={(e) => setShowLayout(e.target.checked)}
          />
          地図に表示する
        </label>
      </div>

      {m && result && (
        <div className="block" data-testid="metrics-panel">
          <h3>集計</h3>
          <table className="grid metrics" data-testid="metrics-table">
            <tbody>
              <tr>
                <th>総台数</th>
                <td>
                  <strong data-testid="layout-total">{int.format(m.total)}</strong> 台
                </td>
              </tr>
              <tr>
                <th>内訳</th>
                <td data-testid="layout-breakdown">
                  標準 {m.standard}・軽 {m.kei}・車いす使用者用 {m.accessible}
                </td>
              </tr>
              <tr>
                <th>敷地の面積</th>
                <td>{formatArea(m.siteAreaM2)}</td>
              </tr>
              <tr>
                <th>建物の面積</th>
                <td>{formatArea(m.buildingAreaM2)}</td>
              </tr>
              <tr>
                <th>駐車場の面積（区画＋車路）</th>
                <td data-testid="layout-parking-area">{formatArea(m.parkingAreaM2)}</td>
              </tr>
              <tr>
                <th>1 台あたりの面積</th>
                <td data-testid="layout-m2-per-stall">
                  {m.total > 0 ? formatArea(m.m2PerStall) : '—'}
                </td>
              </tr>
              <tr>
                <th>駐車場の占有率（駐車場 ÷ 敷地）</th>
                <td data-testid="layout-coverage">{pct.format(m.coverageRatio)}</td>
              </tr>
              <tr>
                <th>車路</th>
                <td data-testid="layout-aisles">
                  主車路 {mains} 本（幅 {formatLength(aisle.widthM)}・
                  {aisle.oneWay ? '一方通行' : '両面通行'}）・横断車路 {crosses} 本
                </td>
              </tr>
              <tr>
                <th>区画の寸法</th>
                <td className="small">
                  奥行き {formatLength(dims.D)}・ピッチ {formatLength(dims.P)}
                  {angled ? `・列の端の張り出し ${formatLength(dims.shear)}` : ''}
                </td>
              </tr>
              <tr>
                <th>行き止まり・建物の入口までの歩行距離</th>
                <td className="muted small">動線の検証（M4）で計算します</td>
              </tr>
            </tbody>
          </table>
          <p className="muted small">
            まだ出入口と車路をつなぐ通路（コネクタ）と、到達できない区画の削除はしていません（M4）。
          </p>
          {result.warnings.length > 0 && (
            <ul className="warnings" data-testid="layout-warnings">
              {result.warnings.map((w, i) => (
                <li key={`${w.code}-${i}`} className={`w-${w.severity}`} data-code={w.code}>
                  <span className="badge">{SEVERITY_LABEL[w.severity]}</span> {w.message}
                </li>
              ))}
            </ul>
          )}
        </div>
      )}
    </section>
  );
}
