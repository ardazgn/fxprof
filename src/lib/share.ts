import type { CauseRow, FrameStats, ResourceRow, Summary, TopRow } from './types.ts';

/**
 * Share links carry only the aggregated summary (never raw events):
 * summary -> compact JSON arrays -> deflate-raw (CompressionStream) -> base64url -> `#s=...`.
 */
export const SHARE_VERSION = 1;
export const HASH_KEY = 's';
const MAX_RESOURCES = 300;
const MAX_CAUSES = 5;
const MAX_DECODED_BYTES = 4 * 1024 * 1024;

export interface SharePayload {
  a: Summary;
  b?: Summary;
}

export class ShareError extends Error {}

const r4 = (x: number) => Math.round(x * 10000) / 10000;

type Compact = unknown[];

function packSummary(s: Summary): Compact {
  const f = s.frames;
  return [
    s.fileName,
    s.flavor,
    r4(s.durationMs),
    s.eventCount,
    s.sliceCount,
    s.thresholdMs,
    [f.count, f.realFrames ? 1 : 0, r4(f.totalMs), r4(f.avgIntervalMs), r4(f.avgTickMs), r4(f.maxTickMs), r4(f.p95TickMs), f.ticksOver],
    s.resources
      .slice(0, MAX_RESOURCES)
      .map((r) => [
        r.name,
        r4(r.totalMs),
        r4(r.avgPerTickMs),
        r4(r.maxTickMs),
        r4(r.maxCallMs),
        r4(r.pctOfFrame),
        r.count,
        r.ticksActive,
        r.ticksOver,
        r.causes.slice(0, MAX_CAUSES).map((c) => [c.name, r4(c.totalMs), c.count, r4(c.maxMs)]),
      ]),
    s.top.map((t) => [t.name, t.resource, r4(t.selfMs), r4(t.totalMs), r4(t.maxMs), t.count]),
  ];
}

const str = (v: unknown): string => {
  if (typeof v !== 'string') throw new ShareError('Malformed share link (expected text).');
  return v.slice(0, 500);
};
const num = (v: unknown): number => {
  if (typeof v !== 'number' || !Number.isFinite(v)) throw new ShareError('Malformed share link (expected number).');
  return v;
};
const arr = (v: unknown): unknown[] => {
  if (!Array.isArray(v)) throw new ShareError('Malformed share link (expected list).');
  return v;
};

function unpackSummary(c: unknown): Summary {
  const a = arr(c);
  const f = arr(a[6]);
  const frames: FrameStats = {
    count: num(f[0]),
    realFrames: f[1] === 1,
    totalMs: num(f[2]),
    avgIntervalMs: num(f[3]),
    avgTickMs: num(f[4]),
    maxTickMs: num(f[5]),
    p95TickMs: num(f[6]),
    ticksOver: num(f[7]),
  };
  const resources: ResourceRow[] = arr(a[7])
    .slice(0, MAX_RESOURCES)
    .map((x) => {
      const r = arr(x);
      return {
        name: str(r[0]),
        totalMs: num(r[1]),
        avgPerTickMs: num(r[2]),
        maxTickMs: num(r[3]),
        maxCallMs: num(r[4]),
        pctOfFrame: num(r[5]),
        count: num(r[6]),
        ticksActive: num(r[7]),
        ticksOver: num(r[8]),
        causes: arr(r[9] ?? [])
          .slice(0, MAX_CAUSES)
          .map((y): CauseRow => {
            const cc = arr(y);
            return { name: str(cc[0]), totalMs: num(cc[1]), count: num(cc[2]), maxMs: num(cc[3]) };
          }),
      };
    });
  const top: TopRow[] = arr(a[8])
    .slice(0, 100)
    .map((x) => {
      const t = arr(x);
      return { name: str(t[0]), resource: str(t[1]), selfMs: num(t[2]), totalMs: num(t[3]), maxMs: num(t[4]), count: num(t[5]) };
    });
  const flavor = a[1] === 'fivem' ? 'fivem' : 'chrome';
  return {
    fileName: str(a[0]),
    flavor,
    durationMs: num(a[2]),
    eventCount: num(a[3]),
    sliceCount: num(a[4]),
    thresholdMs: num(a[5]),
    frames,
    resources,
    top,
  };
}

function toBase64Url(bytes: Uint8Array): string {
  let bin = '';
  const CH = 0x8000;
  for (let i = 0; i < bytes.length; i += CH) bin += String.fromCharCode(...bytes.subarray(i, i + CH));
  return btoa(bin).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function fromBase64Url(s: string): Uint8Array {
  if (!/^[A-Za-z0-9_-]*$/.test(s)) throw new ShareError('Malformed share link (bad characters).');
  const b64 = s.replace(/-/g, '+').replace(/_/g, '/') + '='.repeat((4 - (s.length % 4)) % 4);
  let bin: string;
  try {
    bin = atob(b64);
  } catch {
    throw new ShareError('Malformed share link (bad base64).');
  }
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

async function pipeBytes(bytes: Uint8Array, stream: CompressionStream | DecompressionStream, limit = Infinity): Promise<Uint8Array> {
  const reader = new Blob([bytes as BlobPart]).stream().pipeThrough(stream).getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.length;
    if (size > limit) {
      await reader.cancel();
      throw new ShareError('Share link payload is too large.');
    }
    chunks.push(value);
  }
  const out = new Uint8Array(size);
  let o = 0;
  for (const c of chunks) {
    out.set(c, o);
    o += c.length;
  }
  return out;
}

export async function encodeShare(p: SharePayload): Promise<string> {
  const compact = [SHARE_VERSION, packSummary(p.a), p.b ? packSummary(p.b) : null];
  const json = new TextEncoder().encode(JSON.stringify(compact));
  return toBase64Url(await pipeBytes(json, new CompressionStream('deflate-raw')));
}

export async function decodeShare(encoded: string): Promise<SharePayload> {
  const bytes = fromBase64Url(encoded);
  let raw: Uint8Array;
  try {
    raw = await pipeBytes(bytes, new DecompressionStream('deflate-raw'), MAX_DECODED_BYTES);
  } catch (e) {
    if (e instanceof ShareError) throw e;
    throw new ShareError('Share link is corrupted (could not decompress).');
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(new TextDecoder().decode(raw));
  } catch {
    throw new ShareError('Share link is corrupted (bad JSON).');
  }
  const top = arr(parsed);
  if (top[0] !== SHARE_VERSION) throw new ShareError(`Unsupported share link version: ${String(top[0])}`);
  return { a: unpackSummary(top[1]), b: top[2] ? unpackSummary(top[2]) : undefined };
}

/** Extract the encoded payload from a location hash like `#s=...`. */
export function shareParamFromHash(hash: string): string | null {
  const h = hash.startsWith('#') ? hash.slice(1) : hash;
  const params = new URLSearchParams(h);
  return params.get(HASH_KEY);
}
