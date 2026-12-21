/**
 * 画面全体：左に地図、右にパネル（入力 → 案の比較 → 集計 → 設定 → 出力・保存）、下に免責表示。
 */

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

export function App() {
  useAutoSearch();
  useEditKeys();
  useUpdateCheck();
  return (
    <div className="app">
      <UpdateBanner />
      <main className="main">
        <MapView />
        <aside className="panel" aria-label="入力パネル">
          <header className="panel-header">
            <h1>駐車場レイアウト自動設計</h1>
          </header>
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
