import { frameIndexAt } from './parser.ts';
import type { Analysis, CauseRow, FrameStats, Profile, ResourceRow, Summary, TopRow } from './types.ts';

export const DEFAULT_THRESHOLD_MS = 5;
export const TOP_N = 20;

const US = 1000;

/**
 * Aggregate a parsed profile.
 *
 * Resource time is *exclusive of nested resource entries*: if resource A's tick
 * triggers an event handled by resource B, B's time is counted for B only.
 * Lua thread scopes etc. nested in a resource entry count for that resource.
 */
export function analyze(p: Profile, thresholdMs = DEFAULT_THRESHOLD_MS, topN = TOP_N): Analysis {
  const s = p.slices;
  const nRes = p.resources.length;
  const total = new Float64Array(nRes);
  const count = new Uint32Array(nRes);
  const maxCall = new Float64Array(nRes);
  const perTick: Map<number, number>[] = Array.from({ length: nRes }, () => new Map());
  const causes: Map<number, { total: number; count: number; max: number }>[] = Array.from({ length: nRes }, () => new Map());

  const topSelf = new Float64Array(p.strings.length);
  const topTotal = new Float64Array(p.strings.length);
  const topMax = new Float64Array(p.strings.length);
  const topCount = new Uint32Array(p.strings.length);
  const topRes = new Int32Array(p.strings.length).fill(-1);

  for (let i = 0; i < s.count; i++) {
    const nm = s.name[i];
    const d = s.dur[i];
    topSelf[nm] += s.self[i];
    topTotal[nm] += d;
    if (d > topMax[nm]) topMax[nm] = d;
    topCount[nm]++;
    if (topRes[nm] < 0) topRes[nm] = s.res[i];

    if (s.isEntry[i] && s.res[i] >= 0) {
      const r = s.res[i];
      const v = s.resSelf[i];
      total[r] += v;
      count[r]++;
      if (v > maxCall[r]) maxCall[r] = v;
      const f = frameIndexAt(p.frames, s.start[i]);
      const m = perTick[r];
      m.set(f, (m.get(f) ?? 0) + v);
      const cm = causes[r];
      const c = cm.get(s.cause[i]);
      if (c) {
        c.total += v;
        c.count++;
        if (v > c.max) c.max = v;
      } else cm.set(s.cause[i], { total: v, count: 1, max: v });
    }
  }

  const frames = p.frames;
  let wall = 0;
  for (let i = 0; i < frames.count; i++) wall += frames.interval[i];
  const frameCount = Math.max(1, frames.count);

  const rows: ResourceRow[] = [];
  const tickValues: Float64Array[] = [];
  for (let r = 0; r < nRes; r++) {
    const vals = Float64Array.from(perTick[r].values(), (v) => v / US);
    let maxTick = 0;
    for (const v of vals) if (v > maxTick) maxTick = v;
    const causeRows: CauseRow[] = [...causes[r].entries()]
      .map(([id, c]) => ({ name: p.strings[id] || '(unknown)', totalMs: c.total / US, count: c.count, maxMs: c.max / US }))
      .sort((a, b) => b.totalMs - a.totalMs);
    rows.push({
      name: p.resources[r],
      totalMs: total[r] / US,
      avgPerTickMs: total[r] / US / frameCount,
      maxTickMs: maxTick,
      maxCallMs: maxCall[r] / US,
      pctOfFrame: wall > 0 ? (total[r] / wall) * 100 : 0,
      count: count[r],
      ticksActive: vals.length,
      ticksOver: 0,
      causes: causeRows,
    });
    tickValues.push(vals);
  }
  // Order rows (and their tick arrays) by total time, descending.
  const order = rows.map((_, i) => i).sort((a, b) => rows[b].totalMs - rows[a].totalMs || rows[a].name.localeCompare(rows[b].name));
  const sortedRows = order.map((i) => rows[i]);
  const sortedTicks = order.map((i) => tickValues[i]);

  const top: TopRow[] = [];
  for (let id = 1; id < p.strings.length; id++) {
    if (!topCount[id]) continue;
    top.push({
      name: p.strings[id],
      resource: topRes[id] >= 0 ? p.resources[topRes[id]] : '',
      selfMs: topSelf[id] / US,
      totalMs: topTotal[id] / US,
      maxMs: topMax[id] / US,
      count: topCount[id],
    });
  }
  top.sort((a, b) => b.selfMs - a.selfMs || b.totalMs - a.totalMs);

  const frameTicks = Float64Array.from(frames.tick, (v) => v / US);
  const summary: Summary = {
    fileName: p.meta.fileName,
    flavor: p.meta.flavor,
    durationMs: p.meta.durationUs / US,
    eventCount: p.meta.rawEventCount,
    sliceCount: s.count,
    thresholdMs,
    frames: frameStats(frameTicks, wall / US, p.meta.realFrames, thresholdMs),
    resources: sortedRows,
    top: top.slice(0, topN),
  };
  const analysis: Analysis = { summary, tickValues: sortedTicks, frameTicks };
  return withThreshold(analysis, thresholdMs);
}

function frameStats(ticks: Float64Array, totalMs: number, realFrames: boolean, thresholdMs: number): FrameStats {
  const n = ticks.length;
  let sum = 0;
  let max = 0;
  for (const t of ticks) {
    sum += t;
    if (t > max) max = t;
  }
  const sorted = Float64Array.from(ticks).sort();
  const p95 = n ? sorted[Math.min(n - 1, Math.ceil(n * 0.95) - 1)] : 0;
  return {
    count: n,
    realFrames,
    totalMs,
    avgIntervalMs: n ? totalMs / n : 0,
    avgTickMs: n ? sum / n : 0,
    maxTickMs: max,
    p95TickMs: p95,
    ticksOver: countOver(ticks, thresholdMs),
  };
}

function countOver(vals: Float64Array, thr: number): number {
  let c = 0;
  for (const v of vals) if (v > thr) c++;
  return c;
}

/** Recompute the threshold-dependent columns (cheap; no re-parse). */
export function withThreshold(a: Analysis, thresholdMs: number): Analysis {
  const resources = a.summary.resources.map((r, i) => ({ ...r, ticksOver: countOver(a.tickValues[i], thresholdMs) }));
  return {
    ...a,
    summary: {
      ...a.summary,
      thresholdMs,
      resources,
      frames: { ...a.summary.frames, ticksOver: countOver(a.frameTicks, thresholdMs) },
    },
  };
}

/** A resource is flagged when any single tick of it exceeded the threshold. */
export const isOverThreshold = (r: Pick<ResourceRow, 'maxTickMs'>, thresholdMs: number) => r.maxTickMs > thresholdMs;
