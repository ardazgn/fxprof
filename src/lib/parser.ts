import { Grow } from './grow.ts';
import type { Flavor, Frames, Lane, Profile, Slices, TraceEvent } from './types.ts';

/**
 * FiveM names resource entries `"<cause> (<resource>)"`, e.g. `tick (esx_basic)`
 * or `event:playerSpawned (spawnmanager)`. See docs/format.md.
 */
export const RESOURCE_ENTRY_RE = /^(.*) \(([^()]+)\)$/;
const FIVEM_ENTRY_RE = /^(tick|event:.*) \([^()]+\)$/;

export class FormatError extends Error {}

/** Turn file bytes into text, transparently gunzipping `.gz` payloads. */
export async function decodeBytes(bytes: Uint8Array): Promise<string> {
  if (bytes.length > 2 && bytes[0] === 0x1f && bytes[1] === 0x8b) {
    if (typeof DecompressionStream === 'undefined') throw new FormatError('This browser cannot decompress gzip files.');
    const stream = new Blob([bytes as BlobPart]).stream().pipeThrough(new DecompressionStream('gzip'));
    bytes = new Uint8Array(await new Response(stream).arrayBuffer());
  }
  // Strip UTF-8 BOM if present.
  let start = 0;
  if (bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf) start = 3;
  return new TextDecoder('utf-8').decode(start ? bytes.subarray(start) : bytes);
}

/**
 * JSON.parse with the leniency the Trace Event Format allows: the JSON-array
 * form may be missing its closing `]` (and have a trailing comma).
 */
export function parseJsonText(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch (err) {
    const t = text.trimEnd();
    if (t.trimStart().startsWith('[') && !t.endsWith(']')) {
      try {
        return JSON.parse(t.replace(/,\s*$/, '') + ']');
      } catch {
        /* fall through */
      }
    }
    const first = text.trimStart()[0];
    const hint =
      first !== '{' && first !== '['
        ? ' This does not look like JSON at all. `profiler save` writes a binary (msgpack) file; use `profiler saveJSON <file>.json` instead.'
        : '';
    throw new FormatError(`Not valid JSON: ${(err as Error).message}.${hint}`);
  }
}

/** Accepts `{traceEvents:[...]}` (FiveM's output) or the bare-array form. */
export function extractEvents(json: unknown): TraceEvent[] {
  if (Array.isArray(json)) return json as TraceEvent[];
  if (json && typeof json === 'object') {
    const te = (json as { traceEvents?: unknown }).traceEvents;
    if (Array.isArray(te)) return te as TraceEvent[];
    const o = json as Record<string, unknown>;
    if (Array.isArray(o.ticks) && Array.isArray(o.events) && Array.isArray(o.threads)) {
      throw new FormatError(
        'This looks like the msgpack-based recording structure, not a trace. Use `profiler saveJSON <file>.json` instead of `profiler save`.',
      );
    }
    if (Array.isArray(o.nodes) && Array.isArray(o.samples)) {
      throw new FormatError('This is a V8 .cpuprofile (sampling profile), not a trace-event file. fxprof reads `profiler saveJSON` output.');
    }
  }
  throw new FormatError('Unrecognised file: expected a Chrome trace (an object with "traceEvents" or an array of events).');
}

export function detectFlavor(events: TraceEvent[]): Flavor {
  let entryHits = 0;
  const n = Math.min(events.length, 200_000);
  for (let i = 0; i < n; i++) {
    const e = events[i];
    if (!e || typeof e !== 'object') continue;
    if (e.name === 'TracingStartedInBrowser') {
      const frames = (e.args?.data as { frames?: { url?: string; name?: string }[] } | undefined)?.frames;
      if (frames?.some((f) => (f.url ?? '').includes('cfx.re') || f.name === 'CitizenFX')) return 'fivem';
    }
    if (e.ph === 'B' || e.ph === 'X') {
      if (e.name === 'Resource Manager Tick') return 'fivem';
      if (typeof e.name === 'string' && FIVEM_ENTRY_RE.test(e.name) && ++entryHits >= 3) return 'fivem';
    }
  }
  return 'chrome';
}

const isInstant = (ph: string | undefined) => ph === 'I' || ph === 'i' || ph === 'R';

interface Open {
  name: number;
  start: number;
  /** NaN for B events (end unknown until E) */
  end: number;
  depth: number;
  childDur: number;
  nestedRes: number;
  res: number;
  isEntry: boolean;
  cause: number;
  /** cause of the nearest enclosing resource entry (incl. self) */
  entryCause: number;
}

export interface ParseOptions {
  fileName?: string;
}

/** Build the columnar profile model from parsed JSON. Pure; runs in a worker or in Node. */
export function parseTrace(json: unknown, opts: ParseOptions = {}): Profile {
  const events = extractEvents(json);
  const flavor = detectFlavor(events);
  const warnings: string[] = [];

  const strings: string[] = [''];
  const stringIds = new Map<string, number>([['', 0]]);
  const intern = (s: string) => {
    let id = stringIds.get(s);
    if (id === undefined) {
      id = strings.length;
      strings.push(s);
      stringIds.set(s, id);
    }
    return id;
  };
  const resources: string[] = [];
  const resIds = new Map<string, number>();
  const resId = (s: string) => {
    let id = resIds.get(s);
    if (id === undefined) {
      id = resources.length;
      resources.push(s);
      resIds.set(s, id);
    }
    return id;
  };

  // ---- pass 1: bucket duration events per thread, collect thread names & frame markers
  const threadNames = new Map<string, string>();
  const laneEvents = new Map<string, number[]>();
  const laneIds = new Map<string, { pid: number | string; tid: number | string }>();
  const beginFrames: number[] = [];
  const drawFrames: number[] = [];
  let minTs = Infinity;
  let maxTs = -Infinity;
  let skipped = 0;

  for (let i = 0; i < events.length; i++) {
    const e = events[i];
    if (!e || typeof e !== 'object') {
      skipped++;
      continue;
    }
    const ph = e.ph;
    if (ph === 'M') {
      if (e.name === 'thread_name' && e.args && typeof e.args.name === 'string') {
        threadNames.set(`${e.pid}:${e.tid}`, e.args.name);
      }
      continue;
    }
    const ts = e.ts;
    if (typeof ts !== 'number' || !Number.isFinite(ts)) {
      if (ph === 'B' || ph === 'E' || ph === 'X') skipped++;
      continue;
    }
    if (ph === 'B' || ph === 'E' || ph === 'X') {
      const key = `${e.pid}:${e.tid}`;
      let arr = laneEvents.get(key);
      if (!arr) {
        arr = [];
        laneEvents.set(key, arr);
        laneIds.set(key, { pid: e.pid ?? 0, tid: e.tid ?? 0 });
      }
      arr.push(i);
      if (ts < minTs) minTs = ts;
      const end = ph === 'X' ? ts + (typeof e.dur === 'number' && e.dur > 0 ? e.dur : 0) : ts;
      if (end > maxTs) maxTs = end;
    } else if (flavor === 'fivem' && isInstant(ph)) {
      if (e.name === 'BeginFrame') beginFrames.push(ts);
      else if (e.name === 'DrawFrame') drawFrames.push(ts);
      else continue;
      if (ts < minTs) minTs = ts;
      if (ts > maxTs) maxTs = ts;
    }
  }
  if (skipped) warnings.push(`${skipped} malformed event(s) were skipped.`);
  if (!Number.isFinite(minTs)) {
    minTs = 0;
    maxTs = 0;
  }
  const startUs = minTs;

  // ---- pass 2: build slices per lane
  const sStart = new Grow(Float64Array);
  const sDur = new Grow(Float64Array);
  const sSelf = new Grow(Float64Array);
  const sResSelf = new Grow(Float64Array);
  const sDepth = new Grow(Uint16Array);
  const sLane = new Grow(Uint16Array);
  const sName = new Grow(Uint32Array);
  const sRes = new Grow(Int32Array);
  const sEntry = new Grow(Uint8Array);
  const sCause = new Grow(Uint32Array);

  const laneKeys = [...laneEvents.keys()].sort((a, b) => {
    const A = laneIds.get(a)!;
    const B = laneIds.get(b)!;
    const pa = Number(A.pid), pb = Number(B.pid);
    if (pa !== pb) return (Number.isNaN(pa) ? 0 : pa) - (Number.isNaN(pb) ? 0 : pb) || String(A.pid).localeCompare(String(B.pid));
    const ta = Number(A.tid), tb = Number(B.tid);
    return (Number.isNaN(ta) ? 0 : ta) - (Number.isNaN(tb) ? 0 : tb) || String(A.tid).localeCompare(String(B.tid));
  });

  const lanes: Lane[] = [];
  let unmatchedEnds = 0;
  let unclosed = 0;
  const DEPTH_CAP = 65535;

  for (const key of laneKeys) {
    const idxs = laneEvents.get(key)!;
    // FiveM writes events in record order; only sort when needed (stable, keeps B/E order on ties).
    let sorted = true;
    for (let k = 1; k < idxs.length; k++) {
      if ((events[idxs[k]].ts as number) < (events[idxs[k - 1]].ts as number)) {
        sorted = false;
        break;
      }
    }
    if (!sorted) idxs.sort((a, b) => (events[a].ts as number) - (events[b].ts as number) || a - b);

    const laneIndex = lanes.length;
    const rows: number[][] = [];
    const stack: Open[] = [];

    const close = (o: Open, endTs: number) => {
      const dur = Math.max(0, endTs - o.start);
      const idx = sStart.push(o.start - startUs);
      sDur.push(dur);
      sSelf.push(Math.max(0, dur - o.childDur));
      sResSelf.push(Math.max(0, dur - o.nestedRes));
      const depth = Math.min(o.depth, DEPTH_CAP);
      sDepth.push(depth);
      sLane.push(laneIndex);
      sName.push(o.name);
      sRes.push(o.res);
      sEntry.push(o.isEntry ? 1 : 0);
      sCause.push(o.isEntry ? o.cause : 0);
      (rows[depth] ??= []).push(idx);
      const parent = stack[stack.length - 1];
      if (parent) {
        parent.childDur += dur;
        parent.nestedRes += o.isEntry ? dur : o.nestedRes;
      }
    };
    const popFinished = (ts: number) => {
      while (stack.length) {
        const top = stack[stack.length - 1];
        if (Number.isNaN(top.end) || top.end > ts) break;
        stack.pop();
        close(top, top.end);
      }
    };
    const open = (e: TraceEvent, ts: number, end: number) => {
      const name = typeof e.name === 'string' ? e.name : '(unnamed)';
      const parent = stack[stack.length - 1];
      let res = parent ? parent.res : -1;
      let isEntry = false;
      let cause = 0;
      let entryCause = parent ? parent.entryCause : 0;
      if (flavor === 'fivem') {
        const m = RESOURCE_ENTRY_RE.exec(name);
        if (m) {
          const r = resId(m[2]);
          isEntry = true;
          // A bare "tick" entry nested inside another entry of the same resource is the
          // resource being re-entered (e.g. to run an event handler): keep the outer cause.
          cause = m[1] === 'tick' && parent && parent.res === r && parent.entryCause ? parent.entryCause : intern(m[1]);
          res = r;
          entryCause = cause;
        }
      } else if (stack.length === 0) {
        isEntry = true;
        res = resId(name);
        cause = intern(name);
        entryCause = cause;
      }
      stack.push({ name: intern(name), start: ts, end, depth: stack.length, childDur: 0, nestedRes: 0, res, isEntry, cause, entryCause });
    };

    for (const i of idxs) {
      const e = events[i];
      const ts = e.ts as number;
      popFinished(ts);
      if (e.ph === 'B') {
        open(e, ts, NaN);
      } else if (e.ph === 'X') {
        open(e, ts, ts + (typeof e.dur === 'number' && e.dur > 0 ? e.dur : 0));
      } else {
        // 'E': close innermost open B (closing any X still open above it).
        while (stack.length && !Number.isNaN(stack[stack.length - 1].end)) {
          const x = stack.pop()!;
          close(x, Math.min(x.end, ts));
        }
        const top = stack.pop();
        if (top) close(top, ts);
        else unmatchedEnds++;
      }
    }
    // Unterminated slices: FiveM stops recording inside BeginTick, right after opening
    // "Resource Manager Tick", so the final frame always has one dangling B.
    while (stack.length) {
      const o = stack.pop()!;
      if (Number.isNaN(o.end)) unclosed++;
      close(o, Number.isNaN(o.end) ? maxTs : o.end);
    }

    const ids = laneIds.get(key)!;
    lanes.push({
      key,
      pid: ids.pid,
      tid: ids.tid,
      name: threadNames.get(key) ?? `Thread ${ids.tid}`,
      depthCount: rows.length,
      rows: Array.from({ length: rows.length }, (_, d) => Uint32Array.from(rows[d] ?? [])),
    });
  }
  if (unmatchedEnds) warnings.push(`${unmatchedEnds} end event(s) without a matching begin were ignored.`);
  if (unclosed > 1) warnings.push(`${unclosed} slice(s) were never closed; they were closed at the end of the recording.`);

  // ---- frames
  const frames = buildFrames(flavor, beginFrames, drawFrames, startUs, maxTs);
  if (flavor === 'fivem' && !frames.realFrames) warnings.push('No BeginFrame markers found; the whole recording is treated as one tick.');

  const slices: Slices = {
    count: sStart.len,
    start: sStart.done(),
    dur: sDur.done(),
    self: sSelf.done(),
    resSelf: sResSelf.done(),
    depth: sDepth.done(),
    lane: sLane.done(),
    name: sName.done(),
    res: sRes.done(),
    isEntry: sEntry.done(),
    cause: sCause.done(),
  };

  return {
    meta: {
      fileName: opts.fileName ?? 'profile.json',
      flavor,
      rawEventCount: events.length,
      startUs,
      durationUs: Math.max(0, maxTs - startUs),
      realFrames: frames.realFrames,
      warnings,
    },
    strings,
    resources,
    lanes,
    slices,
    frames: frames.frames,
  };
}

function buildFrames(
  flavor: Flavor,
  begins: number[],
  draws: number[],
  startUs: number,
  maxTs: number,
): { frames: Frames; realFrames: boolean } {
  if (flavor === 'fivem' && begins.length > 0) {
    begins.sort((a, b) => a - b);
    draws.sort((a, b) => a - b);
    const start: number[] = [];
    const interval: number[] = [];
    const tick: number[] = [];
    let d = 0;
    for (let i = 0; i < begins.length; i++) {
      const b = begins[i];
      const next = i + 1 < begins.length ? begins[i + 1] : Infinity;
      while (d < draws.length && draws[d] < b) d++;
      const hasDraw = d < draws.length && draws[d] <= next;
      if (!hasDraw && next === Infinity) break; // dangling final BeginFrame (recording stopped inside BeginTick)
      const t = hasDraw ? draws[d] - b : next - b;
      start.push(b - startUs);
      tick.push(t);
      interval.push(next === Infinity ? t : next - b);
    }
    if (start.length > 0) {
      return {
        realFrames: true,
        frames: { count: start.length, start: Float64Array.from(start), interval: Float64Array.from(interval), tick: Float64Array.from(tick) },
      };
    }
  }
  const total = Math.max(0, maxTs - startUs);
  return {
    realFrames: false,
    frames: { count: 1, start: Float64Array.of(0), interval: Float64Array.of(total), tick: Float64Array.of(total) },
  };
}

/** Index of the frame containing relative time `t` (clamped to valid frames). */
export function frameIndexAt(frames: Frames, t: number): number {
  const s = frames.start;
  let lo = 0;
  let hi = frames.count - 1;
  if (hi < 0) return -1;
  if (t < s[0]) return 0;
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1;
    if (s[mid] <= t) lo = mid;
    else hi = mid - 1;
  }
  return lo;
}

/** Collect the transferable buffers of a profile (for postMessage). */
export function profileTransferables(p: Profile): ArrayBuffer[] {
  const out: ArrayBuffer[] = [];
  const s = p.slices;
  for (const a of [s.start, s.dur, s.self, s.resSelf, s.depth, s.lane, s.name, s.res, s.isEntry, s.cause]) out.push(a.buffer as ArrayBuffer);
  for (const a of [p.frames.start, p.frames.interval, p.frames.tick]) out.push(a.buffer as ArrayBuffer);
  for (const l of p.lanes) for (const r of l.rows) out.push(r.buffer as ArrayBuffer);
  return out;
}
