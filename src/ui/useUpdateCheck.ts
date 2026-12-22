/**
 * 新しい版が公開されたら知らせる（DECISIONS U-1）。App で 1 回だけ使う。
 *
 * 公開中の index.html を、キャッシュを使わずに取り寄せて、本体のスクリプトの名前を比べる。
 * 確かめるのは、開いたとき・一定の間隔・画面に戻ったとき・探索の Worker が失敗したとき
 * （古い版のまま開いていると、公開し直しで消えた Worker のファイルを読めずに失敗するため）。
 * 開発サーバー（npm run dev）では確かめない。
 */

import { useEffect } from 'react';
import { create } from 'zustand';
import { UI } from '../config/ui';
import { entryScriptPath, isNewVersion } from './appVersion';
import { IS_GAS } from '../platform/target';

interface UpdateState {
  /** 見つけた新しい版（本体のスクリプトのパス）。なければ null */
  available: string | null;
  /** 「あとで」を押した版（同じ版では出し直さない） */
  dismissed: string | null;
  found: (v: string) => void;
  dismiss: () => void;
}

export const useUpdateStore = create<UpdateState>()((set) => ({
  available: null,
  dismissed: null,
  found: (v) => set({ available: v }),
  dismiss: () => set((s) => ({ dismissed: s.available })),
}));

let lastCheck = 0;
let checking = false;

function currentEntry(): string | null {
  if (typeof document === 'undefined') return null;
  return entryScriptPath(document.documentElement.outerHTML, document.baseURI);
}

/** 公開中の版を確かめる。通信できなければ何もしない */
export async function checkForUpdateNow(): Promise<void> {
  if (!import.meta.env.PROD || IS_GAS || checking || typeof fetch === 'undefined') return;
  checking = true;
  lastCheck = Date.now();
  try {
    const url = `${import.meta.env.BASE_URL}index.html?v=${Date.now()}`;
    const res = await fetch(url, { cache: 'no-store' });
    if (!res.ok) return;
    const published = entryScriptPath(await res.text(), new URL(url, document.baseURI).href);
    if (published !== null && isNewVersion(currentEntry(), published)) {
      useUpdateStore.getState().found(published);
    }
  } catch {
    // オフラインなど。次の確認に任せる
  } finally {
    checking = false;
  }
}

export function useUpdateCheck(): void {
  useEffect(() => {
    if (!import.meta.env.PROD || IS_GAS) return;
    void checkForUpdateNow();
    const timer = setInterval(() => void checkForUpdateNow(), UI.updateCheckIntervalMs);
    const onVisible = () => {
      if (
        document.visibilityState === 'visible' &&
        Date.now() - lastCheck >= UI.updateCheckMinGapMs
      ) {
        void checkForUpdateNow();
      }
    };
    document.addEventListener('visibilitychange', onVisible);
    return () => {
      clearInterval(timer);
      document.removeEventListener('visibilitychange', onVisible);
    };
  }, []);
}
