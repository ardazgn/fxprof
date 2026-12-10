// Regenerates public/sample.json and public/sample-after.json (synthetic, FiveM-format).
// Run: npm run sample   (Node >= 22.18 / 23.6 runs .ts files directly)
import { writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { DEFAULT_RESOURCES, generateFiveMTrace, type SynthResource } from '../src/lib/synth.ts';

const out = (name: string) => fileURLToPath(new URL(`../public/${name}`, import.meta.url));

const before = generateFiveMTrace({ frames: 250, seed: 2024 });
writeFileSync(out('sample.json'), JSON.stringify(before.json));

// "After": laggy_markers rewritten (no per-frame marker loop), qb-hud throttled.
const fixed: SynthResource[] = DEFAULT_RESOURCES.map((r) => {
  if (r.name === 'laggy_markers') return { ...r, tickMs: 0.2, spikeChance: 0, tickChance: 0.5 };
  if (r.name === 'qb-hud') return { ...r, tickMs: 0.35, spikeChance: 0.01, spikeMs: 1.5 };
  return r;
});
const after = generateFiveMTrace({ frames: 250, seed: 4048, resources: fixed });
writeFileSync(out('sample-after.json'), JSON.stringify(after.json));
console.log('wrote public/sample.json and public/sample-after.json');
