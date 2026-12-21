/**
 * 画面全体：左に地図、右にパネル（入力 → 案の比較 → 集計 → 設定 → 出力・保存）、下に免責表示。
 */

import { useEffect, useRef } from 'react';
import { MapView } from './MapView';
import { SitePanel } from './SitePanel';
import { InputPanels } from './InputPanels';
import { PlansPanel, SummaryPanel } from './PlansPanel';
import { SettingsPanel } from './SettingsPanel';
import { ExportPanel } from './ExportPanel';
import { useAutoSearch } from './useAutoSearch';
import { useEditKeys } from './useEditKeys';
import { Disclaimer } from './Disclaimer';
import { UpdateBanner } from './UpdateBanner';
import { useUpdateCheck } from './useUpdateCheck';
import { ImportDialog } from './ImportDialog';
import { useUiStore } from '../store/uiStore';

export function App() {
  useAutoSearch();
  useEditKeys();
  useUpdateCheck();
  // 図面の位置合わせのあいだは、入力パネルを操作できないようにする（M7-3）。
  // inert は React 18 の属性にないので、要素に直接つける
  const aligning = useUiStore((s) => s.placing === 'align');
  const panelRef = useRef<HTMLElement>(null);
  useEffect(() => {
    if (panelRef.current) panelRef.current.inert = aligning;
  }, [aligning]);
  return (
    <div className="app">
      <UpdateBanner />
      <main className="main">
        <MapView />
        <aside
          ref={panelRef}
          className={aligning ? 'panel locked' : 'panel'}
          aria-label="入力パネル"
          data-testid="side-panel"
        >
          <header className="panel-header">
            <h1>駐車場レイアウト自動設計</h1>
          </header>
          {aligning && (
            <p className="panel-lock-note small" role="status">
              図面の位置合わせ中です。地図の下の「確定」か「やめる」で終えてください。
            </p>
          )}
          <SitePanel />
          <InputPanels />
          <PlansPanel />
          <SummaryPanel />
          <SettingsPanel />
          <ExportPanel />
        </aside>
      </main>
      <Disclaimer />
      <ImportDialog />
    </div>
  );
}
