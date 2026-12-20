/**
 * 出力するファイルの名前（例：parking-layout_20261220-1530_plan1_1-200.pdf）。
 * 日時は端末の時刻。ASCII だけにする（端末やメールで文字化けしないように）。
 */

export const FILE_NAME_PREFIX = 'parking-layout';

const pad2 = (n: number): string => String(n).padStart(2, '0');

/** 日時の部分（YYYYMMDD-HHMM） */
export function fileStamp(at: Date): string {
  return (
    `${at.getFullYear()}${pad2(at.getMonth() + 1)}${pad2(at.getDate())}-` +
    `${pad2(at.getHours())}${pad2(at.getMinutes())}`
  );
}

export function exportFileName(at: Date, ext: string, parts: readonly string[] = []): string {
  return `${[FILE_NAME_PREFIX, fileStamp(at), ...parts].join('_')}.${ext}`;
}
