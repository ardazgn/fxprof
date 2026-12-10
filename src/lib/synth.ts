/**
 * Synthetic FiveM profiler traces for tests and the bundled sample.
 *
 * Mirrors `ConvertToJSON` in citizenfx/fivem
 * code/components/citizen-scripting-core/src/Profiler.cpp (see docs/format.md):
 *  - metadata (process "Browser", threads CrBrowserMain=1 / CrRendererMain=2)
 *  - TracingStartedInBrowser with frame url https://cfx.re/
 *  - per tick: BeginFrame (I, tid 1) ... B/E "Resource Manager Tick" (tid 2)
 *    containing B/E "tick (<res>)" and "event:<name> (<res>)" entries (tid 2),
 *    then ActivateLayerTree, DrawFrame, Screenshot (tid 1)
 *  - the recording stops inside BeginTick, so the last frame is a dangling
 *    BeginFrame + unterminated B "Resource Manager Tick".
 * Object keys are emitted alphabetically, as nlohmann::json (std::map) does.
 *
 * This module has no imports so it can be run directly by Node (type stripping).
 */

export interface SynthResource {
  name: string;
  /** mean tick cost in ms */
  tickMs: number;
  /** probability per tick that this resource runs */
  tickChance?: number;
  /** probability per tick of a spike of `spikeMs` */
  spikeChance?: number;
  spikeMs?: number;
  /** Lua thread scopes nested in the tick (assumed naming, see docs/format.md) */
  threads?: string[];
  /** events this resource handles: [eventName, chance per tick, ms] */
  events?: [string, number, number][];
}

export interface SynthOptions {
  frames: number;
  seed?: number;
  resources?: SynthResource[];
  /** wall-clock frame interval in ms (client ~16.7, server varies) */
  frameIntervalMs?: number;
  /** add the client-only base64 screenshot payload length (bytes) per frame; 0 = server placeholder */
  screenshotBytes?: number;
}

export const DEFAULT_RESOURCES: SynthResource[] = [
  { name: 'sessionmanager', tickMs: 0.02, tickChance: 0.3 },
  { name: 'spawnmanager', tickMs: 0.05, events: [['playerSpawned', 0.01, 0.2]] },
  { name: 'mapmanager', tickMs: 0.03 },
  { name: 'chat', tickMs: 0.08, events: [['chat:addMessage', 0.05, 0.15]] },
  { name: 'hardcap', tickMs: 0.01, tickChance: 0.5 },
  { name: 'baseevents', tickMs: 0.12, threads: ['client.lua[5..42]'] },
  { name: 'oxmysql', tickMs: 0.15, events: [['oxmysql:query', 0.2, 0.6]] },
  { name: 'es_extended', tickMs: 0.3, threads: ['client/main.lua[120..188]', 'client/functions.lua[40..77]'], events: [['esx:playerLoaded', 0.01, 1.5]] },
  { name: 'esx_basicneeds', tickMs: 0.25, threads: ['client/main.lua[10..30]'] },
  { name: 'esx_status', tickMs: 0.18, threads: ['client/main.lua[60..95]'] },
  { name: 'vehicle_keys', tickMs: 0.3, threads: ['client.lua[200..260]'] },
  { name: 'pma-voice', tickMs: 0.25, threads: ['client/init/main.lua[1..80]'] },
  { name: 'ox_lib', tickMs: 0.15 },
  { name: 'ox_target', tickMs: 0.35, threads: ['client/main.lua[300..410]'] },
  { name: 'qb-hud', tickMs: 0.5, spikeChance: 0.04, spikeMs: 5, threads: ['client.lua[29..34]', 'client.lua[90..140]'] },
  { name: 'laggy_markers', tickMs: 0.9, spikeChance: 0.1, spikeMs: 6.5, threads: ['client/markers.lua[12..64]'] },
  { name: 'weather_sync', tickMs: 0.05, tickChance: 0.2, events: [['weather:sync', 0.02, 0.3]] },
  { name: 'loadingscreen', tickMs: 0.01, tickChance: 0.05 },
];

function mulberry32(seed: number) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** 1x1 JPEG placeholder FiveM writes on the server (no screenshots). */
export const PLACEHOLDER_JPEG =
  '/9j/4AAQSkZJRgABAQAAAQABAAD/2wBDAAMCAgICAgMCAgIDAwMDBAYEBAQEBAgGBgUGCQgKCgkICQkKDA8MCgsOCwkJDRENDg8QEBEQCgwSExIQEw8QEBD/2wBDAQMDAwQDBAgEBAgQCwkLEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBD/wAARCAABAAEDASIAAhEBAxEB/8QAFQABAQAAAAAAAAAAAAAAAAAAAAj/xAAUEAEAAAAAAAAAAAAAAAAAAAAA/8QAFQEBAQAAAAAAAAAAAAAAAAAABwn/xAAUEQEAAAAAAAAAAAAAAAAAAAAA/9oADAMBAAIRAxEAPwCdAAYqm//Z';

type Obj = Record<string, unknown>;

export interface SynthTruth {
  /** exact exclusive µs per resource that the generator emitted */
  resourceUs: Record<string, number>;
  frames: number;
}

export function generateFiveMTrace(opts: SynthOptions): { json: { traceEvents: Obj[] }; truth: SynthTruth } {
  const rand = mulberry32(opts.seed ?? 1);
  const resources = opts.resources ?? DEFAULT_RESOURCES;
  const intervalUs = Math.round((opts.frameIntervalMs ?? 16.7) * 1000);
  const shot = opts.screenshotBytes ? 'A'.repeat(opts.screenshotBytes) : '';
  const ev: Obj[] = [];
  const truth: SynthTruth = { resourceUs: {}, frames: 0 };
  for (const r of resources) truth.resourceUs[r.name] = 0;

  const meta = (name: string, tid: number, value: string) =>
    ev.push({ args: { name: value }, cat: '__metadata', name, ph: 'M', pid: 1, tid, ts: 0 });
  meta('process_name', 1, 'Browser');
  meta('thread_name', 1, 'CrBrowserMain');
  meta('thread_name', 2, 'CrRendererMain');
  ev.push({
    args: { data: { frameTreeNodeId: 1, frames: [{ frame: 'FADE', name: 'CitizenFX', processId: 1, url: 'https://cfx.re/' }], persistentIds: true } },
    cat: 'disabled-by-default-devtools.timeline',
    name: 'TracingStartedInBrowser',
    ph: 'I',
    pid: 1,
    tid: 1,
    ts: 0,
  });

  // `frameNum` in the converter increments once per recorded event, not per frame (quirk kept on purpose).
  let frameNum = 0;
  const B = (name: string, ts: number) => {
    ev.push({ cat: 'blink.user_timing', name, ph: 'B', pid: 1, tid: 2, ts });
    frameNum++;
  };
  const E = (name: string, ts: number) => {
    ev.push({ cat: 'blink.user_timing', name, ph: 'E', pid: 1, tid: 2, ts });
    frameNum++;
  };
  const us = (ms: number) => Math.max(1, Math.round(ms * 1000));
  const jitter = (ms: number) => ms * (0.5 + rand());

  let t = 120 + Math.floor(rand() * 400);
  for (let f = 0; f < opts.frames; f++) {
    const frameStart = t;
    ev.push({ args: { layerTreeId: null }, cat: 'disabled-by-default-devtools.timeline.frame', name: 'BeginFrame', ph: 'I', pid: 1, s: 't', tid: 1, ts: t });
    frameNum++;
    t += 1;
    B('Resource Manager Tick', t);
    t += 2;
    for (const r of resources) {
      // events first (they arrive between ticks in reality too; order here is arbitrary)
      for (const [evName, chance, ms] of r.events ?? []) {
        if (rand() >= chance) continue;
        const outer = `event:${evName} (${r.name})`;
        const inner = `tick (${r.name})`; // handler re-enters the resource (OnEnter)
        B(outer, t);
        t += 2;
        B(inner, t);
        const d = us(jitter(ms));
        t += d;
        E(inner, t);
        t += 1;
        E(outer, t);
        truth.resourceUs[r.name] += d + 3; // outer exclusive (2+1) + inner
        t += 1;
      }
      if (rand() >= (r.tickChance ?? 1)) continue;
      const name = `tick (${r.name})`;
      const start = t;
      B(name, t);
      t += 1;
      let cost = us(jitter(r.tickMs));
      if (r.spikeChance && rand() < r.spikeChance) cost += us(r.spikeMs ?? 0);
      const threads = r.threads ?? [];
      if (threads.length) {
        const per = Math.max(1, Math.floor(cost / threads.length));
        for (const th of threads) {
          const label = `thread @${r.name}/${th}`;
          B(label, t);
          t += per;
          E(label, t);
        }
      } else {
        t += cost;
      }
      t += 1;
      E(name, t);
      truth.resourceUs[r.name] += t - start;
      t += 1;
    }
    E('Resource Manager Tick', t);
    t += 1;
    const end = t;
    ev.push({ args: { frameId: frameNum, layerTreeId: null }, cat: 'disabled-by-default-devtools.timeline.frame', name: 'ActivateLayerTree', ph: 'I', pid: 1, s: 't', tid: 1, ts: end });
    ev.push({ args: { layerTreeId: null }, cat: 'disabled-by-default-devtools.timeline.frame', name: 'DrawFrame', ph: 'I', pid: 1, s: 't', tid: 1, ts: end });
    ev.push({ args: { snapshot: shot || PLACEHOLDER_JPEG }, cat: 'disabled-by-default-devtools.screenshot', id: frameNum, name: 'Screenshot', ph: 'O', pid: 1, tid: 1, ts: end });
    frameNum += 2;
    truth.frames++;
    t = Math.max(frameStart + intervalUs + Math.round((rand() - 0.5) * 2000), end + 50);
  }
  // Recording stops inside BeginTick, right after EnterScope("Resource Manager Tick").
  ev.push({ args: { layerTreeId: null }, cat: 'disabled-by-default-devtools.timeline.frame', name: 'BeginFrame', ph: 'I', pid: 1, s: 't', tid: 1, ts: t });
  B('Resource Manager Tick', t + 1);
  return { json: { traceEvents: ev }, truth };
}

/** A generic (non-FiveM) Chrome trace using complete ('X') events. */
export function generateChromeTrace(n: number, seed = 7): { traceEvents: Obj[] } {
  const rand = mulberry32(seed);
  const ev: Obj[] = [{ name: 'thread_name', ph: 'M', pid: 9, tid: 3, args: { name: 'Worker' } }];
  let t = 1_000_000_000;
  for (let i = 0; i < n; i++) {
    const d = 100 + Math.floor(rand() * 900);
    ev.push({ name: i % 3 ? 'Layout' : 'RunTask', cat: 'devtools', ph: 'X', ts: t, dur: d, pid: 9, tid: 3 });
    ev.push({ name: 'FunctionCall', cat: 'devtools', ph: 'X', ts: t + 10, dur: Math.floor(d / 2), pid: 9, tid: 3 });
    t += d + 50;
  }
  return { traceEvents: ev };
}
