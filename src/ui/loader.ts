import type { WorkerRequest, WorkerResponse } from '../worker.ts';
import type { Analysis, Profile } from '../lib/types.ts';

export interface LoadResult {
  profile: Profile;
  analysis: Analysis;
  timings: Record<string, number>;
}

let worker: Worker | null = null;
let nextId = 1;
const pending = new Map<number, { resolve: (r: LoadResult) => void; reject: (e: Error) => void; onProgress?: (s: string) => void }>();

function getWorker(): Worker {
  if (worker) return worker;
  worker = new Worker(new URL('../worker.ts', import.meta.url), { type: 'module' });
  worker.onmessage = (ev: MessageEvent<WorkerResponse>) => {
    const msg = ev.data;
    const p = pending.get(msg.id);
    if (!p) return;
    if (msg.type === 'progress') p.onProgress?.(msg.stage);
    else {
      pending.delete(msg.id);
      if (msg.type === 'done') p.resolve({ profile: msg.profile, analysis: msg.analysis, timings: msg.timings });
      else p.reject(new Error(msg.message));
    }
  };
  worker.onerror = (ev) => {
    for (const p of pending.values()) p.reject(new Error(ev.message || 'Worker crashed (file too large for this browser?)'));
    pending.clear();
    worker?.terminate();
    worker = null;
  };
  return worker;
}

/** Parse a file off the main thread. */
export function loadInWorker(blob: Blob, name: string, thresholdMs: number, onProgress?: (stage: string) => void): Promise<LoadResult> {
  const id = nextId++;
  return new Promise((resolve, reject) => {
    pending.set(id, { resolve, reject, onProgress });
    const req: WorkerRequest = { id, blob, name, thresholdMs };
    getWorker().postMessage(req);
  });
}
