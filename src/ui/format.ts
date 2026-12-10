export function fmtMs(ms: number, digits = 2): string {
  if (!Number.isFinite(ms)) return '–';
  if (ms === 0) return '0';
  if (Math.abs(ms) < 0.01 && digits <= 2) return ms > 0 ? '<0.01' : '>-0.01';
  return ms.toFixed(Math.abs(ms) >= 1000 ? 0 : digits);
}

export function fmtDuration(ms: number): string {
  if (ms >= 60_000) return `${(ms / 60_000).toFixed(1)} min`;
  if (ms >= 1000) return `${(ms / 1000).toFixed(2)} s`;
  if (ms >= 1) return `${ms.toFixed(2)} ms`;
  return `${(ms * 1000).toFixed(0)} µs`;
}

export function fmtPct(p: number | null, signed = false): string {
  if (p === null) return 'new';
  if (!Number.isFinite(p)) return '–';
  const s = Math.abs(p) >= 100 ? p.toFixed(0) : p.toFixed(1);
  return (signed && p > 0 ? '+' : '') + s + '%';
}

export function fmtSigned(ms: number): string {
  const s = fmtMs(Math.abs(ms), 3);
  return ms > 0 ? `+${s}` : ms < 0 ? `−${s}` : '0';
}

export function fmtInt(n: number): string {
  return Math.round(n).toLocaleString('en-US');
}

export function fmtBytes(b: number): string {
  if (b >= 1024 * 1024) return `${(b / 1024 / 1024).toFixed(1)} MB`;
  if (b >= 1024) return `${(b / 1024).toFixed(0)} KB`;
  return `${b} B`;
}
