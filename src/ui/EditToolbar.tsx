/**
 * 地図の下の編集のツールバー（M5）：元に戻す・やり直す、区画の手動編集（削除・種類・ロック）。
 * スマートフォンでも押しやすいように、ボタンを大きめにする。複数の区画を選ぶときは「複数選択」をオンにして
 * タップする（パソコンでは Shift・Ctrl（⌘）を押しながらクリックしてもよい）。
 */

import type { StallKind } from '../domain/types';
import { hasEdits } from '../domain/project';
import { useProjectStore } from '../store/projectStore';
import { useUiStore } from '../store/uiStore';
import { useEffectivePlan } from './effectivePlans';
import {
  clearStallSelection,
  deleteSelectedStalls,
  lockSelected,
  resetEdits,
  setSelectedKind,
  unlockSelected,
} from './stallEditActions';

const KINDS: Array<[StallKind, string]> = [
  ['standard', '標準'],
  ['kei', '軽'],
  ['accessible', '車いす'],
];

export function EditToolbar() {
  const canUndo = useProjectStore((s) => s.canUndo);
  const canRedo = useProjectStore((s) => s.canRedo);
  const undo = useProjectStore((s) => s.undo);
  const redo = useProjectStore((s) => s.redo);
  const edits = useProjectStore((s) => s.project.edits);
  const site = useProjectStore((s) => s.project.site);
  const plan = useEffectivePlan();
  const showLayout = useUiStore((s) => s.showLayout);
  const selection = useUiStore((s) => s.selection);
  const multiSelect = useUiStore((s) => s.multiSelect);
  const setMultiSelect = useUiStore((s) => s.setMultiSelect);
  const drawMode = useUiStore((s) => s.drawMode);
  const placing = useUiStore((s) => s.placing);

  // 作図中・出入口を置いているあいだは、操作の説明（map-hint）を優先する
  if (drawMode === 'drawing' || placing !== 'none') return null;
  if (!site && !canUndo && !canRedo) return null;

  const editable = plan !== null && showLayout;
  const ids = selection?.kind === 'stalls' ? selection.ids : [];
  const stalls = plan?.stalls.filter((s) => ids.includes(s.id)) ?? [];
  const kinds = new Set(stalls.map((s) => s.kind));
  const common = kinds.size === 1 ? [...kinds][0] : undefined;
  const anyLocked = stalls.some((s) => s.locked);
  const anyUnlocked = stalls.some((s) => !s.locked);

  return (
    <div className="edit-toolbar" role="toolbar" aria-label="編集" data-testid="edit-toolbar">
      <button
        type="button"
        onClick={undo}
        disabled={!canUndo}
        title="元に戻す（Ctrl+Z）"
        aria-label="元に戻す"
      >
        ↶
      </button>
      <button
        type="button"
        onClick={redo}
        disabled={!canRedo}
        title="やり直す（Ctrl+Shift+Z）"
        aria-label="やり直す"
      >
        ↷
      </button>
      {editable && (
        <>
          <span className="sep" aria-hidden="true" />
          <button
            type="button"
            aria-pressed={multiSelect}
            className={multiSelect ? 'on' : ''}
            onClick={() => setMultiSelect(!multiSelect)}
            title="オンにすると、タップするたびに区画を選択に足す・外す"
          >
            複数選択
          </button>
          {stalls.length > 0 ? (
            <>
              <span className="count" data-testid="selected-count">
                {stalls.length} 台を選択
              </span>
              <button type="button" onClick={() => deleteSelectedStalls()} title="Delete キー">
                削除
              </button>
              <span className="kind-group" role="group" aria-label="区画の種類">
                {KINDS.map(([k, label]) => (
                  <button
                    key={k}
                    type="button"
                    aria-pressed={common === k}
                    className={common === k ? 'on' : ''}
                    onClick={() => setSelectedKind(k)}
                    title="種類を変えた区画は自動でロックします"
                  >
                    {label}
                  </button>
                ))}
              </span>
              {anyUnlocked && (
                <button type="button" onClick={lockSelected}>
                  ロック
                </button>
              )}
              {anyLocked && (
                <button type="button" onClick={unlockSelected}>
                  ロック解除
                </button>
              )}
              <button type="button" onClick={clearStallSelection} aria-label="選択を解除">
                ✕
              </button>
            </>
          ) : (
            <span className="hint">区画をタップして選択</span>
          )}
          {hasEdits(edits) && (
            <button
              type="button"
              onClick={resetEdits}
              title="ロックをすべて外し、削除した区画を戻します（元に戻せます）"
            >
              手動編集をリセット
            </button>
          )}
        </>
      )}
    </div>
  );
}
