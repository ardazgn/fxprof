import './styles.css';
import { DEFAULT_THRESHOLD_MS, isOverThreshold, withThreshold } from './lib/aggregate.ts';
import { compareSummaries, type CompareRow } from './lib/compare.ts';
import { decodeShare, encodeShare, HASH_KEY, shareParamFromHash } from './lib/share.ts';
import type { Analysis, Profile, ResourceRow, Summary, TopRow } from './lib/types.ts';
import { clear, h } from './ui/dom.ts';
import { FlameChart } from './ui/flamechart.ts';
import { fmtBytes, fmtDuration, fmtInt, fmtMs, fmtPct, fmtSigned } from './ui/format.ts';
import { loadInWorker } from './ui/loader.ts';
import { renderTable, type Column, type SortState } from './ui/table.ts';

// ------------------------------------------------------------------ state
type Tab = 'resources' | 'timeline' | 'top' | 'compare';

interface Loaded {
  profile: Profile;
  analysis: Analysis;
  size: number;
  timings: Record<string, number>;
}

interface State {
  a: Loaded | null;
  b: Loaded | null;
  /** read-only summaries decoded from a share link */
  shared: { a: Summary; b?: Summary } | null;
  tab: Tab;
  threshold: number;
  filter: string;
  error: string | null;
  sort: Record<string, SortState>;
  expanded: Set<string>;
}

const LS_THRESHOLD = 'fxprof.threshold';
const LS_THEME = 'fxprof.theme';

const state: State = {
  a: null,
  b: null,
  shared: null,
  tab: 'resources',
  threshold: Number(localStorage.getItem(LS_THRESHOLD)) || DEFAULT_THRESHOLD_MS,
  filter: '',
  error: null,
  sort: {
    resources: { key: 'totalMs', dir: -1 },
    top: { key: 'selfMs', dir: -1 },
    compare: { key: 'absDelta', dir: -1 },
  },
  expanded: new Set(),
};

let chart: FlameChart | null = null;
let chartFor: Profile | null = null;

const app = document.getElementById('app')!;
const busy = document.getElementById('busy')!;
const toastEl = document.getElementById('toast')!;
const fileInput = h('input', { type: 'file', accept: '.json,.gz,application/json,application/gzip', hidden: true });
document.body.appendChild(fileInput);
let fileTarget: 'a' | 'b' = 'a';

// ------------------------------------------------------------------ helpers
const summaryA = (): Summary | null => state.shared?.a ?? state.a?.analysis.summary ?? null;
const summaryB = (): Summary | null => state.shared?.b ?? state.b?.analysis.summary ?? null;
const isShared = () => state.shared !== null;

function toast(msg: string, ms = 2600) {
  toastEl.textContent = msg;
  toastEl.classList.add('show');
  clearTimeout((toast as unknown as { t: number }).t);
  (toast as unknown as { t: number }).t = window.setTimeout(() => toastEl.classList.remove('show'), ms);
}

function openPicker(target: 'a' | 'b') {
  fileTarget = target;
  fileInput.value = '';
  fileInput.click();
}

fileInput.addEventListener('change', () => {
  const f = fileInput.files?.[0];
  if (f) void loadFile(f, f.name, fileTarget);
});

async function loadSample(target: 'a' | 'b', which: 'sample.json' | 'sample-after.json') {
  try {
    showBusy(`Downloading ${which}…`);
    const res = await fetch(`./${which}`);
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const blob = await res.blob();
    await loadFile(blob, which, target);
  } catch (e) {
    hideBusy();
    state.error = `Could not load the sample: ${(e as Error).message}`;
    render();
  }
}

function showBusy(text: string, sub = '') {
  busy.replaceChildren(h('div', { class: 'busy-card' }, h('div', { class: 'spinner', 'aria-hidden': 'true' }), h('div', null, h('strong', null, text), sub ? h('div', { class: 'muted' }, sub) : null)));
  busy.hidden = false;
}
function hideBusy() {
  busy.hidden = true;
}

async function loadFile(blob: Blob, name: string, target: 'a' | 'b') {
  state.error = null;
  const label = `${name} · ${fmtBytes(blob.size)}`;
  showBusy('Starting…', label);
  try {
    const r = await loadInWorker(blob, name, state.threshold, (stage) => showBusy(stage, label));
    const loaded: Loaded = { profile: r.profile, analysis: r.analysis, size: blob.size, timings: r.timings };
    if (state.shared) {
      state.shared = null;
      history.replaceState(null, '', location.pathname + location.search);
    }
    if (target === 'b' && state.a) {
      state.b = loaded;
      state.tab = 'compare';
    } else {
      state.a = loaded;
      state.expanded.clear();
      if (state.tab === 'compare' && !state.b) state.tab = 'resources';
    }
  } catch (e) {
    state.error = (e as Error).message;
  }
  hideBusy();
  render();
}

function setThreshold(v: number) {
  if (!Number.isFinite(v) || v <= 0) return;
  state.threshold = v;
  localStorage.setItem(LS_THRESHOLD, String(v));
  if (state.a) state.a.analysis = withThreshold(state.a.analysis, v);
  if (state.b) state.b.analysis = withThreshold(state.b.analysis, v);
  chart?.setThreshold(v);
  render();
}

// ------------------------------------------------------------------ theme
function applyTheme(t: 'light' | 'dark') {
  document.documentElement.dataset.theme = t;
  const btn = document.getElementById('theme-toggle');
  if (btn) {
    btn.textContent = t === 'dark' ? 'Light' : 'Dark';
    btn.setAttribute('aria-label', `Switch to ${t === 'dark' ? 'light' : 'dark'} theme`);
  }
  document.dispatchEvent(new Event('fxprof:theme'));
}
document.getElementById('theme-toggle')!.addEventListener('click', () => {
  const next = document.documentElement.dataset.theme === 'dark' ? 'light' : 'dark';
  localStorage.setItem(LS_THEME, next);
  applyTheme(next);
});
applyTheme(document.documentElement.dataset.theme === 'dark' ? 'dark' : 'light');

// ------------------------------------------------------------------ share
document.getElementById('share-btn')!.addEventListener('click', async () => {
  const a = summaryA();
  if (!a) return;
  const b = state.tab === 'compare' ? summaryB() : null;
  try {
    const enc = await encodeShare(b ? { a, b } : { a });
    const url = `${location.origin}${location.pathname}#${HASH_KEY}=${enc}`;
    try {
      await navigator.clipboard.writeText(url);
      toast(`Share link copied (${fmtBytes(url.length)}). It contains the summary only, not your file.`);
    } catch {
      window.prompt('Copy this link:', url);
    }
  } catch (e) {
    toast(`Could not create link: ${(e as Error).message}`);
  }
});

async function readHash() {
  const param = shareParamFromHash(location.hash);
  if (!param) {
    if (state.shared) {
      state.shared = null;
      render();
    }
    return;
  }
  try {
    const payload = await decodeShare(param);
    state.shared = payload;
    state.tab = payload.b ? 'compare' : 'resources';
    state.error = null;
  } catch (e) {
    state.shared = null;
    state.error = `This share link could not be opened: ${(e as Error).message}`;
  }
  render();
}
window.addEventListener('hashchange', () => void readHash());

// ------------------------------------------------------------------ drag & drop
let dragDepth = 0;
const dropOverlay = document.getElementById('drop-overlay')!;
window.addEventListener('dragenter', (e) => {
  if (!e.dataTransfer?.types.includes('Files')) return;
  dragDepth++;
  dropOverlay.textContent = dropTarget() === 'b' ? 'Drop to load as B (after)' : 'Drop to open profile';
  dropOverlay.hidden = false;
});
window.addEventListener('dragleave', () => {
  dragDepth = Math.max(0, dragDepth - 1);
  if (!dragDepth) dropOverlay.hidden = true;
});
window.addEventListener('dragover', (e) => e.preventDefault());
window.addEventListener('drop', (e) => {
  e.preventDefault();
  dragDepth = 0;
  dropOverlay.hidden = true;
  const f = e.dataTransfer?.files?.[0];
  if (f) void loadFile(f, f.name, dropTarget());
});
const dropTarget = (): 'a' | 'b' => (state.tab === 'compare' && state.a && !isShared() ? 'b' : 'a');

// ------------------------------------------------------------------ rendering
function render() {
  const shareBtn = document.getElementById('share-btn') as HTMLButtonElement;
  shareBtn.disabled = !summaryA();
  clear(app);
  if (state.error) {
    app.appendChild(
      h('div', { class: 'notice error', role: 'alert' }, h('strong', null, 'Something went wrong. '), state.error, ' ', h('button', { type: 'button', class: 'btn small', onclick: () => { state.error = null; render(); } }, 'Dismiss')),
    );
  }
  const a = summaryA();
  if (!a) {
    app.appendChild(renderLanding());
    return;
  }
  if (state.shared) app.appendChild(renderSharedBanner());
  app.appendChild(renderStats(a, state.a));
  app.appendChild(renderTabs());
  const panel = h('section', { class: 'panel', role: 'tabpanel' });
  app.appendChild(panel);
  switch (state.tab) {
    case 'resources':
      panel.appendChild(renderResources(a));
      break;
    case 'timeline':
      panel.appendChild(renderTimeline());
      break;
    case 'top':
      panel.appendChild(renderTop(a));
      break;
    case 'compare':
      panel.appendChild(renderCompare());
      break;
  }
}

function renderLanding(): HTMLElement {
  const dz = h(
    'div',
    {
      class: 'dropzone',
      tabindex: 0,
      role: 'button',
      'aria-label': 'Open a profile file',
      onclick: (e: Event) => {
        if ((e.target as HTMLElement).closest('button')) return;
        openPicker('a');
      },
      onkeydown: (e: KeyboardEvent) => {
        if (e.key === 'Enter' || e.key === ' ') {
          e.preventDefault();
          openPicker('a');
        }
      },
    },
    h('div', { class: 'dz-title' }, 'Drop a profiler JSON here'),
    h('div', { class: 'dz-actions' },
      h('button', { type: 'button', class: 'btn primary', onclick: () => openPicker('a') }, 'Open file…'),
      h('button', { type: 'button', class: 'btn', onclick: () => void loadSample('a', 'sample.json') }, 'Load sample'),
    ),
    h('div', { class: 'muted small' }, '.json or .json.gz from ', h('code', null, 'profiler saveJSON'), ' · any Chrome trace-event file also works · large files are parsed in a background worker'),
  );
  return h(
    'section',
    { class: 'landing' },
    h('h1', null, 'See which resource is eating your tick.'),
    h('p', { class: 'lead' }, 'fxprof reads the file FiveM’s built-in profiler writes and turns it into a per-resource cost table, a flame chart, the 20 most expensive events, a before/after comparison and a shareable link.'),
    dz,
    h('div', { class: 'steps' },
      h('h2', null, 'Record a profile'),
      h('ol', null,
        h('li', null, 'Open the server console (or the client F8 console) and run ', h('code', null, 'profiler record 500'), ' to capture 500 ticks.'),
        h('li', null, 'Wait until it prints ', h('code', null, 'Stopped the recording'), ' (', h('code', null, 'profiler status'), ' shows progress).'),
        h('li', null, 'Run ', h('code', null, 'profiler saveJSON fxprof.json'), '. On a server the file lands in the server’s working directory (next to ', h('code', null, 'run.bat'), ').'),
        h('li', null, 'Drop that file here.'),
      ),
    ),
    h('p', { class: 'privacy' }, h('strong', null, 'Runs entirely in your browser.'), ' The file is never uploaded. Share links contain only the aggregated numbers, encoded in the URL fragment, which is not sent to any server.'),
  );
}

function renderSharedBanner(): HTMLElement {
  return h(
    'div',
    { class: 'notice' },
    h('strong', null, 'Shared summary (read-only). '),
    'Aggregated numbers only; the timeline needs the original file. ',
    h('button', { type: 'button', class: 'btn small', onclick: () => { history.pushState(null, '', location.pathname + location.search); state.shared = null; render(); } }, 'Close'),
    ' ',
    h('button', { type: 'button', class: 'btn small', onclick: () => openPicker('a') }, 'Open your own file…'),
  );
}

function stat(label: string, value: string, extra?: string, hot = false): HTMLElement {
  return h('div', { class: 'stat' + (hot ? ' hot' : '') }, h('div', { class: 'stat-label' }, label), h('div', { class: 'stat-value' }, value), extra ? h('div', { class: 'stat-extra' }, extra) : null);
}

function renderStats(s: Summary, loaded: Loaded | null): HTMLElement {
  const f = s.frames;
  const thr = isShared() ? s.thresholdMs : state.threshold;
  const overPct = f.count ? (f.ticksOver / f.count) * 100 : 0;
  const thrInput = h('input', {
    type: 'number',
    id: 'threshold',
    min: '0.1',
    step: '0.5',
    value: String(thr),
    disabled: isShared(),
    onchange: (e: Event) => setThreshold(Number((e.target as HTMLInputElement).value)),
  });
  const warnings = loaded?.profile.meta.warnings ?? [];
  return h(
    'div',
    { class: 'stats-wrap' },
    h('div', { class: 'file-line' },
      h('strong', { class: 'file-name' }, s.fileName),
      h('span', { class: 'badge' }, s.flavor === 'fivem' ? 'FiveM profile' : 'Chrome trace'),
      loaded ? h('span', { class: 'muted' }, `${fmtBytes(loaded.size)} · ${fmtInt(s.eventCount)} events · ${fmtInt(s.sliceCount)} slices · parsed in ${fmtDuration(Object.values(loaded.timings).reduce((x, y) => x + y, 0))}`) : h('span', { class: 'muted' }, `${fmtInt(s.eventCount)} events`),
      h('span', { class: 'spacer' }),
      !isShared() ? h('button', { type: 'button', class: 'btn small', onclick: () => openPicker('a') }, 'Open another…') : null,
    ),
    h('div', { class: 'stats' },
      stat(f.realFrames ? 'Ticks recorded' : 'Frames', fmtInt(f.count), f.realFrames ? `over ${fmtDuration(f.totalMs)}` : 'no frame markers: one span'),
      stat('Avg script tick', `${fmtMs(f.avgTickMs)} ms`, f.realFrames ? `every ${fmtMs(f.avgIntervalMs)} ms on average` : undefined),
      stat('p95 tick', `${fmtMs(f.p95TickMs)} ms`),
      stat('Worst tick', `${fmtMs(f.maxTickMs)} ms`, undefined, f.maxTickMs > thr),
      stat(`Ticks > ${fmtMs(thr)} ms`, fmtInt(f.ticksOver), `${fmtPct(overPct)} of ticks`, f.ticksOver > 0),
      h('label', { class: 'stat threshold', for: 'threshold' }, h('div', { class: 'stat-label' }, 'Hitch threshold (ms)'), thrInput, isShared() ? h('div', { class: 'stat-extra' }, 'fixed in shared view') : h('div', { class: 'stat-extra' }, 'flags ticks above this')),
    ),
    warnings.length ? h('ul', { class: 'warnings' }, warnings.map((w) => h('li', null, w))) : null,
  );
}

function renderTabs(): HTMLElement {
  const tabs: [Tab, string][] = [
    ['resources', 'Resources'],
    ['timeline', 'Timeline'],
    ['top', 'Top 20'],
    ['compare', 'Compare'],
  ];
  const visible = tabs.filter(([t]) => !(isShared() && (t === 'timeline' || (t === 'compare' && !state.shared?.b))));
  return h(
    'nav',
    { class: 'tabs', role: 'tablist' },
    visible.map(([t, label]) =>
      h('button', { type: 'button', role: 'tab', 'aria-selected': String(state.tab === t), class: 'tab' + (state.tab === t ? ' active' : ''), onclick: () => { state.tab = t; render(); } }, label),
    ),
  );
}

function sortHandler(id: string) {
  return (s: SortState) => {
    state.sort[id] = s;
    render();
  };
}

function bar(pct: number, max: number): HTMLElement {
  const w = max > 0 ? Math.max(0, Math.min(100, (pct / max) * 100)) : 0;
  return h('span', { class: 'cell-bar' }, h('span', { class: 'bar' }, h('span', { class: 'bar-fill', style: `width:${w.toFixed(1)}%` })), h('span', null, fmtPct(pct)));
}

function renderResources(s: Summary): HTMLElement {
  const thr = isShared() ? s.thresholdMs : state.threshold;
  const maxPct = Math.max(0, ...s.resources.map((r) => r.pctOfFrame));
  const q = state.filter.trim().toLowerCase();
  const rows = q ? s.resources.filter((r) => r.name.toLowerCase().includes(q)) : s.resources;
  const cols: Column<ResourceRow>[] = [
    { key: 'name', label: 'Resource', value: (r) => r.name, render: (r) => h('span', { class: 'res-name' }, isOverThreshold(r, thr) ? h('span', { class: 'flag', title: `A tick of this resource took longer than ${thr} ms` }, '!') : null, r.name) },
    { key: 'totalMs', label: 'Total ms', numeric: true, value: (r) => r.totalMs, render: (r) => fmtMs(r.totalMs), title: 'Total time in this resource across the recording, excluding time spent in other resources it called into' },
    { key: 'avgPerTickMs', label: 'Avg / tick', numeric: true, value: (r) => r.avgPerTickMs, render: (r) => fmtMs(r.avgPerTickMs, 3), title: 'Total divided by the number of recorded ticks (comparable to resmon)', cellClass: (r) => (r.avgPerTickMs > thr ? 'hot' : undefined) },
    { key: 'maxTickMs', label: 'Max tick', numeric: true, value: (r) => r.maxTickMs, render: (r) => fmtMs(r.maxTickMs), title: 'Largest total for this resource within a single tick', cellClass: (r) => (r.maxTickMs > thr ? 'hot' : undefined) },
    { key: 'maxCallMs', label: 'Max call', numeric: true, value: (r) => r.maxCallMs, render: (r) => fmtMs(r.maxCallMs), title: 'Longest single entry into the resource' },
    { key: 'pctOfFrame', label: '% of frame', numeric: true, value: (r) => r.pctOfFrame, render: (r) => bar(r.pctOfFrame, maxPct), title: 'Share of total wall-clock frame time' },
    { key: 'count', label: 'Calls', numeric: true, value: (r) => r.count, render: (r) => fmtInt(r.count) },
    { key: 'ticksOver', label: `Ticks > ${fmtMs(thr)}`, numeric: true, value: (r) => r.ticksOver, render: (r) => fmtInt(r.ticksOver), cellClass: (r) => (r.ticksOver > 0 ? 'hot' : undefined), title: 'Number of ticks where this resource alone exceeded the threshold' },
  ];
  const filterInput = h('input', {
    type: 'search',
    placeholder: 'Filter resources…',
    value: state.filter,
    'aria-label': 'Filter resources',
    oninput: (e: Event) => {
      state.filter = (e.target as HTMLInputElement).value;
      const pos = (e.target as HTMLInputElement).selectionStart;
      render();
      const el = app.querySelector<HTMLInputElement>('input[type=search]');
      el?.focus();
      if (el && pos !== null) el.setSelectionRange(pos, pos);
    },
  });
  const flagged = s.resources.filter((r) => isOverThreshold(r, thr)).length;
  return h(
    'div',
    null,
    h('div', { class: 'panel-head' },
      filterInput,
      h('span', { class: 'muted' }, `${s.resources.length} resources · ${flagged} with a tick over ${fmtMs(thr)} ms · click a row for a breakdown by cause`),
    ),
    renderTable({
      columns: cols,
      rows,
      sort: state.sort.resources,
      onSort: sortHandler('resources'),
      rowClass: (r) => (isOverThreshold(r, thr) ? 'over' : undefined),
      rowKey: (r) => r.name,
      expanded: state.expanded,
      expand: (r) =>
        r.causes.length
          ? h('div', { class: 'causes' },
              h('table', { class: 'data inner' },
                h('thead', null, h('tr', null, h('th', null, 'Cause'), h('th', { class: 'num' }, 'Total ms'), h('th', { class: 'num' }, 'Calls'), h('th', { class: 'num' }, 'Max ms'))),
                h('tbody', null, r.causes.map((c) => h('tr', null, h('td', null, c.name), h('td', { class: 'num' }, fmtMs(c.totalMs)), h('td', { class: 'num' }, fmtInt(c.count)), h('td', { class: 'num' }, fmtMs(c.maxMs))))),
              ),
            )
          : null,
      empty: q ? 'No resource matches the filter.' : 'No resource entries found in this file.',
    }),
    s.flavor === 'chrome' ? h('p', { class: 'muted small' }, 'Not a FiveM profile: top-level events are grouped by name instead of by resource.') : null,
  );
}

function renderTop(s: Summary): HTMLElement {
  const cols: Column<TopRow & { rank: number }>[] = [
    { key: 'rank', label: '#', numeric: true, value: (r) => r.rank },
    { key: 'name', label: 'Event / function', value: (r) => r.name, render: (r) => h('span', { class: 'mono' }, r.name) },
    { key: 'resource', label: 'Resource', value: (r) => r.resource, render: (r) => r.resource || h('span', { class: 'muted' }, '–') },
    { key: 'selfMs', label: 'Self ms', numeric: true, value: (r) => r.selfMs, render: (r) => fmtMs(r.selfMs), title: 'Time inside this event excluding its child events' },
    { key: 'totalMs', label: 'Total ms', numeric: true, value: (r) => r.totalMs, render: (r) => fmtMs(r.totalMs), title: 'Time including child events' },
    { key: 'maxMs', label: 'Max ms', numeric: true, value: (r) => r.maxMs, render: (r) => fmtMs(r.maxMs), title: 'Longest single occurrence', cellClass: (r) => (r.maxMs > (isShared() ? s.thresholdMs : state.threshold) ? 'hot' : undefined) },
    { key: 'count', label: 'Calls', numeric: true, value: (r) => r.count, render: (r) => fmtInt(r.count) },
    { key: 'avg', label: 'Avg ms', numeric: true, value: (r) => r.totalMs / r.count, render: (r) => fmtMs(r.totalMs / r.count, 3) },
  ];
  const rows = s.top.map((t, i) => ({ ...t, rank: i + 1 }));
  return h(
    'div',
    null,
    h('div', { class: 'panel-head' }, h('span', { class: 'muted' }, 'The 20 most expensive events by self time, grouped by name. Lua thread scopes look like ', h('code', null, 'thread @resource/file.lua[first..last line]'), '.')),
    renderTable({ columns: cols, rows, sort: state.sort.top, onSort: sortHandler('top'), empty: 'No events.' }),
  );
}

function renderTimeline(): HTMLElement {
  const loaded = state.a;
  if (!loaded) return h('p', { class: 'muted' }, 'The timeline needs the original file.');
  if (!chart || chartFor !== loaded.profile) {
    chart?.destroy();
    chart = new FlameChart(loaded.profile, state.threshold);
    chartFor = loaded.profile;
  }
  const c = chart;
  requestAnimationFrame(() => c.schedule());
  return h(
    'div',
    null,
    h('div', { class: 'panel-head' }, h('span', { class: 'muted' }, 'Top strip: script tick duration per frame (', h('span', { class: 'accent' }, 'red'), ' = over threshold). Slices with a red outline spent more than the threshold inside one resource entry.')),
    c.el,
  );
}

function slot(label: string, s: Summary | null, target: 'a' | 'b'): HTMLElement {
  return h(
    'div',
    { class: 'slot' + (s ? ' filled' : '') },
    h('div', { class: 'slot-label' }, label),
    s
      ? h('div', null, h('strong', null, s.fileName), h('div', { class: 'muted small' }, `${fmtInt(s.frames.count)} ticks · avg ${fmtMs(s.frames.avgTickMs)} ms`))
      : h('div', { class: 'muted' }, 'Drop the second profile anywhere on this page.'),
    !isShared()
      ? h('div', { class: 'slot-actions' },
          h('button', { type: 'button', class: 'btn small' + (s ? '' : ' primary'), onclick: () => openPicker(target) }, s ? 'Replace…' : 'Open file…'),
          !s && target === 'b' ? h('button', { type: 'button', class: 'btn small', onclick: () => void loadSample('b', 'sample-after.json') }, 'Load sample “after”') : null,
        )
      : null,
  );
}

function renderCompare(): HTMLElement {
  const a = summaryA()!;
  const b = summaryB();
  const wrap = h('div', null);
  const slots = h('div', { class: 'slots' }, slot('A · before', a, 'a'), slot('B · after', b, 'b'));
  if (b && !isShared()) {
    slots.appendChild(
      h('div', { class: 'slot-tools' },
        h('button', { type: 'button', class: 'btn small', onclick: () => { [state.a, state.b] = [state.b, state.a]; render(); } }, 'Swap A ⇄ B'),
        h('button', { type: 'button', class: 'btn small', onclick: () => { state.b = null; render(); } }, 'Clear B'),
      ),
    );
  }
  wrap.appendChild(slots);
  if (!b) return wrap;

  const cmp = compareSummaries(a, b);
  const deltaCls = (d: number) => (d > 0.0005 ? 'worse' : d < -0.0005 ? 'better' : '');
  wrap.appendChild(
    h('div', { class: 'stats' },
      stat('Avg script tick', `${fmtMs(cmp.frames.aAvgTickMs)} → ${fmtMs(cmp.frames.bAvgTickMs)} ms`, `${fmtSigned(cmp.frames.deltaMs)} ms (${fmtPct(cmp.frames.deltaPct, true)})`, cmp.frames.deltaMs > 0),
      stat('Sum of resources / tick', `${fmtMs(cmp.totals.aMs)} → ${fmtMs(cmp.totals.bMs)} ms`, `${fmtSigned(cmp.totals.deltaMs)} ms (${fmtPct(cmp.totals.deltaPct, true)})`, cmp.totals.deltaMs > 0),
      stat('Worst tick', `${fmtMs(a.frames.maxTickMs)} → ${fmtMs(b.frames.maxTickMs)} ms`),
    ),
  );
  type Row = CompareRow & { absDelta: number };
  const rows: Row[] = cmp.rows.map((r) => ({ ...r, absDelta: Math.abs(r.deltaMs) }));
  const cols: Column<Row>[] = [
    { key: 'name', label: 'Resource', value: (r) => r.name, render: (r) => h('span', null, r.name, r.status !== 'both' ? h('span', { class: 'badge small' }, r.status === 'added' ? 'only in B' : 'only in A') : null) },
    { key: 'aMs', label: 'A avg/tick', numeric: true, value: (r) => r.aMs, render: (r) => fmtMs(r.aMs, 3) },
    { key: 'bMs', label: 'B avg/tick', numeric: true, value: (r) => r.bMs, render: (r) => fmtMs(r.bMs, 3) },
    { key: 'absDelta', label: 'Δ ms', numeric: true, value: (r) => r.absDelta, render: (r) => fmtSigned(r.deltaMs), cellClass: (r) => deltaCls(r.deltaMs), title: 'B minus A, average ms per tick (sorted by magnitude)' },
    { key: 'deltaPct', label: 'Δ %', numeric: true, value: (r) => r.deltaPct ?? Infinity, render: (r) => fmtPct(r.deltaPct, true), cellClass: (r) => deltaCls(r.deltaMs) },
    { key: 'aMaxTickMs', label: 'A max tick', numeric: true, value: (r) => r.aMaxTickMs, render: (r) => fmtMs(r.aMaxTickMs) },
    { key: 'bMaxTickMs', label: 'B max tick', numeric: true, value: (r) => r.bMaxTickMs, render: (r) => fmtMs(r.bMaxTickMs) },
  ];
  wrap.appendChild(h('p', { class: 'muted small' }, 'Compared per tick, so recordings of different lengths are comparable. Negative Δ = faster in B.'));
  wrap.appendChild(renderTable({ columns: cols, rows, sort: state.sort.compare, onSort: sortHandler('compare') }));
  return wrap;
}

// ------------------------------------------------------------------ boot
render();
void readHash();
