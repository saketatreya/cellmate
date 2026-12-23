/**
 * Project memory in the browser: findings whose evidence changed, and the Runs and
 * Findings sections of the Research Drawer. The records live on the server
 * (server/memory.py, `.cellmate/runs.jsonl` and `.cellmate/findings.jsonl`).
 */
import { CodeCell } from '@jupyterlab/cells';

import { differingKeys, el, lowerIsBetter, numericMetrics, outputHash } from './util';
import type { NotebookAgent } from './agent';

export interface IRun {
  id: string;
  at: string;
  name: string;
  metrics: Record<string, any>;
  config: Record<string, any>;
  notes?: string;
  notebook?: string;
  cell_id?: string;
  git?: { commit: string; dirty: boolean };
}

export interface IEvidence {
  cell_id: string;
  count: number | null;
  hash: string;
  num?: number;
}

export interface IFinding {
  id: string;
  at: string;
  kind: 'result' | 'ruled_out' | 'open_question';
  note: string;
  notebook?: string;
  evidence: IEvidence[];
  status: 'current' | 'changed' | 'gone';
}

export interface IMemory {
  runs: IRun[];
  findings: IFinding[];
}

const KIND_LABEL: Record<string, string> = { result: 'Result', ruled_out: 'Ruled out', open_question: 'Open question' };
function fmt(v: any): string {
  if (typeof v === 'number') {
    return Math.abs(v) >= 1000 || v === Math.round(v) ? String(v) : v.toPrecision(4).replace(/\.?0+$/, '');
  }
  return v === undefined || v === null ? '—' : String(v);
}

/** Checks this notebook's findings against its cells and reports changed or deleted evidence. */
export class ProjectMemory {
  private timer: number | null = null;

  constructor(private readonly agent: NotebookAgent) {}

  /** Debounced: after runs and edits, and whenever the server sends new memory. */
  check(): void {
    if (this.timer !== null) {
      window.clearTimeout(this.timer);
    }
    this.timer = window.setTimeout(() => {
      this.timer = null;
      this.checkNow();
    }, 400);
  }

  /** The evidence records for cells of this notebook (finding_evidence). */
  evidenceFor(ids: string[]): { evidence: IEvidence[]; missing: string[] } {
    const evidence: IEvidence[] = [];
    const missing: string[] = [];
    for (const id of ids) {
      const c = this.agent.cellById(String(id));
      if (!c) {
        missing.push(String(id));
        continue;
      }
      const code = c.model.type === 'code' ? (c as CodeCell) : null;
      evidence.push({
        cell_id: c.model.id,
        count: code ? code.model.executionCount : null,
        hash: code ? outputHash(code.model.outputs.toJSON() as any[]) : outputHash([{ text: c.model.sharedModel.getSource() }]),
        num: this.agent.indexOf(c.model.id) + 1
      });
    }
    return { evidence, missing };
  }

  private checkNow(): void {
    if (!this.agent.contextReady) {
      return;
    }
    const path = this.agent.path;
    const updates: Record<string, string> = {};
    for (const f of this.agent.conn.memory.findings) {
      if (f.notebook !== path || !f.evidence?.length) {
        continue;
      }
      let status: IFinding['status'] = 'current';
      for (const e of f.evidence) {
        const now = this.evidenceFor([e.cell_id]);
        if (now.missing.length) {
          status = 'gone';
          break;
        }
        if (now.evidence[0].hash !== e.hash) {
          status = 'changed';
        }
      }
      if (status !== f.status) {
        updates[f.id] = status;
      }
    }
    if (Object.keys(updates).length) {
      this.agent.conn.send({ type: 'finding_status', updates });
    }
  }
}

export interface IMemoryActions {
  jumpTo: (path: string, cellId?: string) => void;
  deleteRun: (r: IRun) => void;
  deleteFinding: (f: IFinding) => void;
}

/** UI state of the Runs section, kept by the Drawer across re-renders. */
export interface IRunsView {
  selected: Set<string>;
  metric: string;
  showAll: boolean;
}

export function renderFindings(host: HTMLElement, findings: IFinding[], actions: IMemoryActions): void {
  host.textContent = '';
  if (!findings.length) {
    host.append(
      el('div', 'mate-drawer-empty', 'Results, ruled-out ideas and open questions the agent logs (log_finding), linked to the cells that show them.')
    );
    return;
  }
  for (const f of [...findings].reverse()) {
    const row = el('div', `mate-finding mate-finding-${f.status}`);
    const top = el('div', 'mate-finding-top');
    top.append(el('span', `mate-finding-kind mate-kind-${f.kind}`, KIND_LABEL[f.kind] || f.kind));
    if (f.status === 'changed') {
      top.append(el('span', 'mate-finding-flag', 'evidence changed'));
    } else if (f.status === 'gone') {
      top.append(el('span', 'mate-finding-flag mate-gone', 'evidence deleted'));
    }
    const del = el('button', 'mate-link', '×');
    del.type = 'button';
    del.title = 'Delete this finding (the lab notes keep their line)';
    del.addEventListener('click', e => {
      e.stopPropagation();
      actions.deleteFinding(f);
    });
    top.append(del);
    const note = el('button', 'mate-finding-note', f.note);
    note.type = 'button';
    note.title = f.evidence.length ? 'Show the evidence' : 'Open the notebook';
    note.addEventListener('click', () => f.notebook && actions.jumpTo(f.notebook, f.evidence[0]?.cell_id));
    const ev = f.evidence.map(e => (e.count !== null && e.count !== undefined ? `[${e.count}]` : `cell ${e.num ?? '?'}`)).join(' ');
    const metaLine = el('div', 'mate-finding-meta', [f.notebook, ev, f.at.slice(0, 10)].filter(Boolean).join(' · '));
    if (f.status !== 'current') {
      metaLine.title =
        f.status === 'changed'
          ? "The cited cells' outputs differ from when this was logged. Check that it still holds."
          : 'A cited cell was deleted.';
    }
    row.append(top, note, metaLine);
    host.append(row);
  }
}

export function renderRuns(host: HTMLElement, runs: IRun[], view: IRunsView, actions: IMemoryActions, rerender: () => void): void {
  host.textContent = '';
  if (!runs.length) {
    host.append(el('div', 'mate-drawer-empty', 'Experiment runs the agent logs (log_run): configs and metrics, comparable across notebooks.'));
    return;
  }
  const metrics = numericMetrics(runs);
  if (!view.metric || !metrics.includes(view.metric)) {
    view.metric = metrics[0] || '';
  }
  const m = view.metric;
  const lower = lowerIsBetter(m);
  const tools = el('div', 'mate-runs-tools');
  if (metrics.length) {
    const sel = el('select', 'mate-runs-metric');
    sel.title = 'Metric to show and rank by';
    for (const k of metrics) {
      const o = el('option', '', `${k} ${lowerIsBetter(k) ? '↓' : '↑'}`);
      o.value = k;
      o.selected = k === m;
      sel.append(o);
    }
    sel.addEventListener('change', () => {
      view.metric = sel.value;
      rerender();
    });
    tools.append(sel);
  }
  if (view.selected.size) {
    const clear = el('button', 'mate-link', `Clear selection (${view.selected.size})`);
    clear.type = 'button';
    clear.addEventListener('click', () => {
      view.selected.clear();
      rerender();
    });
    tools.append(clear);
  } else {
    tools.append(el('span', 'mate-runs-hint', 'Tick two or more to compare'));
  }
  host.append(tools);

  const vals = runs.map(r => r.metrics?.[m]).filter((v): v is number => typeof v === 'number');
  const best = vals.length ? (lower ? Math.min(...vals) : Math.max(...vals)) : undefined;
  const lo = Math.min(0, ...vals);
  const hi = Math.max(...vals, lo + 1e-12);
  const ordered = [...runs].reverse();
  const shown = view.showAll ? ordered : ordered.slice(0, 15);
  const list = el('div', 'mate-runs-list');
  for (const r of shown) {
    const row = el('div', 'mate-run' + (view.selected.has(r.id) ? ' mate-run-selected' : ''));
    const cb = el('input', 'mate-run-check');
    cb.type = 'checkbox';
    cb.checked = view.selected.has(r.id);
    cb.title = 'Select to compare';
    cb.addEventListener('change', () => {
      if (cb.checked) {
        view.selected.add(r.id);
      } else {
        view.selected.delete(r.id);
      }
      rerender();
    });
    const name = el('button', 'mate-run-name', r.name);
    name.type = 'button';
    name.title = [r.notebook, r.at.replace('T', ' '), r.git ? `git ${r.git.commit}${r.git.dirty ? ' (uncommitted changes)' : ''}` : '', r.notes]
      .filter(Boolean)
      .join('\n');
    name.addEventListener('click', () => r.notebook && actions.jumpTo(r.notebook, r.cell_id));
    const v = r.metrics?.[m];
    const val = el('span', 'mate-run-val' + (v !== undefined && v === best ? ' mate-run-best' : ''), fmt(v));
    const bar = el('span', 'mate-run-bar');
    if (typeof v === 'number') {
      const fill = el('span', 'mate-run-fill');
      fill.style.width = `${Math.max(2, ((v - lo) / (hi - lo)) * 100)}%`;
      bar.append(fill);
    }
    const del = el('button', 'mate-link', '×');
    del.type = 'button';
    del.title = 'Delete this run from the registry';
    del.addEventListener('click', () => actions.deleteRun(r));
    row.append(cb, name, bar, val, del);
    list.append(row);
  }
  host.append(list);
  if (ordered.length > shown.length) {
    const more = el('button', 'mate-link', `Show all ${ordered.length}`);
    more.type = 'button';
    more.addEventListener('click', () => {
      view.showAll = true;
      rerender();
    });
    host.append(more);
  }

  const picked = runs.filter(r => view.selected.has(r.id));
  if (picked.length >= 2) {
    host.append(compareTable(picked, metrics));
  }
}

function compareTable(runs: IRun[], metrics: string[]): HTMLElement {
  const wrap = el('div', 'mate-runs-compare');
  const table = el('table', 'mate-compare-table');
  const head = el('tr');
  head.append(el('th', '', ''));
  for (const r of runs) {
    head.append(el('th', '', r.name));
  }
  table.append(head);
  const section = (label: string) => {
    const tr = el('tr', 'mate-compare-section');
    const td = el('td', '', label);
    td.colSpan = runs.length + 1;
    tr.append(td);
    table.append(tr);
  };
  const keys = differingKeys(runs);
  section(keys.length ? 'Config (what differs)' : 'Config: identical');
  for (const k of keys) {
    const tr = el('tr');
    tr.append(el('td', 'mate-compare-key', k));
    for (const r of runs) {
      tr.append(el('td', '', fmt(r.config?.[k])));
    }
    table.append(tr);
  }
  section('Metrics');
  for (const k of metrics.filter(k => runs.some(r => typeof r.metrics?.[k] === 'number'))) {
    const tr = el('tr');
    tr.append(el('td', 'mate-compare-key', `${k} ${lowerIsBetter(k) ? '↓' : '↑'}`));
    const vs = runs.map(r => r.metrics?.[k]).filter((v): v is number => typeof v === 'number');
    const best = lowerIsBetter(k) ? Math.min(...vs) : Math.max(...vs);
    for (const r of runs) {
      const v = r.metrics?.[k];
      tr.append(el('td', v === best && vs.length > 1 ? 'mate-run-best' : '', fmt(v)));
    }
    table.append(tr);
  }
  wrap.append(table);
  return wrap;
}
