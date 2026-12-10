import { describe, expect, it } from 'vitest';
import { detectFlavor, extractEvents, FormatError, frameIndexAt, parseJsonText, parseTrace, decodeBytes } from '../src/lib/parser.ts';
import { generateChromeTrace, generateFiveMTrace } from '../src/lib/synth.ts';
import { gzipSync } from 'node:zlib';

/** Hand-written trace mirroring Profiler.cpp ConvertToJSON output for 2 ticks. */
const handTrace = {
  traceEvents: [
    { args: { name: 'Browser' }, cat: '__metadata', name: 'process_name', ph: 'M', pid: 1, tid: 1, ts: 0 },
    { args: { name: 'CrBrowserMain' }, cat: '__metadata', name: 'thread_name', ph: 'M', pid: 1, tid: 1, ts: 0 },
    { args: { name: 'CrRendererMain' }, cat: '__metadata', name: 'thread_name', ph: 'M', pid: 1, tid: 2, ts: 0 },
    { args: { data: { frameTreeNodeId: 1, frames: [{ frame: 'FADE', name: 'CitizenFX', processId: 1, url: 'https://cfx.re/' }], persistentIds: true } }, cat: 'disabled-by-default-devtools.timeline', name: 'TracingStartedInBrowser', ph: 'I', pid: 1, tid: 1, ts: 0 },
    // tick 1: 100..1100
    { args: { layerTreeId: null }, cat: 'disabled-by-default-devtools.timeline.frame', name: 'BeginFrame', ph: 'I', pid: 1, s: 't', tid: 1, ts: 100 },
    { cat: 'blink.user_timing', name: 'Resource Manager Tick', ph: 'B', pid: 1, tid: 2, ts: 100 },
    { cat: 'blink.user_timing', name: 'tick (alpha)', ph: 'B', pid: 1, tid: 2, ts: 110 },
    { cat: 'blink.user_timing', name: 'thread @alpha/client.lua[1..9]', ph: 'B', pid: 1, tid: 2, ts: 120 },
    // alpha triggers an event handled by beta: 200us of beta inside alpha
    { cat: 'blink.user_timing', name: 'event:ping (beta)', ph: 'B', pid: 1, tid: 2, ts: 200 },
    { cat: 'blink.user_timing', name: 'tick (beta)', ph: 'B', pid: 1, tid: 2, ts: 210 },
    { cat: 'blink.user_timing', name: 'tick (beta)', ph: 'E', pid: 1, tid: 2, ts: 390 },
    { cat: 'blink.user_timing', name: 'event:ping (beta)', ph: 'E', pid: 1, tid: 2, ts: 400 },
    { cat: 'blink.user_timing', name: 'thread @alpha/client.lua[1..9]', ph: 'E', pid: 1, tid: 2, ts: 600 },
    { cat: 'blink.user_timing', name: 'tick (alpha)', ph: 'E', pid: 1, tid: 2, ts: 610 },
    { cat: 'blink.user_timing', name: 'Resource Manager Tick', ph: 'E', pid: 1, tid: 2, ts: 1100 },
    { args: { frameId: 12, layerTreeId: null }, cat: 'disabled-by-default-devtools.timeline.frame', name: 'ActivateLayerTree', ph: 'I', pid: 1, s: 't', tid: 1, ts: 1100 },
    { args: { layerTreeId: null }, cat: 'disabled-by-default-devtools.timeline.frame', name: 'DrawFrame', ph: 'I', pid: 1, s: 't', tid: 1, ts: 1100 },
    { args: { snapshot: 'AAAA' }, cat: 'disabled-by-default-devtools.screenshot', id: 12, name: 'Screenshot', ph: 'O', pid: 1, tid: 1, ts: 1100 },
    // tick 2: 2100..2700
    { args: { layerTreeId: null }, cat: 'disabled-by-default-devtools.timeline.frame', name: 'BeginFrame', ph: 'I', pid: 1, s: 't', tid: 1, ts: 2100 },
    { cat: 'blink.user_timing', name: 'Resource Manager Tick', ph: 'B', pid: 1, tid: 2, ts: 2100 },
    { cat: 'blink.user_timing', name: 'tick (alpha)', ph: 'B', pid: 1, tid: 2, ts: 2110 },
    { cat: 'blink.user_timing', name: 'tick (alpha)', ph: 'E', pid: 1, tid: 2, ts: 2610 },
    { cat: 'blink.user_timing', name: 'Resource Manager Tick', ph: 'E', pid: 1, tid: 2, ts: 2700 },
    { args: { layerTreeId: null }, cat: 'disabled-by-default-devtools.timeline.frame', name: 'DrawFrame', ph: 'I', pid: 1, s: 't', tid: 1, ts: 2700 },
    // dangling final frame (recording stopped inside BeginTick)
    { args: { layerTreeId: null }, cat: 'disabled-by-default-devtools.timeline.frame', name: 'BeginFrame', ph: 'I', pid: 1, s: 't', tid: 1, ts: 3100 },
    { cat: 'blink.user_timing', name: 'Resource Manager Tick', ph: 'B', pid: 1, tid: 2, ts: 3100 },
  ],
};

describe('extractEvents', () => {
  it('accepts object form and array form', () => {
    expect(extractEvents({ traceEvents: [{ ph: 'X' }] })).toHaveLength(1);
    expect(extractEvents([{ ph: 'X' }, { ph: 'B' }])).toHaveLength(2);
  });
  it('rejects unknown shapes with helpful errors', () => {
    expect(() => extractEvents({ foo: 1 })).toThrow(FormatError);
    expect(() => extractEvents({ ticks: [], events: [], threads: [] })).toThrow(/saveJSON/);
    expect(() => extractEvents({ nodes: [], samples: [] })).toThrow(/cpuprofile/);
    expect(() => extractEvents(42)).toThrow(FormatError);
  });
});

describe('parseJsonText', () => {
  it('tolerates the unterminated JSON-array form', () => {
    expect(parseJsonText('[{"ph":"X","ts":1},')).toEqual([{ ph: 'X', ts: 1 }]);
  });
  it('throws FormatError on garbage', () => {
    expect(() => parseJsonText('{nope')).toThrow(FormatError);
    expect(() => parseJsonText(String.fromCharCode(0x83, 0xa5) + 'ticks')).toThrow(/saveJSON/);
  });
});

describe('decodeBytes', () => {
  it('reads plain and gzipped JSON, strips BOM', async () => {
    const text = JSON.stringify(handTrace);
    expect(await decodeBytes(new TextEncoder().encode('﻿' + text))).toBe(text);
    expect(await decodeBytes(new Uint8Array(gzipSync(text)))).toBe(text);
  });
});

describe('detectFlavor', () => {
  it('detects FiveM via TracingStartedInBrowser cfx.re frame', () => {
    expect(detectFlavor(handTrace.traceEvents)).toBe('fivem');
  });
  it('detects FiveM by entry names even without metadata', () => {
    const evs = handTrace.traceEvents.filter((e) => e.ph === 'B' && e.name !== 'Resource Manager Tick');
    expect(detectFlavor(evs)).toBe('fivem');
  });
  it('treats other traces as chrome', () => {
    expect(detectFlavor(generateChromeTrace(10).traceEvents)).toBe('chrome');
  });
});

describe('parseTrace (FiveM hand-written)', () => {
  const p = parseTrace(handTrace, { fileName: 'hand.json' });

  it('builds frames from BeginFrame/DrawFrame and drops the dangling last frame', () => {
    expect(p.meta.flavor).toBe('fivem');
    expect(p.frames.count).toBe(2);
    expect(Array.from(p.frames.tick)).toEqual([1000, 600]);
    expect(Array.from(p.frames.interval)).toEqual([2000, 1000]); // last full frame ends at the dangling BeginFrame
    expect(p.frames.start[0]).toBe(0); // relative to first event
  });

  it('pairs B/E into slices with depth', () => {
    const names = Array.from(p.slices.name, (n) => p.strings[n]);
    expect(names.filter((n) => n === 'tick (alpha)')).toHaveLength(2);
    const i = names.indexOf('thread @alpha/client.lua[1..9]');
    expect(p.slices.depth[i]).toBe(2);
    expect(p.slices.dur[i]).toBe(480);
    expect(p.lanes).toHaveLength(1);
    expect(p.lanes[0].name).toBe('CrRendererMain');
  });

  it('attributes nested resource time exclusively', () => {
    const names = Array.from(p.slices.name, (n) => p.strings[n]);
    const alpha1 = names.indexOf('tick (alpha)');
    expect(p.slices.dur[alpha1]).toBe(500);
    expect(p.slices.resSelf[alpha1]).toBe(300); // 500 - 200 of beta's event
    const outer = names.indexOf('event:ping (beta)');
    expect(p.slices.resSelf[outer]).toBe(20);
    const innerBeta = names.indexOf('tick (beta)');
    expect(p.strings[p.slices.cause[innerBeta]]).toBe('event:ping'); // re-entry keeps the event cause
  });

  it('closes the dangling B at the end of the recording', () => {
    const names = Array.from(p.slices.name, (n) => p.strings[n]);
    expect(names.filter((n) => n === 'Resource Manager Tick')).toHaveLength(3);
  });

  it('frameIndexAt finds the containing frame', () => {
    expect(frameIndexAt(p.frames, 0)).toBe(0);
    expect(frameIndexAt(p.frames, 1999)).toBe(0);
    expect(frameIndexAt(p.frames, 2000)).toBe(1);
    expect(frameIndexAt(p.frames, 99999)).toBe(1);
    expect(frameIndexAt(p.frames, -5)).toBe(0);
  });
});

describe('parseTrace (robustness)', () => {
  it('handles X events and unsorted input', () => {
    const evs = [
      { name: 'child', ph: 'X', ts: 20, dur: 10, pid: 1, tid: 1 },
      { name: 'parent', ph: 'X', ts: 10, dur: 50, pid: 1, tid: 1 },
      { name: 'sibling', ph: 'X', ts: 60, dur: 5, pid: 1, tid: 1 },
    ];
    const p = parseTrace(evs);
    expect(p.meta.flavor).toBe('chrome');
    const by = (n: string) => Array.from(p.slices.name, (x) => p.strings[x]).indexOf(n);
    expect(p.slices.depth[by('parent')]).toBe(0);
    expect(p.slices.depth[by('child')]).toBe(1);
    expect(p.slices.depth[by('sibling')]).toBe(0);
    expect(p.slices.self[by('parent')]).toBe(40);
    // chrome flavor: top-level slice names become the "resources"
    expect(p.resources.sort()).toEqual(['parent', 'sibling']);
    expect(p.frames.count).toBe(1);
    expect(p.meta.realFrames).toBe(false);
  });

  it('ignores stray E events and junk entries, with warnings', () => {
    const p = parseTrace([null, { ph: 'E', ts: 5, pid: 1, tid: 1 }, { ph: 'B', name: 'a', ts: 6, pid: 1, tid: 1 }, { ph: 'E', ts: 9, pid: 1, tid: 1 }, { ph: 'B', name: 'x' }]);
    expect(p.slices.count).toBe(1);
    expect(p.meta.warnings.join(' ')).toMatch(/without a matching begin/);
    expect(p.meta.warnings.join(' ')).toMatch(/malformed/);
  });

  it('handles an empty trace', () => {
    const p = parseTrace({ traceEvents: [] });
    expect(p.slices.count).toBe(0);
    expect(p.frames.count).toBe(1);
  });

  it('parses the synthetic FiveM generator output', () => {
    const { json, truth } = generateFiveMTrace({ frames: 50, seed: 3 });
    const p = parseTrace(JSON.parse(JSON.stringify(json)));
    expect(p.meta.flavor).toBe('fivem');
    expect(p.frames.count).toBe(truth.frames);
    expect(p.meta.warnings).toEqual([]);
  });
});
