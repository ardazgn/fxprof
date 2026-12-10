import { frameIndexAt } from '../lib/parser.ts';
import type { Profile } from '../lib/types.ts';
import { cssVar, h } from './dom.ts';
import { fmtDuration, fmtMs } from './format.ts';

const RULER = 22;
const LANE_HEADER = 20;
const ROW = 18;
const LANE_GAP = 10;
const STRIP_H = 56;
const MIN_SPAN_US = 5;

interface Colors {
  bg: string;
  surface: string;
  text: string;
  muted: string;
  border: string;
  accent: string;
  dark: boolean;
}

/** Ruler label with just enough decimals for the tick step (both in µs). */
function rulerLabel(t: number, step: number): string {
  if (step >= 100_000) {
    const d = Math.max(0, -Math.floor(Math.log10(step / 1e6)));
    return `${(t / 1e6).toFixed(d)} s`;
  }
  if (step >= 100) {
    const d = Math.max(0, -Math.floor(Math.log10(step / 1000)));
    return `${(t / 1000).toFixed(d)} ms`;
  }
  return `${(t / 1000).toFixed(3)} ms`;
}

/** Canvas flame chart (time on x, call depth on y) with a frame overview strip. */
export class FlameChart {
  readonly el: HTMLElement;
  private p: Profile;
  private thresholdUs: number;
  private strip: HTMLCanvasElement;
  private scroller: HTMLDivElement;
  private canvas: HTMLCanvasElement;
  private tooltip: HTMLDivElement;
  private t0 = 0;
  private t1 = 1;
  private fullEnd = 1;
  private laneY: number[] = [];
  private contentH = 0;
  private width = 0;
  private raf = 0;
  private ro: ResizeObserver;
  private colors!: Colors;
  private hover = -1;
  private disposers: (() => void)[] = [];

  constructor(profile: Profile, thresholdMs: number) {
    this.p = profile;
    this.thresholdUs = thresholdMs * 1000;
    const f = profile.frames;
    const lastFrameEnd = f.count ? f.start[f.count - 1] + f.interval[f.count - 1] : 0;
    this.fullEnd = Math.max(profile.meta.durationUs, lastFrameEnd, 1);
    this.t1 = this.fullEnd;

    let y = RULER;
    for (const lane of profile.lanes) {
      this.laneY.push(y);
      y += LANE_HEADER + lane.depthCount * ROW + LANE_GAP;
    }
    this.contentH = Math.max(y, RULER + 60);

    this.strip = h('canvas', { class: 'fc-strip', 'aria-label': 'Frame overview: tick duration per frame. Click a frame to zoom to it, drag to select a range.' });
    this.canvas = h('canvas', { class: 'fc-main', tabindex: 0, 'aria-label': 'Flame chart. Wheel to zoom, drag to pan, W/S/A/D keys, 0 to reset.' });
    this.scroller = h('div', { class: 'fc-scroll' }, this.canvas);
    this.tooltip = h('div', { class: 'fc-tip', role: 'tooltip' });
    this.el = h(
      'div',
      { class: 'flamechart' },
      h('div', { class: 'fc-toolbar' },
        h('span', { class: 'muted' }, 'Wheel: zoom · Drag: pan · Shift+wheel: pan · W/S/A/D keys · Double-click: zoom to slice · 0: reset'),
        h('span', { class: 'spacer' }),
        h('button', { type: 'button', class: 'btn small', onclick: () => this.reset() }, 'Reset zoom'),
      ),
      this.strip,
      this.scroller,
      this.tooltip,
    );
    this.ro = new ResizeObserver(() => this.schedule());
    this.ro.observe(this.scroller);
    this.bind();
  }

  destroy() {
    cancelAnimationFrame(this.raf);
    this.ro.disconnect();
    for (const d of this.disposers) d();
  }

  setThreshold(ms: number) {
    this.thresholdUs = ms * 1000;
    this.schedule();
  }

  reset() {
    this.t0 = 0;
    this.t1 = this.fullEnd;
    this.schedule();
  }

  /** Zoom to a relative time range (µs). */
  zoomTo(a: number, b: number) {
    const pad = (b - a) * 0.04;
    this.setView(a - pad, b + pad);
  }

  schedule() {
    if (this.raf) return;
    this.raf = requestAnimationFrame(() => {
      this.raf = 0;
      this.render();
    });
  }

  // ---------------------------------------------------------------- geometry
  private x(t: number) {
    return ((t - this.t0) / (this.t1 - this.t0)) * this.width;
  }
  private t(x: number) {
    return this.t0 + (x / this.width) * (this.t1 - this.t0);
  }
  private setView(a: number, b: number) {
    let span = Math.max(MIN_SPAN_US, b - a);
    const maxSpan = this.fullEnd * 1.2;
    if (span > maxSpan) span = maxSpan;
    const lo = -this.fullEnd * 0.1;
    const hi = this.fullEnd * 1.1;
    if (a < lo) a = lo;
    if (a + span > hi) a = hi - span;
    this.t0 = a;
    this.t1 = a + span;
    this.schedule();
  }
  private zoomAround(t: number, factor: number) {
    const a = t - (t - this.t0) * factor;
    const b = t + (this.t1 - t) * factor;
    this.setView(a, b);
  }
  private pan(dt: number) {
    this.setView(this.t0 + dt, this.t1 + dt);
  }

  // ---------------------------------------------------------------- events
  private on<K extends keyof HTMLElementEventMap>(el: EventTarget, type: K | string, fn: (e: any) => void, opts?: AddEventListenerOptions) {
    el.addEventListener(type, fn, opts);
    this.disposers.push(() => el.removeEventListener(type, fn, opts));
  }

  private bind() {
    const c = this.canvas;
    this.on(c, 'wheel', (e: WheelEvent) => {
      e.preventDefault();
      const scale = e.deltaMode === 1 ? 16 : e.deltaMode === 2 ? 400 : 1;
      const rect = c.getBoundingClientRect();
      const mx = e.clientX - rect.left;
      if (e.shiftKey || Math.abs(e.deltaX) > Math.abs(e.deltaY)) {
        const d = (e.shiftKey ? e.deltaY : e.deltaX) * scale;
        this.pan((d / this.width) * (this.t1 - this.t0));
      } else {
        this.zoomAround(this.t(mx), Math.exp(e.deltaY * scale * 0.0022));
      }
    }, { passive: false });

    let drag: { x: number; y: number; t0: number; t1: number; scroll: number; moved: boolean } | null = null;
    this.on(c, 'pointerdown', (e: PointerEvent) => {
      if (e.button !== 0) return;
      c.setPointerCapture(e.pointerId);
      drag = { x: e.clientX, y: e.clientY, t0: this.t0, t1: this.t1, scroll: this.scroller.scrollTop, moved: false };
      c.classList.add('grabbing');
    });
    this.on(c, 'pointermove', (e: PointerEvent) => {
      if (drag) {
        const dx = e.clientX - drag.x;
        const dy = e.clientY - drag.y;
        if (Math.abs(dx) + Math.abs(dy) > 2) drag.moved = true;
        const dt = (dx / this.width) * (drag.t1 - drag.t0);
        this.setView(drag.t0 - dt, drag.t1 - dt);
        this.scroller.scrollTop = drag.scroll - dy;
        this.hideTip();
        return;
      }
      this.updateHover(e);
    });
    const end = (e: PointerEvent) => {
      if (!drag) return;
      c.releasePointerCapture?.(e.pointerId);
      drag = null;
      c.classList.remove('grabbing');
    };
    this.on(c, 'pointerup', end);
    this.on(c, 'pointercancel', end);
    this.on(c, 'pointerleave', () => {
      this.hideTip();
      if (this.hover !== -1) {
        this.hover = -1;
        this.schedule();
      }
    });
    this.on(c, 'dblclick', (e: MouseEvent) => {
      const hit = this.hitTest(e);
      if (hit >= 0) this.zoomTo(this.p.slices.start[hit], this.p.slices.start[hit] + Math.max(this.p.slices.dur[hit], MIN_SPAN_US));
    });
    this.on(c, 'keydown', (e: KeyboardEvent) => {
      const span = this.t1 - this.t0;
      const mid = (this.t0 + this.t1) / 2;
      switch (e.key.toLowerCase()) {
        case 'w': this.zoomAround(mid, 0.8); break;
        case 's': this.zoomAround(mid, 1.25); break;
        case 'a': case 'arrowleft': this.pan(-span * 0.15); break;
        case 'd': case 'arrowright': this.pan(span * 0.15); break;
        case '0': this.reset(); break;
        default: return;
      }
      e.preventDefault();
    });
    this.on(this.scroller, 'scroll', () => this.schedule());

    // strip: click = zoom to frame, drag = select range
    let sel: { x: number; cur: number } | null = null;
    const stripT = (clientX: number) => {
      const r = this.strip.getBoundingClientRect();
      return ((clientX - r.left) / r.width) * this.fullEnd;
    };
    this.on(this.strip, 'pointerdown', (e: PointerEvent) => {
      this.strip.setPointerCapture(e.pointerId);
      sel = { x: e.clientX, cur: e.clientX };
    });
    this.on(this.strip, 'pointermove', (e: PointerEvent) => {
      if (sel) {
        sel.cur = e.clientX;
        this.renderStrip(sel);
      }
    });
    this.on(this.strip, 'pointerup', (e: PointerEvent) => {
      if (!sel) return;
      const a = stripT(Math.min(sel.x, e.clientX));
      const b = stripT(Math.max(sel.x, e.clientX));
      const dragged = Math.abs(e.clientX - sel.x) > 4;
      sel = null;
      if (dragged) {
        this.setView(a, b);
      } else {
        const f = this.p.frames;
        const i = frameIndexAt(f, a);
        if (i >= 0) this.zoomTo(f.start[i], f.start[i] + Math.max(f.tick[i], MIN_SPAN_US));
      }
    });
    const onTheme = () => this.schedule();
    this.on(document, 'fxprof:theme', onTheme);
  }

  // ---------------------------------------------------------------- hit testing
  private hitTest(e: MouseEvent): number {
    const rect = this.canvas.getBoundingClientRect();
    const mx = e.clientX - rect.left;
    const my = e.clientY - rect.top;
    const lanes = this.p.lanes;
    for (let li = 0; li < lanes.length; li++) {
      const rowsY = this.laneY[li] + LANE_HEADER;
      const d = Math.floor((my - rowsY) / ROW);
      if (d < 0 || d >= lanes[li].depthCount) continue;
      const row = lanes[li].rows[d];
      const ta = this.t(mx - 2);
      const tb = this.t(mx + 2);
      const s = this.p.slices;
      let i = this.firstEndingAfter(row, ta, 0);
      let best = -1;
      let bestDist = Infinity;
      const tm = this.t(mx);
      for (; i < row.length; i++) {
        const k = row[i];
        if (s.start[k] > tb) break;
        const dist = tm < s.start[k] ? s.start[k] - tm : tm > s.start[k] + s.dur[k] ? tm - s.start[k] - s.dur[k] : 0;
        if (dist < bestDist) {
          bestDist = dist;
          best = k;
          if (dist === 0) break;
        }
      }
      return best;
    }
    return -1;
  }

  /** First index >= lo in `row` whose slice ends at or after t. Ends are sorted within a row. */
  private firstEndingAfter(row: Uint32Array, t: number, lo: number): number {
    const s = this.p.slices;
    let hi = row.length;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      const k = row[mid];
      if (s.start[k] + s.dur[k] < t) lo = mid + 1;
      else hi = mid;
    }
    return lo;
  }

  private updateHover(e: PointerEvent) {
    const hit = this.hitTest(e);
    if (hit !== this.hover) {
      this.hover = hit;
      this.schedule();
    }
    if (hit < 0) {
      this.hideTip();
      return;
    }
    const s = this.p.slices;
    const name = this.p.strings[s.name[hit]];
    const res = s.res[hit] >= 0 ? this.p.resources[s.res[hit]] : '';
    const fi = this.p.meta.realFrames ? frameIndexAt(this.p.frames, s.start[hit]) : -1;
    const tip = this.tooltip;
    tip.replaceChildren(
      ...[
      h('div', { class: 'tip-name' }, name),
      res ? h('div', null, h('span', { class: 'muted' }, 'resource '), res) : null,
      h('div', null, h('span', { class: 'muted' }, 'duration '), fmtDuration(s.dur[hit] / 1000)),
      h('div', null, h('span', { class: 'muted' }, 'self '), fmtDuration(s.self[hit] / 1000)),
      s.isEntry[hit] && s.resSelf[hit] !== s.dur[hit]
        ? h('div', null, h('span', { class: 'muted' }, 'excl. other resources '), fmtDuration(s.resSelf[hit] / 1000))
        : null,
      h('div', null, h('span', { class: 'muted' }, 'at '), fmtDuration(s.start[hit] / 1000), fi >= 0 ? ` · frame ${fi + 1} (tick ${fmtMs(this.p.frames.tick[fi] / 1000)} ms)` : ''),
      ].filter((x): x is HTMLDivElement => x !== null),
    );
    const host = this.el.getBoundingClientRect();
    tip.style.display = 'block';
    const tw = tip.offsetWidth;
    const th = tip.offsetHeight;
    let left = e.clientX - host.left + 14;
    let top = e.clientY - host.top + 14;
    if (left + tw > host.width) left = Math.max(0, e.clientX - host.left - tw - 14);
    if (top + th > host.height) top = Math.max(0, e.clientY - host.top - th - 14);
    tip.style.left = `${left}px`;
    tip.style.top = `${top}px`;
  }

  private hideTip() {
    this.tooltip.style.display = 'none';
  }

  // ---------------------------------------------------------------- rendering
  private readColors(): Colors {
    const dark = document.documentElement.dataset.theme === 'dark';
    return {
      bg: cssVar('--bg'),
      surface: cssVar('--surface'),
      text: cssVar('--text'),
      muted: cssVar('--muted'),
      border: cssVar('--border'),
      accent: cssVar('--accent'),
      dark,
    };
  }

  private sliceColor(res: number): string {
    if (res < 0) return this.colors.dark ? '#3a3c42' : '#d9d4c8';
    const hue = (res * 137.508 + 25) % 360;
    return this.colors.dark ? `hsl(${hue.toFixed(0)} 30% 34%)` : `hsl(${hue.toFixed(0)} 38% 74%)`;
  }

  private sizeCanvas(cv: HTMLCanvasElement, w: number, hgt: number): CanvasRenderingContext2D {
    const dpr = window.devicePixelRatio || 1;
    const W = Math.max(1, Math.round(w * dpr));
    const H = Math.max(1, Math.round(hgt * dpr));
    if (cv.width !== W || cv.height !== H) {
      cv.width = W;
      cv.height = H;
      cv.style.width = `${w}px`;
      cv.style.height = `${hgt}px`;
    }
    const ctx = cv.getContext('2d')!;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    return ctx;
  }

  render() {
    if (!this.el.isConnected) return;
    this.colors = this.readColors();
    this.width = this.scroller.clientWidth;
    if (this.width <= 0) return;
    this.renderStrip(null);
    this.renderMain();
  }

  private renderStrip(sel: { x: number; cur: number } | null) {
    const W = this.width;
    const ctx = this.sizeCanvas(this.strip, W, STRIP_H);
    const C = this.colors;
    const f = this.p.frames;
    ctx.fillStyle = C.surface;
    ctx.fillRect(0, 0, W, STRIP_H);
    let maxTick = 0;
    for (let i = 0; i < f.count; i++) if (f.tick[i] > maxTick) maxTick = f.tick[i];
    const scaleMax = Math.max(maxTick, this.thresholdUs * 1.15, 1);
    const plotH = STRIP_H - 6;
    // per-pixel max to stay fast with many frames
    const colMax = new Float64Array(Math.ceil(W) + 1);
    for (let i = 0; i < f.count; i++) {
      const x0 = Math.floor((f.start[i] / this.fullEnd) * W);
      const x1 = Math.max(x0 + 1, Math.floor(((f.start[i] + f.interval[i]) / this.fullEnd) * W));
      for (let x = Math.max(0, x0); x < Math.min(x1, colMax.length); x++) if (f.tick[i] > colMax[x]) colMax[x] = f.tick[i];
    }
    for (let x = 0; x < W; x++) {
      const v = colMax[x];
      if (!v) continue;
      const bh = Math.max(1, (v / scaleMax) * plotH);
      ctx.fillStyle = v > this.thresholdUs ? C.accent : C.muted;
      ctx.globalAlpha = v > this.thresholdUs ? 0.95 : 0.45;
      ctx.fillRect(x, STRIP_H - bh, 1, bh);
    }
    ctx.globalAlpha = 1;
    // threshold line
    const ty = STRIP_H - (this.thresholdUs / scaleMax) * plotH;
    ctx.strokeStyle = C.accent;
    ctx.setLineDash([3, 3]);
    ctx.beginPath();
    ctx.moveTo(0, Math.round(ty) + 0.5);
    ctx.lineTo(W, Math.round(ty) + 0.5);
    ctx.stroke();
    ctx.setLineDash([]);
    ctx.fillStyle = C.accent;
    ctx.font = '10px ui-monospace, SFMono-Regular, Consolas, monospace';
    ctx.textBaseline = 'bottom';
    ctx.fillText(`${fmtMs(this.thresholdUs / 1000)} ms`, 4, Math.max(11, ty - 1));
    // current window
    const a = (this.t0 / this.fullEnd) * W;
    const b = (this.t1 / this.fullEnd) * W;
    ctx.fillStyle = C.dark ? 'rgba(0,0,0,0.45)' : 'rgba(20,22,26,0.12)';
    if (a > 0) ctx.fillRect(0, 0, a, STRIP_H);
    if (b < W) ctx.fillRect(b, 0, W - b, STRIP_H);
    ctx.strokeStyle = C.text;
    ctx.strokeRect(Math.max(0.5, a + 0.5), 0.5, Math.max(1, b - a - 1), STRIP_H - 1);
    if (sel) {
      const r = this.strip.getBoundingClientRect();
      const sx = Math.min(sel.x, sel.cur) - r.left;
      const ex = Math.max(sel.x, sel.cur) - r.left;
      ctx.fillStyle = C.accent;
      ctx.globalAlpha = 0.2;
      ctx.fillRect(sx, 0, ex - sx, STRIP_H);
      ctx.globalAlpha = 1;
    }
  }

  private renderMain() {
    const W = this.width;
    const H = this.contentH;
    const ctx = this.sizeCanvas(this.canvas, W, H);
    const C = this.colors;
    const p = this.p;
    const s = p.slices;
    const viewTop = this.scroller.scrollTop;
    // clientHeight can be 0 while the page is hidden; draw everything in that case.
    const viewBottom = viewTop + (this.scroller.clientHeight || H);
    ctx.fillStyle = C.surface;
    ctx.fillRect(0, 0, W, H);

    // frames: shade ticks over threshold, draw boundaries when zoomed in
    const f = p.frames;
    if (p.meta.realFrames && f.count) {
      let i = Math.max(0, frameIndexAt(f, this.t0));
      for (; i < f.count && f.start[i] <= this.t1; i++) {
        const x0 = this.x(f.start[i]);
        if (f.tick[i] > this.thresholdUs) {
          ctx.fillStyle = C.accent;
          ctx.globalAlpha = C.dark ? 0.12 : 0.08;
          ctx.fillRect(x0, 0, Math.max(1, this.x(f.start[i] + f.tick[i]) - x0), H);
          ctx.globalAlpha = 1;
        }
        if (this.x(f.start[i] + f.interval[i]) - x0 > 6) {
          ctx.fillStyle = C.border;
          ctx.fillRect(Math.round(x0), 0, 1, H);
        }
      }
    }

    ctx.font = '11px system-ui, -apple-system, "Segoe UI", sans-serif';
    ctx.textBaseline = 'middle';
    const charW = ctx.measureText('abcdefghijklmnopqrstuvwxyz').width / 26;

    for (let li = 0; li < p.lanes.length; li++) {
      const lane = p.lanes[li];
      const y0 = this.laneY[li];
      if (y0 > viewBottom) break;
      ctx.fillStyle = C.muted;
      ctx.fillText(`${lane.name}  ·  pid ${lane.pid} / tid ${lane.tid}`, 6, y0 + LANE_HEADER / 2);
      for (let d = 0; d < lane.depthCount; d++) {
        const y = y0 + LANE_HEADER + d * ROW;
        if (y + ROW < viewTop || y > viewBottom) continue;
        const row = lane.rows[d];
        let i = this.firstEndingAfter(row, this.t0, 0);
        while (i < row.length) {
          const k = row[i];
          const st = s.start[k];
          if (st > this.t1) break;
          const x0 = this.x(st);
          const x1 = this.x(st + s.dur[k]);
          const w = x1 - x0;
          ctx.fillStyle = this.sliceColor(s.res[k]);
          if (w < 1) {
            const px = Math.floor(x0);
            ctx.fillRect(px, y, 1, ROW - 1);
            i = this.firstEndingAfter(row, this.t(px + 1), i + 1);
            continue;
          }
          const cx = Math.max(x0, -2);
          const cw = Math.min(x1, W + 2) - cx;
          ctx.fillRect(cx, y, cw, ROW - 1);
          if (s.isEntry[k] && s.resSelf[k] > this.thresholdUs) {
            ctx.strokeStyle = C.accent;
            ctx.lineWidth = 1.5;
            ctx.strokeRect(cx + 0.75, y + 0.75, Math.max(0, cw - 1.5), ROW - 2.5);
            ctx.lineWidth = 1;
          }
          if (k === this.hover) {
            ctx.strokeStyle = C.text;
            ctx.strokeRect(cx + 0.5, y + 0.5, Math.max(0, cw - 1), ROW - 2);
          }
          if (cw > 28) {
            const name = p.strings[s.name[k]];
            const maxChars = Math.floor((cw - 8) / charW);
            const label = name.length > maxChars ? name.slice(0, Math.max(1, maxChars - 1)) + '…' : name;
            ctx.fillStyle = C.text;
            ctx.fillText(label, cx + 4, y + ROW / 2);
          }
          i++;
        }
      }
    }

    if (!p.lanes.length) {
      ctx.fillStyle = C.muted;
      ctx.fillText('No duration events in this file.', 8, RULER + 20);
    }

    // sticky ruler
    const ry = viewTop;
    ctx.fillStyle = C.surface;
    ctx.fillRect(0, ry, W, RULER);
    ctx.fillStyle = C.border;
    ctx.fillRect(0, ry + RULER - 1, W, 1);
    const span = this.t1 - this.t0;
    const raw = (span / W) * 90;
    const pow = Math.pow(10, Math.floor(Math.log10(raw)));
    const step = [1, 2, 5, 10].map((m) => m * pow).find((v) => v >= raw) ?? raw;
    ctx.fillStyle = C.muted;
    ctx.font = '10px ui-monospace, SFMono-Regular, Consolas, monospace';
    for (let t = Math.ceil(this.t0 / step) * step; t <= this.t1; t += step) {
      const x = Math.round(this.x(t)) + 0.5;
      ctx.fillRect(x, ry + RULER - 6, 1, 5);
      ctx.fillText(rulerLabel(t, step), x + 3, ry + RULER / 2 - 1);
    }
  }
}
