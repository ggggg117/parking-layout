/**
 * 図面（DXF）の読み込みのダイアログ（設計書 M7 §6）。スマートフォンでは全画面。
 *
 *   単位と縮尺 → 座標（平面直角座標の系・X・Y の入れ替え／独自の座標）→ プレビュー（図形を押すと割り当てを変えられる）
 *   → レイヤーの割り当て → 読み込めなかった要素 → 確認の表示 → 「取り込む」（置き換えるものがあれば確認）
 */

import { useEffect, useMemo, type ReactNode } from 'react';
import { IMPORT, type LengthUnit } from '../config/import';
import { ZONES, isPlaneZone, zoneLabel } from '../geo/projection';
import {
  ASSIGNMENTS,
  ASSIGNMENT_LABEL,
  BLOCKER_TEXT,
  shapeAssignment,
  type Assignment,
} from '../import/assign';
import { boundsOf, boundsSize, largestShape, type DrawingBuild } from '../import/dxf';
import { nameKey } from '../import/dxf/parse';
import type { ImportIssue, IssueReason } from '../import/dxf/types';
import type { ImportPlan } from '../import/plan';
import { useImportStore, type ImportSession } from '../store/importStore';
import { aciColor } from './aciColor';
import { useStandards } from './derived';
import { formatArea, formatLength } from './format';
import { startAlignment } from './alignActions';
import { applyDxfImport, currentPlan, replaceTexts } from './importActions';

const UNIT_LABEL: Readonly<Record<LengthUnit, string>> = { mm: 'mm', cm: 'cm', m: 'm' };

export const REASON_LABEL: Readonly<Record<IssueReason, string>> = {
  unsupported: '対応していない要素',
  extrusion: '押し出し方向が (0,0,1)・(0,0,−1) のどちらでもない',
  polyline3d: '3D ポリライン',
  'paper-space': '用紙空間（レイアウト）の要素',
  'block-missing': 'ブロックが見つからない',
  'block-cycle': '自分自身を含むブロック',
  'block-depth': `ブロックの入れ子が ${IMPORT.insertMaxDepth} 段を超える`,
  xref: '外部参照のブロック',
  'bad-value': '数値が読めない',
  'too-many': `要素が ${IMPORT.maxPrimitives.toLocaleString('ja-JP')} を超える（ここから先は読まない）`,
  open: '閉じていない',
  branch: '分岐がある（1 点に 3 本以上の線）',
  overlap: '同じ線が重なっている',
  'self-intersect': '自己交差',
  'zero-area': '面積がない',
};

const READ_ERROR: Readonly<Record<'binary' | 'empty' | 'not-dxf', string>> = {
  binary:
    'バイナリ形式の DXF には対応していません。CAD で ASCII（テキスト）形式の DXF として書き出してください。',
  empty: 'ファイルが空です。',
  'not-dxf': 'DXF として読めませんでした。',
};

const ENCODING_TEXT: Readonly<Record<string, string>> = {
  acadver: 'R2007 以降の形式なので UTF-8',
  codepage: '$DWGCODEPAGE が ANSI_932 なので Shift_JIS',
  bom: 'UTF-8（BOM あり）',
  'utf8-valid': 'UTF-8',
  fallback: 'UTF-8 として読めないので Shift_JIS',
};

/** 図形の数・文字の数の上限（プレビューが重くならないように） */
const PREVIEW_MAX_TEXTS = 500;
const ISSUE_LIST_MAX = 200;

function sourceSummary(x: ImportIssue): string {
  const items = x.sources.slice(0, 3).map((s) => `${s.type} 行 ${s.line}`);
  const more = x.sources.length > 3 ? ` ほか ${x.sources.length - 3} 件` : '';
  return items.join('、') + more;
}

function Section({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section className="import-section">
      <h3>{title}</h3>
      {children}
    </section>
  );
}

function UnitBlock({ s, build }: { s: ImportSession; build: DrawingBuild }) {
  const update = useImportStore((st) => st.update);
  const largest = largestShape(build.shapes);
  const size = largest ? boundsOf(largest.ring) : null;
  const headerUnit = s.read.ok ? s.read.file.headerUnit : null;
  let note: string | null = null;
  if (s.unitSource === 'header' && headerUnit?.kind === 'unit')
    note = `図面の単位：${UNIT_LABEL[headerUnit.unit]}（$INSUNITS = ${headerUnit.code}）`;
  else if (headerUnit?.kind === 'other' && s.unitSource !== 'user')
    note = `図面の単位（$INSUNITS = ${headerUnit.code}）は mm・cm・m のどれでもありません。単位を選んでください。`;
  else if (s.unitSource === 'estimated')
    note = `単位がファイルにないため、図形の大きさから ${UNIT_LABEL[s.unit]} と判断しました。下の大きさで確かめてください。`;
  else if (s.unitSource === 'unknown')
    note = '単位がファイルになく、図形の大きさからも判断できませんでした。単位を選んでください。';
  return (
    <Section title="単位と縮尺">
      <div className="row gap">
        <label className="row gap-small">
          単位
          <select
            aria-label="図面の単位"
            data-testid="import-unit"
            value={s.unit}
            onChange={(e) => {
              const u = e.target.value;
              if (u === 'mm' || u === 'cm' || u === 'm')
                update({
                  unit: u,
                  unitSource: 'user',
                  selectedShapeId: null,
                  highlightIssue: null,
                });
            }}
          >
            {(['mm', 'cm', 'm'] as const).map((u) => (
              <option key={u} value={u}>
                {UNIT_LABEL[u]}
              </option>
            ))}
          </select>
        </label>
        <label className="row gap-small">
          縮尺
          <select
            aria-label="図面の縮尺"
            data-testid="import-scale"
            value={s.scaleDen}
            onChange={(e) =>
              update({
                scaleDen: Number(e.target.value),
                selectedShapeId: null,
                highlightIssue: null,
              })
            }
          >
            {IMPORT.scaleDenominators.map((d) => (
              <option key={d} value={d}>
                1/{d}
              </option>
            ))}
          </select>
        </label>
      </div>
      {note && (
        <p
          className={s.unitSource === 'header' ? 'muted small' : 'warn small'}
          data-testid="import-unit-note"
        >
          {note}
        </p>
      )}
      <p className="small" data-testid="import-size">
        {largest && size
          ? `いちばん大きい図形：${formatLength(boundsSize(size).w)} × ${formatLength(
              boundsSize(size).h,
            )}（${formatArea(largest.areaM2)}）`
          : '閉じた図形がありません。'}
      </p>
      {s.scaleDen !== 1 && (
        <p className="muted small">
          縮尺 1/{s.scaleDen}：図面の長さを {s.scaleDen} 倍して実際の大きさにします。
        </p>
      )}
    </Section>
  );
}

function CoordBlock({ s, plan }: { s: ImportSession; plan: ImportPlan }) {
  const update = useImportStore((st) => st.update);
  return (
    <Section title="座標">
      <div className="import-radio">
        <label>
          <input
            type="radio"
            name="import-coord"
            data-testid="import-coord-plane"
            checked={s.coordMode === 'plane'}
            onChange={() => update({ coordMode: 'plane' })}
          />
          平面直角座標（そのままの位置に置く）
        </label>
        {s.coordMode === 'plane' && (
          <div className="import-indent">
            <label className="row gap-small">
              系
              <select
                aria-label="図面の平面直角座標系"
                data-testid="import-zone"
                value={s.zone}
                onChange={(e) => {
                  const z = Number(e.target.value);
                  if (isPlaneZone(z)) update({ zone: z });
                }}
              >
                {ZONES.map((z) => (
                  <option key={z} value={z}>
                    {zoneLabel(z)}
                  </option>
                ))}
              </select>
            </label>
            <label className="row gap-small">
              <input
                type="checkbox"
                data-testid="import-swap"
                checked={s.swapXY}
                onChange={(e) => update({ swapXY: e.target.checked })}
              />
              X・Y を入れ替える（測量の X（北）・Y（東）の順に書かれた図面）
            </label>
            {plan.swapHint && (
              <p className="warn small" role="alert" data-testid="import-swap-hint">
                {plan.swapHint === 'out-of-zone'
                  ? `このまま置くと、系の原点から東西に ${IMPORT.zoneMaxEastM / 1000} km より離れます。`
                  : '今の敷地（敷地がなければ地図の中心）から大きく離れた位置になります。'}
                X・Y を{s.swapXY ? '入れ替えない' : '入れ替える'}と近くなります。図面の X・Y
                の順を確かめてください。
              </p>
            )}
          </div>
        )}
        <label>
          <input
            type="radio"
            name="import-coord"
            data-testid="import-coord-local"
            checked={s.coordMode === 'local'}
            onChange={() => update({ coordMode: 'local' })}
          />
          独自の座標（地図の上で位置を合わせる）
        </label>
        {s.coordMode === 'local' && (
          <p className="muted small import-indent">
            図形の中心を今の敷地の重心（敷地がなければ地図の中心）に置いてから、空中写真の上で移動・回転・2
            点合わせをして「確定」します。
          </p>
        )}
      </div>
    </Section>
  );
}

const ASSIGN_CLASS: Readonly<Record<Assignment, string>> = {
  site: 'pv-site',
  building: 'pv-building',
  exclusion: 'pv-exclusion',
  unused: 'pv-unused',
};

function Preview({ s, build }: { s: ImportSession; build: DrawingBuild }) {
  const update = useImportStore((st) => st.update);
  const b = build.bounds;
  if (!b) return <p className="muted small">図形がありません。</p>;
  const { w, h } = boundsSize(b);
  const span = Math.max(w, h, 1e-3);
  const pad = span * 0.03;
  // 座標の値が大きい（平面直角座標）ので、範囲の左上からの距離にして描く（y は下向き）
  const pt = (p: { x: number; y: number }): string =>
    `${(p.x - b.minX).toFixed(4)},${(b.maxY - p.y).toFixed(4)}`;
  const path = (pts: readonly { x: number; y: number }[], closed: boolean): string =>
    pts.length === 0 ? '' : `M${pts.map(pt).join('L')}${closed ? 'Z' : ''}`;
  const order = [...build.shapes].sort((x, y) => y.areaM2 - x.areaM2);
  const issue = s.highlightIssue !== null ? build.issues[s.highlightIssue] : undefined;
  const markR = span * 0.012;
  return (
    <svg
      className="import-preview"
      data-testid="import-preview"
      viewBox={`${-pad} ${-pad} ${w + 2 * pad} ${h + 2 * pad}`}
      preserveAspectRatio="xMidYMid meet"
      role="img"
      aria-label="図面のプレビュー"
    >
      {build.lines.map((l, i) => (
        <path key={`l${i}`} className="pv-line" d={path(l.points, l.closed)} />
      ))}
      {build.texts.slice(0, PREVIEW_MAX_TEXTS).map((t, i) => {
        const [x, y] = pt(t.at).split(',');
        return (
          <text
            key={`t${i}`}
            className="pv-text"
            x={x}
            y={y}
            fontSize={Math.max(t.heightM, span * 0.005)}
            transform={`rotate(${-t.rotationDeg} ${x} ${y})`}
          >
            {t.text}
          </text>
        );
      })}
      {order.map((shape) => {
        const a = shapeAssignment(shape, s.layerAssign, s.shapeAssign);
        const selected = s.selectedShapeId === shape.id;
        return (
          <path
            key={shape.id}
            className={`pv-shape ${ASSIGN_CLASS[a]}${selected ? ' selected' : ''}`}
            data-testid={`import-shape-${build.shapes.indexOf(shape)}`}
            d={path(shape.ring, true)}
            onClick={() => update({ selectedShapeId: selected ? null : shape.id })}
          >
            <title>{`${shape.layer}：${ASSIGNMENT_LABEL[a]}（${formatArea(shape.areaM2)}）`}</title>
          </path>
        );
      })}
      {issue && (
        <g className="pv-issue">
          {issue.paths.map((p, i) => (
            <path key={i} d={path(p, false)} />
          ))}
          {issue.marks.map((m, i) => {
            const [x, y] = pt(m).split(',');
            return <circle key={`m${i}`} cx={x} cy={y} r={markR} />;
          })}
        </g>
      )}
    </svg>
  );
}

function SelectedShape({ s, build }: { s: ImportSession; build: DrawingBuild }) {
  const setShapeAssign = useImportStore((st) => st.setShapeAssign);
  const shape = build.shapes.find((x) => x.id === s.selectedShapeId);
  if (!shape) {
    return <p className="muted small">図形を押すと、その図形だけ割り当てを変えられます。</p>;
  }
  const a = shapeAssignment(shape, s.layerAssign, s.shapeAssign);
  return (
    <div className="row gap import-selected" data-testid="import-selected">
      <span className="small">
        選んだ図形：レイヤー「{shape.layer}」・{formatArea(shape.areaM2)}・頂点 {shape.ring.length}
      </span>
      <select
        aria-label="選んだ図形の割り当て"
        value={a}
        onChange={(e) => {
          const v = e.target.value;
          if ((ASSIGNMENTS as readonly string[]).includes(v))
            setShapeAssign(shape.id, v as Assignment);
        }}
      >
        {ASSIGNMENTS.map((x) => (
          <option key={x} value={x}>
            {ASSIGNMENT_LABEL[x]}
          </option>
        ))}
      </select>
    </div>
  );
}

function LayerTable({ s, build }: { s: ImportSession; build: DrawingBuild }) {
  const setLayerAssign = useImportStore((st) => st.setLayerAssign);
  const doc = s.read.ok ? s.read.file.doc : null;
  const rows = useMemo(
    () =>
      build.layers.map((name) => ({
        name,
        layer: doc?.layers.get(nameKey(name)),
        shapes: build.shapes.filter((x) => x.layer === name).length,
        lines: build.lines.filter((x) => x.layer === name).length,
      })),
    [build, doc],
  );
  return (
    <table className="grid" data-testid="import-layers">
      <thead>
        <tr>
          <th>レイヤー</th>
          <th>色</th>
          <th>閉じた図形</th>
          <th>線</th>
          <th>割り当て</th>
        </tr>
      </thead>
      <tbody>
        {rows.map((r) => (
          <tr key={r.name}>
            <td className="wrap">
              {r.name}
              {r.layer && (r.layer.off || r.layer.frozen) && (
                <span className="muted">（{r.layer.frozen ? 'フリーズ' : 'オフ'}）</span>
              )}
            </td>
            <td className="center">
              <span
                className="swatch"
                style={{ background: aciColor(r.layer?.color ?? 7) }}
                aria-hidden="true"
              />
            </td>
            <td className="num-cell">{r.shapes}</td>
            <td className="num-cell">{r.lines}</td>
            <td>
              <select
                aria-label={`レイヤー「${r.name}」の割り当て`}
                value={s.layerAssign[r.name] ?? 'unused'}
                onChange={(e) => {
                  const v = e.target.value;
                  if ((ASSIGNMENTS as readonly string[]).includes(v))
                    setLayerAssign(r.name, v as Assignment);
                }}
              >
                {ASSIGNMENTS.map((x) => (
                  <option key={x} value={x}>
                    {ASSIGNMENT_LABEL[x]}
                  </option>
                ))}
              </select>
            </td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}

function IssueList({ s, build }: { s: ImportSession; build: DrawingBuild }) {
  const update = useImportStore((st) => st.update);
  const counts = new Map<IssueReason, number>();
  for (const x of build.issues) counts.set(x.reason, (counts.get(x.reason) ?? 0) + 1);
  if (build.issues.length === 0) {
    return (
      <p className="muted small" data-testid="import-issues">
        読み込めなかった要素はありません。
      </p>
    );
  }
  return (
    <div data-testid="import-issues">
      <ul className="import-issue-counts small">
        {[...counts].map(([reason, n]) => (
          <li key={reason} data-reason={reason}>
            {REASON_LABEL[reason]}：<strong>{n}</strong> 件
          </li>
        ))}
      </ul>
      <details>
        <summary className="small">一覧（押すとプレビューで強調）</summary>
        <ol className="import-issue-list small">
          {build.issues.slice(0, ISSUE_LIST_MAX).map((x, i) => (
            <li key={i}>
              <button
                type="button"
                className={`link-btn${s.highlightIssue === i ? ' on' : ''}`}
                onClick={() => update({ highlightIssue: s.highlightIssue === i ? null : i })}
              >
                {REASON_LABEL[x.reason]}
              </button>
              ：レイヤー「{x.layer}」・{sourceSummary(x)}
              {x.gapM !== undefined && `・隙間 ${(x.gapM * 1000).toFixed(1)} mm`}
            </li>
          ))}
        </ol>
        {build.issues.length > ISSUE_LIST_MAX && (
          <p className="muted small">ほか {build.issues.length - ISSUE_LIST_MAX} 件</p>
        )}
      </details>
    </div>
  );
}

function SummaryBlock({ plan }: { plan: ImportPlan }) {
  const g = plan.groups;
  return (
    <div className="block summary" data-testid="import-summary">
      <div>
        取り込むもの：敷地 {g.site.length}・建物 {g.building.length}・除外エリア{' '}
        {g.exclusion.length}
      </div>
      {plan.blockers.map((b) => (
        <p key={b} className="warn small" role="alert">
          {BLOCKER_TEXT[b]}
        </p>
      ))}
    </div>
  );
}

function DialogBody({ s }: { s: ImportSession }) {
  const close = useImportStore((st) => st.close);
  const update = useImportStore((st) => st.update);
  const std = useStandards();
  const r = useMemo(() => currentPlan(s), [s]);

  const header = (
    <header className="import-header">
      <h2 id="import-title">図面（DXF）の読み込み</h2>
      <span className="muted small import-file">{s.fileName}</span>
    </header>
  );

  if (!s.read.ok || !r) {
    const err = s.read.ok ? 'not-dxf' : s.read.error;
    const line = !s.read.ok && s.read.line ? `（${s.read.line} 行目）` : '';
    return (
      <>
        {header}
        <p className="warn" role="alert" data-testid="import-error">
          {READ_ERROR[err]}
          {line}
        </p>
        <div className="row gap import-actions">
          <button type="button" onClick={close}>
            閉じる
          </button>
        </div>
      </>
    );
  }

  const { build, plan } = r;
  const replaces = replaceTexts(plan);
  const blocked = plan.blockers.length > 0;
  const local = plan.placement.mode === 'local';
  const confirmShown = s.confirming && replaces.length > 0;
  // 独自の座標の図面は、位置合わせ（M7-3）に進み、そこで「確定」して取り込む
  const doImport = (): void => {
    if (replaces.length > 0 && !s.confirming) {
      update({ confirming: true });
      return;
    }
    const err = local ? startAlignment() : applyDxfImport(std);
    if (err) update({ confirming: false });
  };
  const primaryLabel = local
    ? confirmShown
      ? '置き換えて位置合わせに進む'
      : '位置合わせに進む'
    : confirmShown
      ? '置き換えて取り込む'
      : '取り込む';

  return (
    <>
      {header}
      {s.sizeBytes > IMPORT.largeFileBytes && (
        <p className="warn small">
          大きなファイル（{(s.sizeBytes / 1024 / 1024).toFixed(1)}{' '}
          MB）です。表示に時間がかかることがあります。
        </p>
      )}
      <p className="muted small" data-testid="import-encoding">
        文字コード：{ENCODING_TEXT[s.read.file.encodingReason] ?? s.read.file.encoding}
      </p>
      <UnitBlock s={s} build={build} />
      <CoordBlock s={s} plan={plan} />
      <Section title="プレビュー">
        <p className="muted small import-legend">
          <span className="legend pv-site" />
          敷地
          <span className="legend pv-building" />
          建物
          <span className="legend pv-exclusion" />
          除外エリア
          <span className="legend pv-unused" />
          使わない
        </p>
        <Preview s={s} build={build} />
        <SelectedShape s={s} build={build} />
      </Section>
      <Section title="レイヤーの割り当て">
        <LayerTable s={s} build={build} />
      </Section>
      <Section title="読み込めなかった要素">
        <IssueList s={s} build={build} />
      </Section>
      <SummaryBlock plan={plan} />
      {confirmShown && (
        <div className="warn small" role="alert" data-testid="import-confirm">
          {local ? '位置合わせのあと「確定」すると、' : '取り込むと、'}次のようになります：
          <ul>
            {replaces.map((t) => (
              <li key={t}>{t}</li>
            ))}
          </ul>
        </div>
      )}
      <div className="row gap import-actions">
        <button type="button" className="primary" disabled={blocked} onClick={doImport}>
          {primaryLabel}
        </button>
        {s.confirming ? (
          <button type="button" onClick={() => update({ confirming: false })}>
            戻る
          </button>
        ) : null}
        <button type="button" onClick={close}>
          やめる
        </button>
      </div>
    </>
  );
}

export function ImportDialog() {
  const session = useImportStore((st) => st.session);
  const close = useImportStore((st) => st.close);
  // 位置合わせのあいだ（M7-3）はダイアログを出さない（地図の下のツールバーで操作する）
  const dialogShown = session !== null && session.align === null;
  useEffect(() => {
    if (!dialogShown) return;
    const onKey = (e: KeyboardEvent): void => {
      if (e.key === 'Escape') close();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [dialogShown, close]);
  if (!session || !dialogShown) return null;
  return (
    <div className="import-backdrop">
      <div
        className="import-dialog"
        role="dialog"
        aria-modal="true"
        aria-labelledby="import-title"
        data-testid="import-dialog"
      >
        <DialogBody s={session} />
      </div>
    </div>
  );
}
