// ベンチマーク用：拡張子なしの相対 import（Vite と同じ書き方）を .ts に解決する。
// Node 22 の型の除去（type stripping）と組み合わせて、ビルドせずに src の TypeScript を動かす。
export async function resolve(specifier, context, next) {
  try {
    return await next(specifier, context);
  } catch (e) {
    if (
      (specifier.startsWith('.') || specifier.startsWith('/')) &&
      !/\.[cm]?[jt]s$/.test(specifier)
    ) {
      return next(`${specifier}.ts`, context);
    }
    throw e;
  }
}
