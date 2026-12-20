/**
 * 画面全体：左に地図、右にパネル（入力 → 案の比較 → 集計 → 出力）、下に免責表示。
 * M3 までに「1. 敷地」「2. 建物・出入口・除外エリア」「3. 配置と集計」（1 つの候補）を実装している。
 */

import { MapView } from './MapView';
import { SitePanel } from './SitePanel';
import { InputPanels } from './InputPanels';
import { LayoutPanel } from './LayoutPanel';
import { Disclaimer } from './Disclaimer';

export function App() {
  return (
    <div className="app">
      <main className="main">
        <MapView />
        <aside className="panel" aria-label="入力パネル">
          <header className="panel-header">
            <h1>駐車場レイアウト自動設計</h1>
          </header>
          <SitePanel />
          <InputPanels />
          <LayoutPanel />
          <section className="panel-section placeholder" aria-label="今後のマイルストーン">
            <h2>4. 出力</h2>
            <p className="muted small">M5 で実装します。</p>
          </section>
        </aside>
      </main>
      <Disclaimer />
    </div>
  );
}
