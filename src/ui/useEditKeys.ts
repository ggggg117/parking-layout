/**
 * キーボードの操作（仕様 8）：Ctrl+Z で元に戻す、Ctrl+Shift+Z（または Ctrl+Y）でやり直す。
 * macOS では Ctrl の代わりに ⌘。入力欄にフォーカスがあるときは、入力欄の操作に任せる。
 * 区画を選んでいるときは、Delete・Backspace キーで削除する（M5 の手動編集）。
 * 図面の取り込みの途中（ダイアログ・位置合わせ）は、プロジェクトを変えないよう何もしない（M7-3）。
 */

import { useEffect } from 'react';
import { useImportStore } from '../store/importStore';
import { useProjectStore } from '../store/projectStore';
import { deleteSelectedStalls } from './stallEditActions';

function isTextInput(t: EventTarget | null): boolean {
  if (!(t instanceof HTMLElement)) return false;
  const tag = t.tagName;
  return tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || t.isContentEditable;
}

export function useEditKeys(): void {
  useEffect(() => {
    const onKey = (e: KeyboardEvent): void => {
      if (isTextInput(e.target)) return;
      if (useImportStore.getState().session) return;
      const mod = e.ctrlKey || e.metaKey;
      const k = e.key.toLowerCase();
      if (mod && k === 'z') {
        e.preventDefault();
        if (e.shiftKey) useProjectStore.getState().redo();
        else useProjectStore.getState().undo();
        return;
      }
      if (mod && k === 'y') {
        e.preventDefault();
        useProjectStore.getState().redo();
        return;
      }
      if (!mod && (e.key === 'Delete' || e.key === 'Backspace')) {
        if (deleteSelectedStalls()) e.preventDefault();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);
}
