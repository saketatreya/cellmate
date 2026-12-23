/**
 * Live staleness: flags cells whose outputs no longer match what they depend on.
 *
 * Every cell run is reported to the server (server/dataflow.py), which works out which
 * cells read a name that a cell above them has since redefined, read from a stale cell,
 * or read a file that changed on disk. Those cells get a tag with Re-run and
 * "Re-run all stale", and the agent is told about them in its context.
 *
 * Part of one notebook's NotebookAgent (agent.ts), which owns the shared state.
 */
import { Cell, CodeCell } from '@jupyterlab/cells';

import { el } from './util';
import type { NotebookAgent } from './agent';

export interface IStaleWhy {
  kind: 'changed' | 'upstream' | 'file';
  /** Names it reads that changed (changed) or come from a stale cell (upstream). */
  names: string[];
  /** Ids of the cells responsible. */
  by: string[];
  /** Files it reads that changed on disk, relative to the project. */
  files?: string[];
}

export class Dataflow {
  stale = new Map<string, IStaleWhy>();
  private rerunning = false;

  constructor(private readonly agent: NotebookAgent) {}

  private codeCells(): { id: string; source: string }[] {
    return this.agent.nb.widgets
      .filter(w => w.model.type === 'code')
      .map(w => ({ id: w.model.id, source: w.model.sharedModel.getSource() }));
  }

  /** A code cell finished running (researcher, agent, or a Re-run button). */
  ran(cell: Cell): void {
    if (cell.model.type !== 'code') {
      return;
    }
    this.agent.conn.send({
      type: 'flow',
      nb: this.agent.nbid,
      ran: { id: cell.model.id, source: cell.model.sharedModel.getSource() },
      cells: this.codeCells()
    });
  }

  /** Recheck (files may have changed); `reset` after a kernel restart forgets all runs. */
  refresh(reset = false): void {
    if (reset) {
      this.update({});
    }
    this.agent.conn.send({ type: 'flow', nb: this.agent.nbid, reset: reset || undefined, cells: this.codeCells() });
  }

  /** The server's answer: {cell id: why}. */
  update(stale: Record<string, IStaleWhy>): void {
    const touched = new Set([...this.stale.keys(), ...Object.keys(stale)]);
    this.stale = new Map(Object.entries(stale || {}));
    for (const id of touched) {
      const c = this.agent.cellById(id);
      if (c && c.model.type === 'code') {
        this.agent.decor.updateOutputActions(c as CodeCell);
      }
    }
    this.agent.onChanged();
  }

  private runLabel(id: string): string {
    const c = this.agent.cellById(id);
    const n = c && c.model.type === 'code' ? (c as CodeCell).model.executionCount : null;
    return n !== null && n !== undefined ? `[${n}]` : `cell ${this.agent.indexOf(id) + 1}`;
  }

  /** Short tag text, e.g. "x changed by [7]". */
  label(why: IStaleWhy): string {
    const names = (ns: string[]) => (ns.length > 3 ? `${ns.slice(0, 3).join(', ')}…` : ns.join(', '));
    if (why.kind === 'changed') {
      return `${names(why.names)} changed by ${why.by.map(b => this.runLabel(b)).join(', ')}`;
    }
    if (why.kind === 'file') {
      const f = why.files || [];
      return `${f.length === 1 ? f[0].split('/').pop() : `${f.length} files`} changed on disk`;
    }
    return `uses ${names(why.names)} from ${why.by.map(b => this.runLabel(b)).join(', ')}`;
  }

  /** Longer explanation for tooltips and the agent's context. */
  explain(id: string, why: IStaleWhy): string {
    const me = this.runLabel(id);
    if (why.kind === 'changed') {
      return `${me} read ${why.names.join(', ')}, which ${why.by.map(b => this.runLabel(b)).join(', ')} redefined after it ran`;
    }
    if (why.kind === 'file') {
      return `${me} read ${(why.files || []).join(', ')}, which changed on disk after it ran`;
    }
    return `${me} read ${why.names.join(', ')} from ${why.by.map(b => this.runLabel(b)).join(', ')}, which is itself out of date`;
  }

  /** For the agent: one line per stale cell. */
  contextLines(): string[] {
    const out: string[] = [];
    for (const w of this.agent.nb.widgets) {
      const why = this.stale.get(w.model.id);
      if (why) {
        out.push(`[cell ${w.model.id.slice(0, 8)}] ${this.explain(w.model.id, why)}`);
      }
    }
    return out;
  }

  /** Re-run every stale cell, top to bottom (later ones usually become stale because of earlier ones). */
  async rerunAll(): Promise<void> {
    if (this.rerunning) {
      return;
    }
    this.rerunning = true;
    try {
      // a cell's turn can come up only after the cells above it ran, so walk in notebook order
      // and re-read the stale set as it shrinks
      const done = new Set<string>();
      for (;;) {
        const next = this.agent.nb.widgets.find(w => this.stale.has(w.model.id) && !done.has(w.model.id));
        if (!next) {
          break;
        }
        done.add(next.model.id);
        const ok = await this.agent.rerunCell(next as CodeCell);
        if (!ok) {
          break;
        }
        await new Promise(r => setTimeout(r, 150)); // the server's reply updates this.stale
      }
    } finally {
      this.rerunning = false;
    }
  }

  /** The tag shown in a stale cell's output actions. */
  renderTag(cell: CodeCell, why: IStaleWhy): HTMLElement {
    const wrap = el('span', 'mate-stale-mod mate-flow-stale');
    const tag = el('span', 'mate-stale-tag', `Out of date: ${this.label(why)} · `);
    tag.title = `${this.explain(cell.model.id, why)}. Its output and the variables it made may not match. Re-run it.`;
    wrap.append(tag);
    const rerun = el('button', 'mate-link mate-link-strong', 'Re-run');
    rerun.type = 'button';
    rerun.title = 'Run this cell again';
    rerun.addEventListener('click', () => void this.agent.rerunCell(cell));
    wrap.append(rerun);
    if (this.stale.size > 1) {
      // strong like Re-run, so it stays visible when the cell isn't hovered
      const all = el('button', 'mate-link mate-link-strong', `Re-run all ${this.stale.size}`);
      all.type = 'button';
      all.title = 'Run every out-of-date cell again, top to bottom';
      all.addEventListener('click', () => void this.rerunAll());
      wrap.append(el('span', 'mate-stale-tag', ' · '), all);
    }
    return wrap;
  }
}
