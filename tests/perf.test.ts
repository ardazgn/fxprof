import { describe, expect, it } from 'vitest';
import { analyze } from '../src/lib/aggregate.ts';
import { parseJsonText, parseTrace } from '../src/lib/parser.ts';
import { generateFiveMTrace } from '../src/lib/synth.ts';

describe('large file performance', () => {
  it('parses + aggregates a ~50MB+ FiveM trace in a few seconds', () => {
    const { json } = generateFiveMTrace({ frames: 9000, seed: 99 });
    const text = JSON.stringify(json);
    const mb = text.length / 1024 / 1024;
    expect(mb).toBeGreaterThan(50);

    const t0 = performance.now();
    const parsed = parseJsonText(text);
    const t1 = performance.now();
    const profile = parseTrace(parsed);
    const t2 = performance.now();
    const a = analyze(profile, 5);
    const t3 = performance.now();

    console.log(
      `perf: ${mb.toFixed(1)} MB, ${profile.meta.rawEventCount} events, ${profile.slices.count} slices | ` +
        `JSON.parse ${(t1 - t0).toFixed(0)} ms, parseTrace ${(t2 - t1).toFixed(0)} ms, analyze ${(t3 - t2).toFixed(0)} ms`,
    );
    expect(a.summary.frames.count).toBe(9000);
    expect(t3 - t0).toBeLessThan(5000);
  });
});
