import { describe, expect, it } from 'vitest';
import { analyze } from '../src/lib/aggregate.ts';
import { parseTrace } from '../src/lib/parser.ts';
import { decodeShare, encodeShare, ShareError, shareParamFromHash } from '../src/lib/share.ts';
import { generateFiveMTrace } from '../src/lib/synth.ts';
import type { Summary } from '../src/lib/types.ts';

const make = (seed: number) => analyze(parseTrace(generateFiveMTrace({ frames: 120, seed }).json, { fileName: `run-${seed}.json` }), 5).summary;

function expectClose(a: Summary, b: Summary) {
  expect(b.fileName).toBe(a.fileName);
  expect(b.flavor).toBe(a.flavor);
  expect(b.frames.count).toBe(a.frames.count);
  expect(b.frames.avgTickMs).toBeCloseTo(a.frames.avgTickMs, 3);
  expect(b.resources.map((r) => r.name)).toEqual(a.resources.map((r) => r.name));
  a.resources.forEach((r, i) => {
    expect(b.resources[i].totalMs).toBeCloseTo(r.totalMs, 3);
    expect(b.resources[i].avgPerTickMs).toBeCloseTo(r.avgPerTickMs, 3);
    expect(b.resources[i].ticksOver).toBe(r.ticksOver);
    expect(b.resources[i].causes.map((c) => c.name)).toEqual(r.causes.slice(0, 5).map((c) => c.name));
  });
  expect(b.top.map((t) => t.name)).toEqual(a.top.map((t) => t.name));
}

describe('share encode/decode', () => {
  it('round-trips a single summary', async () => {
    const s = make(1);
    const enc = await encodeShare({ a: s });
    expect(enc).toMatch(/^[A-Za-z0-9_-]+$/);
    expect(enc.length).toBeLessThan(8000); // fits comfortably in a URL
    const dec = await decodeShare(enc);
    expectClose(s, dec.a);
    expect(dec.b).toBeUndefined();
  });

  it('round-trips a compare payload', async () => {
    const a = make(1);
    const b = make(2);
    const dec = await decodeShare(await encodeShare({ a, b }));
    expectClose(a, dec.a);
    expectClose(b, dec.b!);
  });

  it('handles unicode resource names', async () => {
    const s = make(3);
    s.resources[0].name = 'çay_ğüş-資源';
    const dec = await decodeShare(await encodeShare({ a: s }));
    expect(dec.a.resources[0].name).toBe('çay_ğüş-資源');
  });

  it('rejects corrupted links', async () => {
    await expect(decodeShare('!!!')).rejects.toBeInstanceOf(ShareError);
    await expect(decodeShare('AAAAAAAAAA')).rejects.toBeInstanceOf(ShareError);
  });

  it('reads the hash parameter', () => {
    expect(shareParamFromHash('#s=abc_-')).toBe('abc_-');
    expect(shareParamFromHash('#other=1')).toBeNull();
  });
});
