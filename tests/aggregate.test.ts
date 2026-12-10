import { describe, expect, it } from 'vitest';
import { analyze, isOverThreshold, withThreshold } from '../src/lib/aggregate.ts';
import { parseTrace } from '../src/lib/parser.ts';
import { generateFiveMTrace } from '../src/lib/synth.ts';

describe('analyze', () => {
  const { json, truth } = generateFiveMTrace({ frames: 200, seed: 11 });
  const profile = parseTrace(json, { fileName: 'synth.json' });
  const a = analyze(profile, 5);
  const s = a.summary;

  it('matches the generator ground truth per resource (exclusive time)', () => {
    for (const [name, us] of Object.entries(truth.resourceUs)) {
      const row = s.resources.find((r) => r.name === name);
      if (us === 0) continue;
      expect(row, name).toBeDefined();
      expect(row!.totalMs).toBeCloseTo(us / 1000, 6);
    }
  });

  it('derives per-tick averages, max, percentages and counts', () => {
    expect(s.frames.count).toBe(200);
    for (const r of s.resources) {
      expect(r.avgPerTickMs).toBeCloseTo(r.totalMs / 200, 9);
      expect(r.maxTickMs).toBeGreaterThanOrEqual(r.maxCallMs - 1e-9);
      expect(r.ticksActive).toBeLessThanOrEqual(200);
      expect(r.pctOfFrame).toBeCloseTo((r.totalMs / s.frames.totalMs) * 100, 6);
    }
    const sumPct = s.resources.reduce((x, r) => x + r.pctOfFrame, 0);
    expect(sumPct).toBeLessThan(100);
  });

  it('sorts resources by total desc and flags spiky ones', () => {
    for (let i = 1; i < s.resources.length; i++) expect(s.resources[i - 1].totalMs).toBeGreaterThanOrEqual(s.resources[i].totalMs);
    const laggy = s.resources.find((r) => r.name === 'laggy_markers')!;
    expect(isOverThreshold(laggy, 5)).toBe(true);
    expect(laggy.ticksOver).toBeGreaterThan(0);
    const tiny = s.resources.find((r) => r.name === 'hardcap')!;
    expect(isOverThreshold(tiny, 5)).toBe(false);
  });

  it('breaks resource time down by cause', () => {
    const chat = s.resources.find((r) => r.name === 'chat')!;
    const names = chat.causes.map((c) => c.name);
    expect(names).toContain('tick');
    expect(names).toContain('event:chat:addMessage');
    const sum = chat.causes.reduce((x, c) => x + c.totalMs, 0);
    expect(sum).toBeCloseTo(chat.totalMs, 6);
  });

  it('produces a top-20 list sorted by self time', () => {
    expect(s.top.length).toBe(20);
    for (let i = 1; i < s.top.length; i++) expect(s.top[i - 1].selfMs).toBeGreaterThanOrEqual(s.top[i].selfMs);
    const t = s.top.find((x) => x.name.startsWith('thread @laggy_markers'));
    expect(t?.resource).toBe('laggy_markers');
  });

  it('recomputes threshold-dependent columns cheaply', () => {
    const strict = withThreshold(a, 0.5).summary;
    const lax = withThreshold(a, 1000).summary;
    expect(strict.frames.ticksOver).toBeGreaterThan(lax.frames.ticksOver);
    expect(lax.resources.every((r) => r.ticksOver === 0)).toBe(true);
    expect(strict.thresholdMs).toBe(0.5);
    expect(strict.resources.map((r) => r.totalMs)).toEqual(s.resources.map((r) => r.totalMs));
  });
});
