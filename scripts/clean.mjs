// Removes dist/ before a build.
// Uses unlink/rmdir instead of fs.rmSync: on Node 25 (Windows) fs.rmSync silently does
// nothing for paths with non-ASCII characters, which also breaks Vite's emptyOutDir.
import { existsSync, readdirSync, rmdirSync, statSync, unlinkSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

function remove(p) {
  if (statSync(p).isDirectory()) {
    for (const name of readdirSync(p)) remove(join(p, name));
    rmdirSync(p);
  } else {
    unlinkSync(p);
  }
}

const dist = fileURLToPath(new URL('../dist', import.meta.url));
if (existsSync(dist)) remove(dist);
