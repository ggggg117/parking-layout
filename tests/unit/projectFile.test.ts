/**
 * プロジェクトの保存と読み込み（src/export/projectFile.ts）：往復で同じになること、読めないファイルの知らせ方。
 */

import { describe, expect, it } from 'vitest';
import { STANDARDS } from '../../src/config/standards';
import { SCHEMA_VERSION, createEmptyProject, type Project } from '../../src/domain/project';
import { createEvalContext, evaluateCandidate } from '../../src/layout/evaluate';
import {
  PROJECT_FILE_FORMAT,
  ProjectFileError,
  parseProjectFile,
  serializeProject,
} from '../../src/export/projectFile';
import { loadFixture } from './fixtureLoader';

const fx = loadFixture('rect_30x50_cvs_center');
const plan = evaluateCandidate(createEvalContext(fx.input, STANDARDS), {
  axisDeg: 0,
  offsetM: 0,
  stallAngleDeg: 90,
  crossAisleMode: 'none',
}).result;

/** 入力・設定・手動編集をひととおり入れたプロジェクト */
function fullProject(): Project {
  const p = createEmptyProject();
  const locked = plan.stalls.slice(0, 2).map((s) => ({ ...s, kind: 'kei' as const, locked: true }));
  return {
    ...p,
    site: { ...fx.input.site, intersectionVertices: [1], setbackM: 0.5 },
    zoneSource: 'api',
    building: fx.input.building,
    entrances: fx.input.entrances.map((e) => ({ ...e })),
    exclusions: [
      {
        id: 'x1',
        polygon: [
          { x: 1000, y: 2000 },
          { x: 1003, y: 2000 },
          { x: 1003, y: 2003 },
        ],
      },
    ],
    feeCharged: true,
    settings: {
      standards: { keiRatioDefault: 0.2, aisleWidth: { 90: { twoWay: 6.5 } } },
      stallAngles: [90, 60],
      scoring: { walk: 2, front: 0.5, rowCv: 0.3, accessibleCrossings: 0.5 },
      pdfScale: 300,
    },
    edits: {
      lockedStalls: locked,
      deletedFootprints: [plan.stalls[5]?.polygon ?? []],
      lockBasis: { axisDeg: 0, stallAngleDeg: 90 },
    },
    selectedPlanId: plan.id,
  };
}

describe('プロジェクトの保存と読み込み', () => {
  it('保存して読み込むと、プロジェクトが同じになる（入力・設定・手動編集・選んだ案）', () => {
    const p = fullProject();
    const text = serializeProject(p, plan, new Date('2026-12-20T03:04:05Z'));
    const json = JSON.parse(text) as Record<string, unknown>;
    expect(json.format).toBe(PROJECT_FILE_FORMAT);
    expect(json.schemaVersion).toBe(SCHEMA_VERSION);
    expect(json.savedAt).toBe('2026-12-20T03:04:05.000Z');
    const back = parseProjectFile(text);
    expect(back.project).toEqual(p);
    expect(back.selectedResult?.id).toBe(plan.id);
    // 2 回目の往復も同じ
    expect(parseProjectFile(serializeProject(back.project, null, new Date())).project).toEqual(p);
  });

  it('空のプロジェクト（敷地なし）も往復できる', () => {
    const p = createEmptyProject();
    expect(parseProjectFile(serializeProject(p, null, new Date())).project).toEqual(p);
  });

  it('JSON でない・このアプリのファイルでない・新しい版のファイルは、理由を知らせる', () => {
    expect(() => parseProjectFile('{')).toThrow(new ProjectFileError('JSON として読めません'));
    expect(() => parseProjectFile('{"a":1}')).toThrow(
      /このアプリで保存したプロジェクトのファイルではありません/,
    );
    const newer = JSON.stringify({ format: PROJECT_FILE_FORMAT, schemaVersion: 99, project: {} });
    expect(() => parseProjectFile(newer)).toThrow(/新しい版（スキーマ 99）/);
  });

  it('形が正しくなければ、ファイルの中の場所を知らせる', () => {
    const p = fullProject();
    const json = JSON.parse(serializeProject(p, null, new Date())) as {
      project: {
        site: { boundary: { outer: Array<{ x: unknown }> } };
        entrances: Array<{ kind: unknown }>;
      };
    };
    const o = json.project.site.boundary.outer[2];
    if (o) o.x = 'a';
    expect(() => parseProjectFile(JSON.stringify(json))).toThrow(
      /project\.site\.boundary\.outer\[2\]\.x：数ではありません/,
    );
    const j2 = JSON.parse(serializeProject(p, null, new Date())) as typeof json;
    const e = j2.project.entrances[0];
    if (e) e.kind = 'side';
    expect(() => parseProjectFile(JSON.stringify(j2))).toThrow(/project\.entrances\[0\]\.kind/);
  });

  it('版 1 のうち、あとから足した項目がない古いファイルは既定値で補う', () => {
    const p = fullProject();
    const json = JSON.parse(serializeProject(p, null, new Date())) as {
      project: { settings: Record<string, unknown>; edits: Record<string, unknown> };
    };
    delete json.project.settings.scoring;
    delete json.project.settings.pdfScale;
    delete json.project.edits.lockBasis;
    const back = parseProjectFile(JSON.stringify(json)).project;
    expect(back.settings.scoring).toEqual(createEmptyProject().settings.scoring);
    expect(back.settings.pdfScale).toBe(200);
    // ロックがあるのに lockBasis がなければ null（探索は固定しない）
    expect(back.edits.lockBasis).toBeNull();
  });
});
