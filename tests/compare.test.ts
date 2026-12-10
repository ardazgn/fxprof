import { describe, expect, it } from 'vitest';
import { compareSummaries, pctChange } from '../src/lib/compare.ts';
import type { ResourceRow, Summary } from '../src/lib/types.ts';

const row = (name: string, avg: number): ResourceRow => ({
  name, totalMs: avg * 100, avgPerTickMs: avg, maxTickMs: avg * 2, maxCallMs: avg, pctOfFrame: 1, count: 100, ticksActive: 100, ticksOver: 0, causes: [],
});
const summary = (rows: ResourceRow[], avgTick: number): Summary => ({
  fileName: 'x', flavor: 'fivem', durationMs: 1, eventCount: 1, sliceCount: 1, thresholdMs: 5,
  frames: { count: 100, realFrames: true, totalMs: 1000, avgIntervalMs: 10, avgTickMs: avgTick, maxTickMs: 1, p95TickMs: 1, ticksOver: 0 },
  resources: rows, top: [],
});

describe('compareSummaries', () => {
  const a = summary([row('hud', 2), row('same', 1), row('gone', 0.5)], 4);
  const b = summary([row('hud', 0.5), row('same', 1), row('new', 0.25)], 2);
  const c = compareSummaries(a, b);

  it('computes delta ms and % per resource', () => {
    const hud = c.rows.find((r) => r.name === 'hud')!;
    expect(hud.deltaMs).toBeCloseTo(-1.5);
    expect(hud.deltaPct).toBeCloseTo(-75);
    expect(hud.status).toBe('both');
    expect(c.rows.find((r) => r.name === 'same')!.deltaPct).toBe(0);
  });

  it('marks added/removed resources', () => {
    expect(c.rows.find((r) => r.name === 'gone')!.status).toBe('removed');
    const n = c.rows.find((r) => r.name === 'new')!;
    expect(n.status).toBe('added');
    expect(n.deltaPct).toBeNull();
  });

  it('sorts by absolute delta and totals up', () => {
    expect(c.rows[0].name).toBe('hud');
    expect(c.totals.aMs).toBeCloseTo(3.5);
    expect(c.totals.bMs).toBeCloseTo(1.75);
    expect(c.totals.deltaPct).toBeCloseTo(-50);
    expect(c.frames.deltaPct).toBeCloseTo(-50);
  });

  it('pctChange edge cases', () => {
    expect(pctChange(0, 0)).toBe(0);
    expect(pctChange(0, 1)).toBeNull();
    expect(pctChange(2, 3)).toBeCloseTo(50);
  });
});
