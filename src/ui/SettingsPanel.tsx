/**
 * 右側のパネル「5. 設定」（M5）：評価の重み（DECISIONS P7）、軽自動車の区画の上限の割合（P8）、
 * 区画の寸法・車路の幅などの基準値、車いす使用者用区画の必要数のルール。
 *
 * 基準値は STANDARDS との差分（Settings.standards）に持つ。変えると自動で計算し直す。
 * 設定の変更は Undo できる。
 */

import { SCORING, type ScoringWeights } from '../config/scoring';
import {
  ACCESSIBLE_RULE_AT_LEAST_ONE,
  ACCESSIBLE_RULE_BARRIER_FREE_2024,
  STANDARDS,
  type AccessibleRule,
} from '../config/standards';
import { useProjectStore } from '../store/projectStore';
import { useStandards } from './derived';
import { NumberField } from './NumberField';

const WEIGHTS: Array<[keyof ScoringWeights, string, string]> = [
  ['walk', '平均歩行距離', '区画から建物の入口までの平均の歩行距離（敷地の面積の平方根で割る）'],
  ['front', '正面側の割合', '建物の正面側に面していない区画の割合'],
  ['rowCv', '列の長さのばらつき', '列ごとの台数の変動係数'],
  [
    'accessibleCrossings',
    '車いす区画の車路の横断',
    '車いす使用者用区画から入口までの経路が車路を横切る回数の平均',
  ],
];

/** 寸法の入力欄：[STANDARDS の中の位置, 表示名] */
const DIMENSIONS: Array<[readonly string[], string]> = [
  [['stall', 'standard', 'w'], '標準の区画の幅'],
  [['stall', 'standard', 'l'], '標準の区画の長さ'],
  [['stall', 'kei', 'w'], '軽自動車の区画の幅'],
  [['stall', 'kei', 'l'], '軽自動車の区画の長さ'],
  [['stall', 'accessible', 'w'], '車いす使用者用区画の幅'],
  [['stall', 'accessible', 'l'], '車いす使用者用区画の長さ'],
  [['aisleWidth', '90', 'twoWay'], '90° の主車路の幅（両面通行）'],
  [['aisleWidth', '60', 'oneWay'], '60° の主車路の幅（一方通行）'],
  [['aisleWidth', '45', 'oneWay'], '45° の主車路の幅（一方通行）'],
  [['connectorWidthM'], '出入口からの通路の幅'],
  [['entranceWidthM'], '出入口の幅の既定値'],
  [['minTurningRadiusM'], '外側の最小回転半径'],
  [['maxDeadEndLengthM'], '転回スペースなしで許す行き止まりの長さ'],
];

/** 車いす使用者用区画の必要数のルール：[キー, 選択肢の表示, 説明, ルール] */
const RULES: Array<[string, string, string, AccessibleRule]> = [
  [
    'bf2024',
    '令和 6 年改正後',
    '200 台以下は総台数の 2/100、200 台を超える分は 1/100＋2',
    ACCESSIBLE_RULE_BARRIER_FREE_2024,
  ],
  ['one', '1 台以上（旧基準）', '総台数にかかわらず 1 台以上', ACCESSIBLE_RULE_AT_LEAST_ONE],
];

function numberAt(obj: unknown, path: readonly string[]): number {
  let cur: unknown = obj;
  for (const k of path) {
    if (typeof cur !== 'object' || cur === null) return Number.NaN;
    cur = (cur as Record<string, unknown>)[k];
  }
  return typeof cur === 'number' ? cur : Number.NaN;
}

const sameRule = (a: AccessibleRule, b: AccessibleRule): boolean =>
  JSON.stringify(a) === JSON.stringify(b);

export function SettingsPanel() {
  const std = useStandards();
  const scoring = useProjectStore((s) => s.project.settings.scoring);
  const overrides = useProjectStore((s) => s.project.settings.standards);
  const setScoring = useProjectStore((s) => s.setScoring);
  const resetScoring = useProjectStore((s) => s.resetScoring);
  const setStandard = useProjectStore((s) => s.setStandardOverride);
  const resetStandards = useProjectStore((s) => s.resetStandards);

  const scoringChanged = WEIGHTS.some(([k]) => scoring[k] !== SCORING[k]);
  const standardsChanged = Object.keys(overrides).length > 0;
  const rule = RULES.find(([, , , r]) => sameRule(r, std.accessibleCountRule));
  const ruleKey = rule?.[0] ?? 'custom';
  const accept =
    (f: (v: number) => void) =>
    (v: number): boolean => {
      f(v);
      return true;
    };

  return (
    <section className="panel-section" aria-labelledby="settings-heading">
      <h2 id="settings-heading">5. 設定</h2>
      <p className="muted small">
        変えると自動で計算し直します。設定の変更も「元に戻す」で戻せます。
      </p>

      <details className="settings-group" open>
        <summary>軽自動車の区画</summary>
        <table className="grid form">
          <tbody>
            <tr>
              <th className="wrap">上限の割合 [%]</th>
              <td>
                <NumberField
                  value={std.keiRatioDefault * 100}
                  digits={0}
                  min={0}
                  ariaLabel="軽自動車の区画の上限の割合"
                  onCommit={(v) => {
                    if (v > 100) return false;
                    setStandard(['keiRatioDefault'], v / 100);
                    return true;
                  }}
                />
              </td>
            </tr>
          </tbody>
        </table>
        <p className="muted small">
          軽自動車の区画（{std.stall.kei.w} × {std.stall.kei.l}{' '}
          m）を、総台数のこの割合まで置きます。
          奥行きが標準の区画に足りない余りの帯や、軽自動車だけの列に置きます。0
          なら置きません（既定）。
        </p>
      </details>

      <details className="settings-group">
        <summary>評価の重み</summary>
        <p className="muted small">
          案は 1. 総台数（多い順）、2.
          行き止まりの数（少ない順）で比べ、同じなら次の項目の重み付きの和
          （小さいほど良い）で比べます。
        </p>
        <table className="grid form" data-testid="scoring-table">
          <tbody>
            {WEIGHTS.map(([k, label, help]) => (
              <tr key={k}>
                <th className="wrap" title={help}>
                  {label}
                </th>
                <td>
                  <NumberField
                    value={scoring[k]}
                    digits={2}
                    min={0}
                    ariaLabel={`評価の重み：${label}`}
                    onCommit={accept((v) => setScoring({ [k]: v }))}
                  />
                </td>
              </tr>
            ))}
          </tbody>
        </table>
        <button
          type="button"
          className="small-btn"
          disabled={!scoringChanged}
          onClick={resetScoring}
        >
          重みを既定に戻す
        </button>
      </details>

      <details className="settings-group">
        <summary>寸法・車路の幅など</summary>
        <table className="grid form" data-testid="standards-table">
          <tbody>
            {DIMENSIONS.map(([path, label]) => {
              const v = numberAt(std, path);
              const def = numberAt(STANDARDS, path);
              return (
                <tr key={path.join('.')}>
                  <th className={`wrap${v !== def ? ' changed' : ''}`}>{label} [m]</th>
                  <td>
                    <NumberField
                      value={v}
                      digits={2}
                      min={0.1}
                      ariaLabel={label}
                      onCommit={accept((x) => setStandard(path, x))}
                    />
                  </td>
                </tr>
              );
            })}
            <tr>
              <th className="wrap">車いす使用者用区画の必要数</th>
              <td>
                <select
                  aria-label="車いす使用者用区画の必要数"
                  value={ruleKey}
                  title={rule?.[2] ?? '独自のルール'}
                  onChange={(e) => {
                    const r = RULES.find(([k]) => k === e.target.value);
                    if (r) setStandard(['accessibleCountRule'], r[3]);
                  }}
                >
                  {RULES.map(([k, label, help]) => (
                    <option key={k} value={k} title={help}>
                      {label}
                    </option>
                  ))}
                  {ruleKey === 'custom' && <option value="custom">独自のルール</option>}
                </select>
              </td>
            </tr>
          </tbody>
        </table>
        <p className="muted small">
          既定値の多くは出典を確認中の値です（法令で確認済みのものを除く）。
        </p>
        <button
          type="button"
          className="small-btn"
          disabled={!standardsChanged}
          onClick={resetStandards}
        >
          基準値をすべて既定に戻す
        </button>
      </details>
    </section>
  );
}
