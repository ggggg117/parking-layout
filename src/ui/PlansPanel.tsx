/**
 * 右側のパネル「3. 案の比較」と「4. 集計」（M4）。
 *
 * 入力が変わるたびに自動で探索し（useAutoSearch）、上位 3 案をカードで並べる。カードをクリックすると、
 * 地図の表示と集計がその案に切り替わる。計算中は前の案を薄く表示し続ける（仕様 8）。
 */

import type { CrossAisleMode, LayoutResult, StallAngle, Warning } from '../domain/types';
import { EXCLUSION_CAUSES, EXCLUSION_CAUSE_LABEL } from '../layout/exclusion';
import { mainAisleSpec, stallDims } from '../layout/stallGeometry';
import { useProjectStore } from '../store/projectStore';
import { useResultStore, type SearchStats } from '../store/resultStore';
import { useUiStore } from '../store/uiStore';
import { useStandards } from './derived';
import { useEffectivePlan, useEffectivePlans } from './effectivePlans';
import { formatArea, formatLength } from './format';
import { cancelSearch, runSearchNow } from './useAutoSearch';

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

const PHASE_LABEL = { coarse: '粗い探索', refine: '細かい探索', full: '動線の検証と評価' } as const;

const ANGLES: readonly StallAngle[] = [90, 60, 45];

const pct = new Intl.NumberFormat('ja-JP', { style: 'percent', maximumFractionDigits: 1 });
const int = new Intl.NumberFormat('ja-JP');
const sec = new Intl.NumberFormat('ja-JP', { minimumFractionDigits: 1, maximumFractionDigits: 1 });

function PlanCard({
  plan,
  rank,
  selected,
  faded,
  onSelect,
}: {
  plan: LayoutResult;
  rank: number;
  selected: boolean;
  faded: boolean;
  onSelect: () => void;
}) {
  const m = plan.metrics;
  return (
    <button
      type="button"
      className={`plan-card${selected ? ' selected' : ''}${faded ? ' faded' : ''}`}
      aria-pressed={selected}
      data-testid="plan-card"
      onClick={onSelect}
    >
      <span className="plan-rank">案 {rank}</span>
      <span className="plan-total">
        <strong data-testid="plan-total">{int.format(m.total)}</strong> 台
      </span>
      <span className="plan-line" data-testid="plan-m2">
        1 台あたり {m.total > 0 ? formatArea(m.m2PerStall) : '—'}
      </span>
      <span className="plan-line" data-testid="plan-dead-ends">
        行き止まり {m.deadEndCount} か所
      </span>
      <span className="plan-line muted">
        {plan.stallAngleDeg}°・軸 {plan.axisDeg.toFixed(1)}°・横断車路{' '}
        {CROSS_LABEL[plan.crossAisleMode]}
      </span>
      {plan.edited && (
        <span className="plan-line plan-edited" data-testid="plan-edited">
          手動編集あり
        </span>
      )}
    </button>
  );
}

/** 手動編集の状態と、再計算したときの扱い（DECISIONS Q2） */
function EditNotice({
  locked,
  deleted,
  basis,
  searchedLocked,
}: {
  locked: number;
  deleted: number;
  basis: { axisDeg: number; stallAngleDeg: StallAngle } | null;
  searchedLocked: boolean;
}) {
  if (locked === 0 && deleted === 0) return null;
  const parts = [
    ...(locked > 0 ? [`ロック ${locked} 台`] : []),
    ...(deleted > 0 ? [`削除 ${deleted} 台`] : []),
  ];
  return (
    <div className="small edit-notice" data-testid="edit-notice">
      <p>
        手動編集：{parts.join('・')}。手動編集では再計算しません。「再計算」を押すと、
        {deleted > 0 && '削除した区画の跡には区画を置かず、'}
        {locked > 0 && 'ロックした区画を残して'}探し直します。
      </p>
      {locked > 0 && basis && (
        <p className="muted">
          ロックした区画があるあいだは、軸 {basis.axisDeg.toFixed(1)}°・駐車角度{' '}
          {basis.stallAngleDeg}° に固定して探します（開始位置と横断車路を変えた案を並べます）。
          {searchedLocked ? '' : '表示中の案は、固定する前の探索の結果です。'}
        </p>
      )}
    </div>
  );
}

/** 案が 0 件のときの説明と、除外の原因の内訳（DECISIONS P6） */
function NoPlans({ stats }: { stats: SearchStats }) {
  const causes = EXCLUSION_CAUSES.filter((c) => stats.excludedBy[c] > 0);
  const oneWay = causes.some((c) => c !== 'accessible');
  const onlyAngled = stats.stallAngles.length > 0 && !stats.stallAngles.includes(90);
  return (
    <div className="warn small no-plans" data-testid="no-plans">
      <p>
        条件を満たす案が見つかりませんでした（{stats.stallAngles.join('°・')}°）。
        {stats.fullCount === 0
          ? '区画を置ける候補がありません。配置可能領域の広さを確認してください。'
          : stats.excludedCount > 0
            ? `動線を検証した候補 ${int.format(stats.fullCount)} 件のうち ${int.format(stats.excludedCount)} 件を除外しました。`
            : ''}
      </p>
      {causes.length > 0 && (
        <>
          <p className="no-plans-head">除外の原因の内訳</p>
          <ul className="no-plans-causes" data-testid="no-plans-causes">
            {causes.map((c) => (
              <li key={c} data-cause={c}>
                {EXCLUSION_CAUSE_LABEL[c]}：{int.format(stats.excludedBy[c])} 件
              </li>
            ))}
          </ul>
        </>
      )}
      <p>
        {oneWay && onlyAngled
          ? '角度付き（一方通行）の案は、すべての主車路を入口から出口へ回れる網にできないと除外します。90° も探索に含めるか、出入口の位置・種類（入口・出口）を見直してください。'
          : '出入口の位置・種類と、配置可能領域を確認してください。'}
      </p>
    </div>
  );
}

export function PlansPanel() {
  const site = useProjectStore((s) => s.project.site);
  const stallAngles = useProjectStore((s) => s.project.settings.stallAngles);
  const setStallAngles = useProjectStore((s) => s.setStallAngles);
  const status = useResultStore((s) => s.status);
  const progress = useResultStore((s) => s.progress);
  const plans = useEffectivePlans();
  const selectedId = useResultStore((s) => s.selectedId);
  const edits = useProjectStore((s) => s.project.edits);
  const stale = useResultStore((s) => s.stale);
  const stats = useResultStore((s) => s.stats);
  const error = useResultStore((s) => s.error);
  const select = useResultStore((s) => s.select);
  const showLayout = useUiStore((s) => s.showLayout);
  const setShowLayout = useUiStore((s) => s.setShowLayout);

  if (!site) {
    return (
      <section className="panel-section" aria-labelledby="plans-heading">
        <h2 id="plans-heading">3. 案の比較</h2>
        <p className="muted small">先に敷地を描いてください。</p>
      </section>
    );
  }

  const running = status === 'running';
  const faded = running || stale;
  const provisional = progress?.plans[0]?.metrics.total;

  return (
    <section className="panel-section" aria-labelledby="plans-heading">
      <h2 id="plans-heading">3. 案の比較</h2>
      <div className="block">
        <div className="row gap small" role="group" aria-label="探索する駐車角度">
          <span className="label">探索する駐車角度</span>
          {ANGLES.map((a) => (
            <label key={a} className="row gap-small">
              <input
                type="checkbox"
                checked={stallAngles.includes(a)}
                onChange={(e) =>
                  setStallAngles(
                    e.target.checked ? [...stallAngles, a] : stallAngles.filter((x) => x !== a),
                  )
                }
              />
              {a}°
            </label>
          ))}
        </div>
      </div>

      <div className="block search-status" data-testid="search-status" data-status={status}>
        {running ? (
          <>
            <div className="row gap small">
              <span>
                計算中（
                {progress ? `${progress.stallAngleDeg}°・${PHASE_LABEL[progress.phase]}` : '準備'}
                {provisional !== undefined ? `・暫定 1 位 ${provisional} 台` : ''}）
              </span>
              <button type="button" className="small-btn" onClick={cancelSearch}>
                中止
              </button>
            </div>
            <progress
              max={1}
              value={progress?.fraction ?? 0}
              aria-label="探索の進み具合"
              className="search-progress"
            />
          </>
        ) : (
          <div className="row gap small">
            <span className="muted" data-testid="search-summary">
              {status === 'done' && stats
                ? `${sec.format(stats.elapsedMs / 1000)} 秒・候補 ${int.format(stats.fastCount)} 件を数え、${int.format(stats.fullCount)} 件の動線を検証${stats.prunedAngles.length > 0 ? `（${stats.prunedAngles.join('°・')}° は上限が 3 位に届かないため省略）` : ''}`
                : status === 'cancelled'
                  ? '中止しました（表示は前の結果です）'
                  : status === 'error'
                    ? ''
                    : '入力を変えると自動で計算します'}
            </span>
            <button type="button" className="small-btn" onClick={runSearchNow}>
              再計算
            </button>
          </div>
        )}
        {error && <p className="warn small">{error}</p>}
      </div>

      {plans.length > 0 ? (
        <div className="plan-cards" data-testid="plan-cards">
          {plans.map((p, i) => (
            <PlanCard
              key={p.id}
              plan={p}
              rank={i + 1}
              selected={p.id === selectedId}
              faded={faded}
              onSelect={() => select(p.id)}
            />
          ))}
        </div>
      ) : (
        status === 'done' && stats && <NoPlans stats={stats} />
      )}
      {plans.length > 0 && plans.length < 3 && status === 'done' && !stats?.lockedAxis && (
        <p className="muted small">
          軸の角度が互いに 10° 以上違う案は {plans.length} 案だけでした。
        </p>
      )}
      <EditNotice
        locked={edits.lockedStalls.length}
        deleted={edits.deletedFootprints.length}
        basis={edits.lockBasis}
        searchedLocked={stats?.lockedAxis ?? false}
      />
      <label className="row gap-small small">
        <input
          type="checkbox"
          checked={showLayout}
          onChange={(e) => setShowLayout(e.target.checked)}
        />
        選んだ案を地図に表示する
      </label>
    </section>
  );
}

export function SummaryPanel() {
  const std = useStandards();
  const plan = useEffectivePlan();
  const site = useProjectStore((s) => s.project.site);
  const building = useProjectStore((s) => s.project.building);

  if (!site || !plan) {
    return (
      <section className="panel-section" aria-labelledby="summary-heading">
        <h2 id="summary-heading">4. 集計</h2>
        <p className="muted small">案を選ぶと、ここに集計と警告を表示します。</p>
      </section>
    );
  }

  const m = plan.metrics;
  const angled = plan.stallAngleDeg !== 90;
  const dims = stallDims('standard', plan.stallAngleDeg, std);
  const aisle = mainAisleSpec(plan.stallAngleDeg, std);
  const mains = plan.aisles.filter((a) => a.kind === 'main').length;
  const crosses = plan.aisles.filter((a) => a.kind === 'cross').length;

  return (
    <section className="panel-section" aria-labelledby="summary-heading">
      <h2 id="summary-heading">4. 集計</h2>
      <div className="block" data-testid="metrics-panel">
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
                {aisle.oneWay ? '一方通行' : '両面通行'}）・横断車路 {crosses} 本・出入口からの通路{' '}
                {plan.connectors.length} 本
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
              <th>行き止まり</th>
              <td data-testid="layout-dead-ends">
                {m.deadEndCount} か所
                {plan.turnarounds.length > 0
                  ? `（転回スペース ${plan.turnarounds.length} か所）`
                  : ''}
              </td>
            </tr>
            <tr>
              <th>建物の入口までの歩行距離（最大）</th>
              <td data-testid="layout-walk">
                {building && m.total > 0 ? formatLength(m.maxWalkToEntranceM) : '—'}
              </td>
            </tr>
          </tbody>
        </table>
        {plan.warnings.length > 0 && (
          <ul className="warnings" data-testid="layout-warnings">
            {plan.warnings.map((w, i) => (
              <li key={`${w.code}-${i}`} className={`w-${w.severity}`} data-code={w.code}>
                <span className="badge">{SEVERITY_LABEL[w.severity]}</span> {w.message}
              </li>
            ))}
          </ul>
        )}
      </div>
    </section>
  );
}
