/** A raw Chrome trace event, as far as fxprof cares about it. */
export interface TraceEvent {
  name?: string;
  cat?: string;
  ph?: string;
  ts?: number;
  dur?: number;
  pid?: number | string;
  tid?: number | string;
  s?: string;
  id?: number | string;
  args?: Record<string, unknown>;
}

/** 'fivem' = produced by FiveM/FXServer `profiler saveJSON` / `profiler view`; 'chrome' = any other trace-event file. */
export type Flavor = 'fivem' | 'chrome';

export interface Lane {
  key: string;
  pid: number | string;
  tid: number | string;
  name: string;
  /** Number of depth rows used by slices on this lane. */
  depthCount: number;
  /** Per depth: slice indices in ascending start order. */
  rows: Uint32Array[];
}

/**
 * Columnar slice storage (one entry per B/E pair or X event).
 * Times are microseconds relative to the profile start (`meta.startUs`).
 */
export interface Slices {
  count: number;
  start: Float64Array;
  dur: Float64Array;
  /** dur minus the duration of direct children. */
  self: Float64Array;
  /** dur minus time spent in nested resource entries (other resource frames). Only meaningful for resource entries. */
  resSelf: Float64Array;
  depth: Uint16Array;
  lane: Uint16Array;
  /** index into `strings` */
  name: Uint32Array;
  /** index into `resources`, -1 if not attributed */
  res: Int32Array;
  /** 1 if this slice is a resource entry (e.g. `tick (foo)` / `event:x (foo)`), else 0 */
  isEntry: Uint8Array;
  /** index into `strings` of the effective cause (`tick`, `event:x`) for resource entries, else 0 */
  cause: Uint32Array;
}

export interface Frames {
  count: number;
  /** Frame start (BeginFrame) relative µs */
  start: Float64Array;
  /** Wall-clock interval to the next frame start (last frame: its tick duration) in µs */
  interval: Float64Array;
  /** Script tick duration: BeginFrame → DrawFrame (BEGIN_TICK → END_TICK) in µs */
  tick: Float64Array;
}

export interface ProfileMeta {
  fileName: string;
  flavor: Flavor;
  rawEventCount: number;
  /** Absolute ts (µs) the relative times are offset from. */
  startUs: number;
  /** Relative end (µs). */
  durationUs: number;
  /** True when frames come from BeginFrame/DrawFrame markers, false when a single synthetic frame spans the trace. */
  realFrames: boolean;
  warnings: string[];
}

export interface Profile {
  meta: ProfileMeta;
  strings: string[];
  resources: string[];
  lanes: Lane[];
  slices: Slices;
  frames: Frames;
}

/** One row of the per-resource table. Times in milliseconds. */
export interface ResourceRow {
  name: string;
  totalMs: number;
  avgPerTickMs: number;
  maxTickMs: number;
  maxCallMs: number;
  pctOfFrame: number;
  count: number;
  ticksActive: number;
  ticksOver: number;
  causes: CauseRow[];
}

export interface CauseRow {
  name: string;
  totalMs: number;
  count: number;
  maxMs: number;
}

/** One row of the top-N functions/events table. Times in milliseconds. */
export interface TopRow {
  name: string;
  resource: string;
  selfMs: number;
  totalMs: number;
  maxMs: number;
  count: number;
}

export interface FrameStats {
  count: number;
  realFrames: boolean;
  totalMs: number;
  avgIntervalMs: number;
  avgTickMs: number;
  maxTickMs: number;
  p95TickMs: number;
  ticksOver: number;
}

/** The aggregated, shareable result. Contains no raw events. */
export interface Summary {
  fileName: string;
  flavor: Flavor;
  durationMs: number;
  eventCount: number;
  sliceCount: number;
  thresholdMs: number;
  frames: FrameStats;
  resources: ResourceRow[];
  top: TopRow[];
}

/** Summary plus data needed to recompute threshold-dependent columns without re-parsing. */
export interface Analysis {
  summary: Summary;
  /** per resource (same order as summary.resources): per-tick totals in ms, only ticks where it ran */
  tickValues: Float64Array[];
  /** per frame script tick duration in ms */
  frameTicks: Float64Array;
}
