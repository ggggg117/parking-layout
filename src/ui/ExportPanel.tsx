/**
 * 右側のパネル「6. 出力・保存」（M5。仕様 9）：
 * プロジェクトの保存・読み込み（JSON）、図面（DXF・PDF）、地図のスクリーンショット（PNG）。
 *
 * DXF・PDF は選択中の案（手動編集を反映したもの）を出す。計算中・入力を変えた直後は、
 * 表示中の案がいまの入力と合わないので、計算が終わるまで出せない。
 */

import { useMemo, useRef, useState } from 'react';
import { drawingBounds } from '../export/drawingData';
import { fittingScales, PDF_SCALES, resolveScale, type PdfScale } from '../export/pdfSheet';
import { ProjectFileError } from '../export/projectFile';
import { useProjectStore } from '../store/projectStore';
import { useResultStore } from '../store/resultStore';
import { useEffectivePlan } from './effectivePlans';
import {
  downloadFile,
  dxfFile,
  openProjectText,
  pdfFile,
  pngFile,
  projectJsonFile,
  type ExportFile,
} from './exportActions';

type Job = 'json' | 'open' | 'dxf' | 'pdf' | 'png';

interface Message {
  kind: 'ok' | 'error';
  text: string;
}

const JOB_LABEL: Record<Job, string> = {
  json: 'プロジェクトの保存',
  open: 'プロジェクトの読み込み',
  dxf: 'DXF の出力',
  pdf: 'PDF の出力',
  png: 'PNG の出力',
};

function errorText(e: unknown): string {
  if (e instanceof ProjectFileError) return e.message;
  return e instanceof Error ? e.message : String(e);
}

export function ExportPanel() {
  const site = useProjectStore((s) => s.project.site);
  const pdfScale = useProjectStore((s) => s.project.settings.pdfScale);
  const updateSettings = useProjectStore((s) => s.updateSettings);
  const plan = useEffectivePlan();
  const busyResult = useResultStore((s) => s.status === 'running' || s.stale);
  const [job, setJob] = useState<Job | null>(null);
  const [message, setMessage] = useState<Message | null>(null);
  const fileRef = useRef<HTMLInputElement>(null);

  const bounds = useMemo(
    () => (site ? drawingBounds({ site: site.boundary.outer }) : null),
    [site],
  );
  const fitting = bounds ? fittingScales(bounds) : [];
  const resolved = bounds ? resolveScale(pdfScale, bounds) : null;

  const canDraw = site !== null && plan !== null && !busyResult;
  const drawHint =
    site === null
      ? '敷地を描くと出力できます。'
      : plan === null
        ? '案ができると出力できます。'
        : busyResult
          ? '計算が終わるまでお待ちください（表示中の案は前の入力のものです）。'
          : null;

  const run = async (j: Job, make: () => Promise<ExportFile | null>): Promise<void> => {
    setJob(j);
    setMessage(null);
    try {
      const f = await make();
      if (!f) {
        setMessage({ kind: 'error', text: `${JOB_LABEL[j]}ができませんでした。` });
        return;
      }
      downloadFile(f);
      setMessage({ kind: 'ok', text: `${f.name} を保存しました。` });
    } catch (e) {
      setMessage({ kind: 'error', text: `${JOB_LABEL[j]}に失敗しました：${errorText(e)}` });
    } finally {
      setJob(null);
    }
  };

  const onOpenFile = async (file: File): Promise<void> => {
    if (
      useProjectStore.getState().project.site !== null &&
      !window.confirm(
        'いまのプロジェクトを閉じて、ファイルを開きますか？（元に戻す履歴も消えます）',
      )
    ) {
      return;
    }
    setJob('open');
    setMessage(null);
    try {
      openProjectText(await file.text());
      setMessage({ kind: 'ok', text: `${file.name} を開きました。案は計算し直します。` });
    } catch (e) {
      setMessage({ kind: 'error', text: errorText(e) });
    } finally {
      setJob(null);
    }
  };

  return (
    <section className="panel-section" aria-labelledby="export-heading">
      <h2 id="export-heading">6. 出力・保存</h2>

      <div className="block">
        <h3>プロジェクト（JSON）</h3>
        <p className="muted small">
          入力・設定・手動編集・選択中の案を保存します。開くと案を計算し直します。
        </p>
        <div className="row gap">
          <button
            type="button"
            data-testid="save-project"
            disabled={job !== null}
            onClick={() => void run('json', () => Promise.resolve(projectJsonFile(new Date())))}
          >
            保存
          </button>
          <button
            type="button"
            data-testid="open-project"
            disabled={job !== null}
            onClick={() => fileRef.current?.click()}
          >
            開く…
          </button>
          <input
            ref={fileRef}
            type="file"
            accept=".json,application/json"
            hidden
            data-testid="open-project-input"
            onChange={(e) => {
              const f = e.currentTarget.files?.[0];
              e.currentTarget.value = '';
              if (f) void onOpenFile(f);
            }}
          />
        </div>
      </div>

      <div className="block">
        <h3>図面（選択中の案）</h3>
        {drawHint && (
          <p className="muted small" data-testid="export-hint">
            {drawHint}
          </p>
        )}
        <div className="row gap">
          <button
            type="button"
            data-testid="export-dxf"
            disabled={!canDraw || job !== null}
            onClick={() => void run('dxf', () => dxfFile(new Date()))}
            title="CAD 用（単位 m、平面直角座標のまま）"
          >
            DXF
          </button>
        </div>
        <div className="row gap pdf-row">
          <label>
            PDF（A3 横）の縮尺{' '}
            <select
              data-testid="pdf-scale"
              value={resolved ?? pdfScale}
              disabled={fitting.length === 0}
              onChange={(e) => updateSettings({ pdfScale: Number(e.target.value) as PdfScale })}
            >
              {PDF_SCALES.map((s) => (
                <option key={s} value={s} disabled={bounds !== null && !fitting.includes(s)}>
                  1/{s}
                </option>
              ))}
            </select>
          </label>
          <button
            type="button"
            data-testid="export-pdf"
            disabled={!canDraw || resolved === null || job !== null}
            onClick={() => void run('pdf', () => pdfFile(new Date(), pdfScale))}
          >
            PDF
          </button>
        </div>
        {bounds !== null && resolved === null && (
          <p className="warn small" data-code="PDF_SCALE_NOT_FIT" data-testid="pdf-scale-notice">
            敷地が大きく、1/{PDF_SCALES[PDF_SCALES.length - 1]} でも A3
            の図面の枠に収まりません。PDF は出力できません（DXF を使ってください）。
          </p>
        )}
        {bounds !== null && resolved !== null && resolved !== pdfScale && (
          <p className="warn small" data-code="PDF_SCALE_NOT_FIT" data-testid="pdf-scale-notice">
            敷地が A3 の図面の枠に 1/{pdfScale} では収まらないため、1/{resolved} で出力します。
          </p>
        )}
      </div>

      <div className="block">
        <h3>地図の画像（PNG）</h3>
        <p className="muted small">
          いま表示している地図を、文字のラベルと出典を入れて保存します。
        </p>
        <div className="row gap">
          <button
            type="button"
            data-testid="export-png"
            disabled={job !== null}
            onClick={() => void run('png', () => pngFile(new Date()))}
          >
            PNG
          </button>
        </div>
      </div>

      {job !== null && (
        <p className="small muted" role="status">
          {JOB_LABEL[job]}の準備をしています…
        </p>
      )}
      {message && (
        <p
          className={message.kind === 'error' ? 'warn small' : 'small muted'}
          role={message.kind === 'error' ? 'alert' : 'status'}
          data-testid="export-message"
        >
          {message.text}
        </p>
      )}
    </section>
  );
}
