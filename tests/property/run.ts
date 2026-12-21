/**
 * プロパティベーステストの実行（fast-check 5）。
 *
 * - fast-check 5 の fc.assert は Promise を返すので、必ず await する。await しないと、性質が成り立たない
 *   ときにテストは「合格」のまま終わり、失敗は未処理の拒否（Unhandled Rejection）としてだけ報告される。
 * - 乱数の種は実行ごとに変える。失敗したときは、種・反例の経路と、同じ反例を再現するコマンドを
 *   エラーのメッセージの先頭に出す（CI のログからそのまま再現できる）。
 * - 環境変数：PROP_SEED（乱数の種）、PROP_PATH（反例の経路。PROP_SEED と一緒に使うと、縮めた反例から
 *   すぐに始める）。回数の PROP_RUNS は、各テストが numRuns を決めるときに読む。
 */

import { relative } from 'node:path';
import * as fc from 'fast-check';
import { expect } from 'vitest';

function randomSeed(): number {
  return (Date.now() ^ Math.floor(Math.random() * 0x100000000)) | 0;
}

/** 失敗したときのメッセージ（先頭に種と再現のコマンド） */
export function reproduceMessage(seed: number, failure: string): string {
  const path = /path: "([^"]*)"/.exec(failure)?.[1];
  const state = expect.getState();
  const file = state.testPath ? relative(process.cwd(), state.testPath) : '';
  const name = (state.currentTestName ?? '').split(' > ').pop() ?? '';
  const env = `PROP_SEED=${seed}${path !== undefined ? ` PROP_PATH="${path}"` : ''}`;
  return (
    `プロパティテストが失敗しました（乱数の種 ${seed}）。\n` +
    `再現：${env} npx vitest run ${file} -t "${name}"\n\n${failure}`
  );
}

export async function checkProperty<Ts>(
  property: fc.Property<Ts>,
  params: { numRuns: number },
): Promise<void> {
  const seed =
    process.env.PROP_SEED !== undefined && process.env.PROP_SEED !== ''
      ? Number(process.env.PROP_SEED)
      : randomSeed();
  const path = process.env.PROP_PATH;
  try {
    await fc.assert(property, {
      numRuns: params.numRuns,
      seed,
      ...(path !== undefined && path !== '' ? { path } : {}),
    });
  } catch (e) {
    const failure = e instanceof Error ? e.message : String(e);
    throw new Error(reproduceMessage(seed, failure), { cause: e });
  }
}
