/**
 * プロジェクトの保存と読み込み（src/export/projectFile.ts）：往復で同じになること、読めないファイルの知らせ方。
 */

import { describe, expect, it } from 'vitest';
import { STANDARDS } from '../../src/config/standards';
import { buildingFromV1, walkwayRing } from '../../src/domain/building';
import { SCHEMA_VERSION, createEmptyProject, type Project } from '../../src/domain/project';
import type { Building } from '../../src/domain/types';
import { distance, rotate } from '../../src/geo/vec';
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

  it('あとから足した項目がない古いファイルは既定値で補う', () => {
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

  it('版 1 のファイル（長方形・入口の面）は、形を変えずに版 2 の建物にする（DECISIONS M7-C）', () => {
    const p = fullProject();
    const v1Building = {
      center: { x: 1015, y: 2025 },
      widthM: 18,
      depthM: 13,
      rotationDeg: 33,
      entranceSide: 'left',
      walkwayM: { front: 2, back: 1, left: 0.5, right: 1.5 },
    };
    const json = JSON.parse(serializeProject(p, null, new Date())) as Record<string, unknown> & {
      project: Record<string, unknown>;
    };
    json.schemaVersion = 1;
    json.project.schemaVersion = 1;
    json.project.building = v1Building;
    const back = parseProjectFile(JSON.stringify(json)).project;
    expect(back.schemaVersion).toBe(SCHEMA_VERSION);
    const b = back.building as Building;
    expect(b).toEqual(buildingFromV1({ ...v1Building, entranceSide: 'left' }));
    // 入口は左の面（辺 3）の中点、正面の歩行帯は版 1 の左の幅
    expect(b.entrance).toEqual({ edgeIndex: 3, t: 0.5 });
    expect(b.walkwayM).toEqual({ front: 0.5, left: 1, back: 1.5, right: 2 });
    // 建物＋歩行帯の外形は、版 1 の「正面 = +y」の決め方で作ったものと同じ
    const hw = 9;
    const hd = 6.5;
    const w = v1Building.walkwayM;
    const old = [
      { x: -hw - w.left, y: -hd - w.back },
      { x: hw + w.right, y: -hd - w.back },
      { x: hw + w.right, y: hd + w.front },
      { x: -hw - w.left, y: hd + w.front },
    ].map((q) => {
      const r = rotate(q, 33);
      return { x: 1015 + r.x, y: 2025 + r.y };
    });
    const ring = walkwayRing(b);
    for (const q of old) expect(ring.some((r) => distance(q, r) < 1e-9)).toBe(true);
  });

  it('多角形の建物も往復できる。外形・入口が正しくなければ場所を知らせる', () => {
    const p: Project = {
      ...fullProject(),
      building: {
        center: { x: 1015, y: 2025 },
        rotationDeg: 12.5,
        shape: {
          kind: 'polygon',
          outline: [
            { x: -10, y: -5 },
            { x: 10, y: -5 },
            { x: 10, y: 0 },
            { x: 0, y: 0 },
            { x: 0, y: 5 },
            { x: -10, y: 5 },
          ],
        },
        entrance: { edgeIndex: 4, t: 0.25 },
        walkwayM: { front: 2, back: 1, left: 1, right: 0 },
      },
    };
    const text = serializeProject(p, null, new Date());
    expect(parseProjectFile(text).project).toEqual(p);

    type J = {
      project: {
        building: {
          shape: { outline: Array<{ x: number; y: number }> };
          entrance: { edgeIndex: number; t: number };
        };
      };
    };
    const cw = JSON.parse(text) as J;
    cw.project.building.shape.outline.reverse();
    expect(() => parseProjectFile(JSON.stringify(cw))).toThrow(
      /project\.building\.shape\.outline：反時計回りの多角形ではありません/,
    );
    const edge = JSON.parse(text) as J;
    edge.project.building.entrance.edgeIndex = 6;
    expect(() => parseProjectFile(JSON.stringify(edge))).toThrow(
      /project\.building\.entrance\.edgeIndex：外形の辺の番号（0〜5）ではありません/,
    );
    const t = JSON.parse(text) as J;
    t.project.building.entrance.t = 1.5;
    expect(() => parseProjectFile(JSON.stringify(t))).toThrow(/project\.building\.entrance\.t/);
  });
});
