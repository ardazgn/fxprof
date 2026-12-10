import { h } from './dom.ts';

export interface Column<T> {
  key: string;
  label: string;
  title?: string;
  numeric?: boolean;
  /** sort value */
  value: (row: T) => number | string;
  /** cell content (defaults to value) */
  render?: (row: T) => Node | string;
  cellClass?: (row: T) => string | undefined;
}

export interface SortState {
  key: string;
  dir: 1 | -1;
}

export interface TableOptions<T> {
  columns: Column<T>[];
  rows: T[];
  sort: SortState;
  onSort: (s: SortState) => void;
  rowClass?: (row: T) => string | undefined;
  /** If provided, rows are clickable and toggle an expansion row with this content. */
  expand?: (row: T) => Node | null;
  rowKey?: (row: T) => string;
  expanded?: Set<string>;
  empty?: string;
}

export function sortRows<T>(rows: T[], columns: Column<T>[], sort: SortState): T[] {
  const col = columns.find((c) => c.key === sort.key) ?? columns[0];
  return [...rows].sort((a, b) => {
    const va = col.value(a);
    const vb = col.value(b);
    const c = typeof va === 'number' && typeof vb === 'number' ? va - vb : String(va).localeCompare(String(vb));
    return c * sort.dir;
  });
}

export function renderTable<T>(o: TableOptions<T>): HTMLElement {
  const rows = sortRows(o.rows, o.columns, o.sort);
  const head = h(
    'tr',
    null,
    o.columns.map((c) => {
      const active = c.key === o.sort.key;
      const arrow = active ? (o.sort.dir === 1 ? ' ▲' : ' ▼') : '';
      return h(
        'th',
        {
          class: (c.numeric ? 'num ' : '') + (active ? 'sorted' : ''),
          title: c.title,
          'aria-sort': active ? (o.sort.dir === 1 ? 'ascending' : 'descending') : 'none',
        },
        h(
          'button',
          {
            type: 'button',
            class: 'th-btn',
            onclick: () => o.onSort({ key: c.key, dir: active ? (o.sort.dir === 1 ? -1 : 1) : c.numeric ? -1 : 1 }),
          },
          c.label + arrow,
        ),
      );
    }),
  );
  const body = h('tbody');
  if (!rows.length) {
    body.appendChild(h('tr', null, h('td', { colspan: o.columns.length, class: 'empty' }, o.empty ?? 'Nothing to show.')));
  }
  for (const r of rows) {
    const key = o.rowKey?.(r) ?? '';
    const isOpen = !!o.expand && !!o.expanded?.has(key);
    const tr = h(
      'tr',
      { class: [o.rowClass?.(r), o.expand ? 'clickable' : '', isOpen ? 'open' : ''].filter(Boolean).join(' ') || undefined },
      o.columns.map((c) =>
        h('td', { class: [c.numeric ? 'num' : '', c.cellClass?.(r)].filter(Boolean).join(' ') || undefined }, c.render ? c.render(r) : String(c.value(r))),
      ),
    );
    body.appendChild(tr);
    if (o.expand) {
      tr.tabIndex = 0;
      const toggle = () => {
        if (!o.expanded) return;
        if (o.expanded.has(key)) o.expanded.delete(key);
        else o.expanded.add(key);
        const next = tr.nextElementSibling;
        if (next?.classList.contains('expansion')) {
          next.remove();
          tr.classList.remove('open');
        } else {
          const content = o.expand!(r);
          if (content) {
            tr.after(h('tr', { class: 'expansion' }, h('td', { colspan: o.columns.length }, content)));
            tr.classList.add('open');
          }
        }
      };
      tr.addEventListener('click', toggle);
      tr.addEventListener('keydown', (e) => {
        if (e.key === 'Enter' || e.key === ' ') {
          e.preventDefault();
          toggle();
        }
      });
      if (isOpen) {
        const content = o.expand(r);
        if (content) body.appendChild(h('tr', { class: 'expansion' }, h('td', { colspan: o.columns.length }, content)));
      }
    }
  }
  return h('div', { class: 'table-wrap' }, h('table', { class: 'data' }, h('thead', null, head), body));
}
