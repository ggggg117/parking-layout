/**
 * 出力・保存の操作（右側のパネル「6. 出力・保存」から使う）。ストアから入力と選択中の案を集め、
 * export/ の関数でファイルを作り、ダウンロードさせる。
 *
 * DXF・PDF・PNG の処理は、使うときに読み込む（最初の画面の読み込みを軽くするため）。
 */

import type { Project } from '../domain/project';
import { hasEdits } from '../domain/project';
import type { LayoutResult } from '../domain/types';
import { drawingBounds, drawingData, type Bounds, type DrawingData } from '../export/drawingData';
import { exportFileName } from '../export/fileName';
import { resolveScale, type PdfScale } from '../export/pdfSheet';
import { parseProjectFile, serializeProject } from '../export/projectFile';
import { planDescription, summaryRows } from '../export/summary';
import { ringCentroid } from '../geo/polygon';
import { meridianConvergenceDeg, zoneLabel } from '../geo/projection';
import { useProjectStore } from '../store/projectStore';
import { useResultStore } from '../store/resultStore';
import { useUiStore } from '../store/uiStore';
import { currentStandards } from './derived';
import { currentEffectivePlan } from './effectivePlans';
import { registeredMap } from './mapRegistry';
import { basemapAttributionText } from './mapStyle';
import { cancelDrawing } from './siteActions';
import { pdfFontUrl } from '../platform/pdfFont';

export interface ExportFile {
  blob: Blob;
  name: string;
}

/** ファイルをダウンロードさせる */
export function downloadFile(f: ExportFile): void {
  const url = URL.createObjectURL(f.blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = f.name;
  a.rel = 'noopener';
  document.body.appendChild(a);
  a.click();
  a.remove();
  // すぐに消すと、ダウンロードが始まらない端末がある
  setTimeout(() => URL.revokeObjectURL(url), 60_000);
}

/** 選択中の案と、その順位（案 1〜3） */
export function selectedPlanWithRank(): { plan: LayoutResult; rank: number } | null {
  const plan = currentEffectivePlan();
  if (!plan) return null;
  const i = useResultStore.getState().plans.findIndex((p) => p.id === plan.id);
  return { plan, rank: i + 1 };
}

/** 図面のラベル（例：案 1（90°・軸 0.0°・横断車路 なし・開始位置 0.00 m）・手動編集あり） */
export function planLabel(plan: LayoutResult, rank: number, edited: boolean): string {
  return `案 ${rank}（${planDescription(plan)}）${edited ? '・手動編集あり' : ''}`;
}

/** 図面のデータ（敷地と案がなければ null） */
export function currentDrawing(): {
  data: DrawingData;
  bounds: Bounds;
  plan: LayoutResult;
  rank: number;
  project: Project;
} | null {
  const project = useProjectStore.getState().project;
  const sel = selectedPlanWithRank();
  if (!project.site || !sel) return null;
  const data = drawingData(
    {
      site: project.site,
      building: project.building,
      entrances: project.entrances,
      exclusions: project.exclusions,
    },
    sel.plan,
  );
  return { data, bounds: drawingBounds(data), plan: sel.plan, rank: sel.rank, project };
}

/** プロジェクトを JSON にする（選択中の案の id と、手動編集を反映した案を参考に入れる） */
export function projectJsonFile(now: Date): ExportFile {
  const project = useProjectStore.getState().project;
  const selectedId = useResultStore.getState().selectedId;
  const text = serializeProject(
    { ...project, selectedPlanId: selectedId },
    currentEffectivePlan(),
    now,
  );
  return {
    blob: new Blob([text], { type: 'application/json' }),
    name: exportFileName(now, 'json'),
  };
}

/** 開いたファイルのプロジェクトに切り替える（履歴は消える。案は探索し直す） */
export function openProjectText(text: string): void {
  const { project } = parseProjectFile(text);
  if (useUiStore.getState().drawMode === 'drawing') cancelDrawing();
  useProjectStore.getState().loadProject(project);
  const results = useResultStore.getState();
  results.clear();
  // 探索が終わったとき、同じ案（同じ候補）があれば選ぶ（resultStore.finish）
  if (project.selectedPlanId) results.select(project.selectedPlanId);
  const ui = useUiStore.getState();
  ui.setSelection(null);
  ui.setPlacing('none');
  ui.setSelectedExclusionId(null);
  ui.setZoneDetection({ status: 'idle', result: null });
  ui.setNotice(null);
  ui.setDrawMode(project.site ? 'editing' : 'idle');
  ui.requestFit();
}

export async function dxfFile(now: Date): Promise<ExportFile | null> {
  const d = currentDrawing();
  if (!d) return null;
  const { buildDxf } = await import('../export/dxf');
  const text = buildDxf(d.data, {
    planLabel: planLabel(d.plan, d.rank, hasEdits(d.project.edits)),
    createdAt: now.toISOString(),
  });
  return {
    blob: new Blob([text], { type: 'application/dxf' }),
    name: exportFileName(now, 'dxf', [`plan${d.rank}`]),
  };
}

export async function pdfFile(now: Date, preferred: PdfScale): Promise<ExportFile | null> {
  const d = currentDrawing();
  const site = d?.project.site;
  if (!d || !site) return null;
  const scale = resolveScale(preferred, d.bounds);
  if (scale === null) return null;
  const zone = site.epsgZone;
  const { createPdfBlob } = await import('../export/pdfDocument');
  const blob = await createPdfBlob(
    {
      data: d.data,
      scale,
      planLabel: planLabel(d.plan, d.rank, hasEdits(d.project.edits)),
      createdAt: now,
      crsLabel: `JGD2011 平面直角座標系 ${zoneLabel(zone)}`,
      gammaDeg: meridianConvergenceDeg(ringCentroid(site.boundary.outer), zone),
      summary: summaryRows(d.plan, currentStandards(), d.project.building !== null),
      warnings: d.plan.warnings,
    },
    pdfFontUrl(),
  );
  return { blob, name: exportFileName(now, 'pdf', [`plan${d.rank}`, `1-${scale}`]) };
}

export async function pngFile(now: Date): Promise<ExportFile | null> {
  const map = registeredMap();
  if (!map) return null;
  const { captureMapPng } = await import('../export/png');
  const ui = useUiStore.getState();
  const attribution = basemapAttributionText(ui.basemap, ui.vectorBasemapFailed, map.getZoom());
  const blob = await captureMapPng(map, { attribution });
  return { blob, name: exportFileName(now, 'png') };
}
