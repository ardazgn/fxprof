import type { Summary } from './types.ts';

export type CompareStatus = 'both' | 'added' | 'removed';

export interface CompareRow {
  name: string;
  status: CompareStatus;
  /** average ms per tick in A / B (recordings may have different lengths, so per-tick is the fair unit) */
  aMs: number;
  bMs: number;
  deltaMs: number;
  /** (b - a) / a * 100; null when A is 0 (new resource) */
  deltaPct: number | null;
  aMaxTickMs: number;
  bMaxTickMs: number;
}

export interface CompareResult {
  rows: CompareRow[];
  totals: { aMs: number; bMs: number; deltaMs: number; deltaPct: number | null };
  frames: { aAvgTickMs: number; bAvgTickMs: number; deltaMs: number; deltaPct: number | null };
}

export const pctChange = (a: number, b: number): number | null => (a === 0 ? (b === 0 ? 0 : null) : ((b - a) / a) * 100);

/** Per-resource delta between two summaries (A = before, B = after). */
export function compareSummaries(a: Summary, b: Summary): CompareResult {
  const am = new Map(a.resources.map((r) => [r.name, r]));
  const bm = new Map(b.resources.map((r) => [r.name, r]));
  const names = new Set([...am.keys(), ...bm.keys()]);
  const rows: CompareRow[] = [];
  let aSum = 0;
  let bSum = 0;
  for (const name of names) {
    const ra = am.get(name);
    const rb = bm.get(name);
    const aMs = ra?.avgPerTickMs ?? 0;
    const bMs = rb?.avgPerTickMs ?? 0;
    aSum += aMs;
    bSum += bMs;
    rows.push({
      name,
      status: ra && rb ? 'both' : ra ? 'removed' : 'added',
      aMs,
      bMs,
      deltaMs: bMs - aMs,
      deltaPct: pctChange(aMs, bMs),
      aMaxTickMs: ra?.maxTickMs ?? 0,
      bMaxTickMs: rb?.maxTickMs ?? 0,
    });
  }
  rows.sort((x, y) => Math.abs(y.deltaMs) - Math.abs(x.deltaMs) || x.name.localeCompare(y.name));
  return {
    rows,
    totals: { aMs: aSum, bMs: bSum, deltaMs: bSum - aSum, deltaPct: pctChange(aSum, bSum) },
    frames: {
      aAvgTickMs: a.frames.avgTickMs,
      bAvgTickMs: b.frames.avgTickMs,
      deltaMs: b.frames.avgTickMs - a.frames.avgTickMs,
      deltaPct: pctChange(a.frames.avgTickMs, b.frames.avgTickMs),
    },
  };
}
