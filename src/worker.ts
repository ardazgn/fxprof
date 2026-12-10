/// <reference lib="webworker" />
import { analyze } from './lib/aggregate.ts';
import { decodeBytes, parseJsonText, parseTrace, profileTransferables } from './lib/parser.ts';
import type { Analysis, Profile } from './lib/types.ts';

export type WorkerRequest = { id: number; blob: Blob; name: string; thresholdMs: number };
export type WorkerResponse =
  | { id: number; type: 'progress'; stage: string }
  | { id: number; type: 'done'; profile: Profile; analysis: Analysis; timings: Record<string, number> }
  | { id: number; type: 'error'; message: string };

const post = (msg: WorkerResponse, transfer: Transferable[] = []) => (self as unknown as DedicatedWorkerGlobalScope).postMessage(msg, transfer);

self.onmessage = async (ev: MessageEvent<WorkerRequest>) => {
  const { id, blob, name, thresholdMs } = ev.data;
  try {
    const timings: Record<string, number> = {};
    let t = performance.now();
    const lap = (k: string) => {
      const n = performance.now();
      timings[k] = n - t;
      t = n;
    };
    post({ id, type: 'progress', stage: 'Reading file…' });
    const bytes = new Uint8Array(await blob.arrayBuffer());
    const text = await decodeBytes(bytes);
    lap('read');
    post({ id, type: 'progress', stage: 'Parsing JSON…' });
    const json = parseJsonText(text);
    lap('json');
    post({ id, type: 'progress', stage: 'Building timeline…' });
    const profile = parseTrace(json, { fileName: name });
    lap('slices');
    post({ id, type: 'progress', stage: 'Aggregating…' });
    const analysis = analyze(profile, thresholdMs);
    lap('aggregate');
    const transfer: Transferable[] = [...profileTransferables(profile), ...analysis.tickValues.map((a) => a.buffer as ArrayBuffer), analysis.frameTicks.buffer as ArrayBuffer];
    post({ id, type: 'done', profile, analysis, timings }, transfer);
  } catch (err) {
    post({ id, type: 'error', message: err instanceof Error ? err.message : String(err) });
  }
};
