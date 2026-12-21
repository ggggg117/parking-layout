/**
 * テストで小さな DXF を組み立てる道具。要素はグループコードと値の組の列で書く。
 */

export type Pairs = Array<[number, string | number]>;

export interface DxfSpec {
  header?: Pairs;
  layers?: Array<{ name: string; color?: number; flags?: number }>;
  blocks?: Array<{ name: string; base?: [number, number]; flags?: number; entities: Pairs[] }>;
  entities: Pairs[];
}

export function dxfText(spec: DxfSpec, newline = '\n'): string {
  const out: Pairs = [];
  out.push([0, 'SECTION'], [2, 'HEADER'], ...(spec.header ?? []), [0, 'ENDSEC']);
  out.push([0, 'SECTION'], [2, 'TABLES'], [0, 'TABLE'], [2, 'LAYER']);
  for (const l of spec.layers ?? []) {
    out.push([0, 'LAYER'], [2, l.name], [70, l.flags ?? 0], [62, l.color ?? 7]);
  }
  out.push([0, 'ENDTAB'], [0, 'ENDSEC']);
  out.push([0, 'SECTION'], [2, 'BLOCKS']);
  for (const b of spec.blocks ?? []) {
    out.push([0, 'BLOCK'], [8, '0'], [2, b.name], [70, b.flags ?? 0]);
    out.push([10, b.base?.[0] ?? 0], [20, b.base?.[1] ?? 0], [30, 0]);
    for (const e of b.entities) out.push(...e);
    out.push([0, 'ENDBLK']);
  }
  out.push([0, 'ENDSEC'], [0, 'SECTION'], [2, 'ENTITIES']);
  for (const e of spec.entities) out.push(...e);
  out.push([0, 'ENDSEC'], [0, 'EOF']);
  return out.map(([c, v]) => `${String(c).padStart(3)}${newline}${v}`).join(newline) + newline;
}

export function bytesOf(text: string): Uint8Array {
  return new TextEncoder().encode(text);
}

export function line(layer: string, a: [number, number], b: [number, number]): Pairs {
  return [
    [0, 'LINE'],
    [8, layer],
    [10, a[0]],
    [20, a[1]],
    [11, b[0]],
    [21, b[1]],
  ];
}

export function lwpolyline(
  layer: string,
  pts: Array<[number, number]>,
  closed: boolean,
  bulges: number[] = [],
  extra: Pairs = [],
): Pairs {
  const e: Pairs = [
    [0, 'LWPOLYLINE'],
    [8, layer],
    ...extra,
    [90, pts.length],
    [70, closed ? 1 : 0],
  ];
  pts.forEach((p, i) => {
    e.push([10, p[0]], [20, p[1]]);
    const b = bulges[i];
    if (b) e.push([42, b]);
  });
  return e;
}

export function insert(
  layer: string,
  name: string,
  at: [number, number],
  opts: { sx?: number; sy?: number; rot?: number; extra?: Pairs } = {},
): Pairs {
  return [
    [0, 'INSERT'],
    [8, layer],
    [2, name],
    [10, at[0]],
    [20, at[1]],
    [41, opts.sx ?? 1],
    [42, opts.sy ?? 1],
    [50, opts.rot ?? 0],
    ...(opts.extra ?? []),
  ];
}

export function rect(x0: number, y0: number, x1: number, y1: number): Array<[number, number]> {
  return [
    [x0, y0],
    [x1, y0],
    [x1, y1],
    [x0, y1],
  ];
}
