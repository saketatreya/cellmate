/**
 * Everything drawn on cells: request footers, live status, steps, folding, output actions, fix bars.
 *
 * Part of one notebook's NotebookAgent (agent.ts), which owns the shared state.
 */
import { InputDialog, Notification } from '@jupyterlab/apputils';
import { Cell, CodeCell } from '@jupyterlab/cells';

import { agentLabel } from './catalog';
import { IModuleEditRecord, el, extractPythonSignatures, formatTelemetryPill, meta, setMeta, slugify } from './util';
import { IActivity, Turn, secs, latestThoughtLine } from './turn';
import { planSummary } from './plan';
import type { NotebookAgent } from './agent';

export class Decorations {
  /** Requests whose plan is shown in full. */
  private plansOpen = new Set<string>();

  constructor(private readonly agent: NotebookAgent) {}

  private decoratePending = false;

  private renameOffered = false;

  private watched = new WeakSet<CodeCell>();

  // ---- folding & drawer integration --------------------------------------------

  private foldableCellsOf(promptCell: Cell): string[] {
    const m = meta(promptCell);
    const valid = (m.cells || []).filter(id => this.agent.indexOf(id) >= 0);
    if (valid.length <= 1) {
      return valid.filter(id => this.agent.cellById(id)?.model.type === 'code');
    }
    const last = this.agent.cellById(valid[valid.length - 1]);
    // Keep the turn's concluding markdown note visible when folded so findings still read cleanly
    if (last && last.model.type === 'markdown' && meta(last).note) {
      return valid.slice(0, -1);
    }
    return valid;
  }

  toggleFold(promptCell: Cell): void {
    const m = meta(promptCell);
    setMeta(promptCell, { folded: !m.folded });
    this.decorateAll();
    this.agent.onChanged();
  }

  hasFoldableTurns(): { any: boolean; allFolded: boolean } {
    const prompts = this.agent.nb.widgets.filter(w => meta(w).role === 'prompt' && this.foldableCellsOf(w).length > 0);
    return {
      any: prompts.length > 0,
      allFolded: prompts.length > 0 && prompts.every(w => !!meta(w).folded)
    };
  }

  toggleFoldAll(): void {
    const info = this.hasFoldableTurns();
    const targetFold = !info.allFolded;
    for (const w of this.agent.nb.widgets) {
      if (meta(w).role === 'prompt' && this.foldableCellsOf(w).length > 0) {
        setMeta(w, { folded: targetFold });
      }
    }
    this.decorateAll();
    this.agent.onChanged();
  }

  // ---- how it looks ------------------------------------------------------------

  scheduleDecorate(): void {
    if (this.decoratePending) {
      return;
    }
    this.decoratePending = true;
    requestAnimationFrame(() => {
      this.decoratePending = false;
      this.decorateAll();
      this.agent.onChanged();
    });
  }

  decorateAll(): void {
    const ws = this.agent.nb.widgets;
    const foldedIds = new Set<string>();
    const nextPrompts = new Map<string, { turn: string; modules?: IModuleEditRecord[] }>();
    for (const w of ws) {
      const m = meta(w);
      if (m.role === 'prompt') {
        nextPrompts.set(w.model.id, { turn: m.turn || '', modules: m.modules });
        if (m.folded) {
          for (const id of this.foldableCellsOf(w)) {
            foldedIds.add(id);
          }
        }
      }
    }
    this.agent.knownPromptTurns = nextPrompts;
    ws.forEach((c, i) => this.decorate(c, i, foldedIds));
  }

  decorate(cell: Cell, i: number, foldedIds?: Set<string>): void {
    if (i < 0) {
      return;
    }
    const ws = this.agent.nb.widgets;
    const m = meta(cell);
    const turn = m.role ? m.turn : undefined;
    // Look ahead past any folded sibling cells to see if the visible thread continues
    let continues = false;
    if (turn) {
      for (let k = i + 1; k < ws.length; k++) {
        const km = meta(ws[k]);
        if (km.role === 'agent' && km.turn === turn) {
          if (!foldedIds?.has(ws[k].model.id)) {
            continues = true;
            break;
          }
        } else {
          break;
        }
      }
    }
    const live = !!turn && this.agent.turn?.id === turn;
    cell.toggleClass('mate-request', m.role === 'prompt');
    cell.toggleClass('mate-verify-request', m.role === 'prompt' && m.kind === 'verify');
    cell.toggleClass('mate-agent', m.role === 'agent');
    cell.toggleClass('mate-thread', !!m.role);
    cell.toggleClass('mate-thread-end', !!m.role && !continues);
    cell.toggleClass('mate-thread-live', live);
    cell.toggleClass('mate-folded-cell', !!foldedIds?.has(cell.model.id));
    cell.toggleClass('mate-target-live', !!this.agent.turn && this.agent.turn.target === cell.model.id && !this.agent.turn.promptId);
    if (m.role === 'prompt') {
      this.renderRequest(cell);
    } else {
      this.agent.slot(cell, 'footer')?.querySelector(':scope > .mate-meta')?.remove();
      this.agent.slot(cell, 'footer')?.querySelector(':scope > .mate-mod-cards')?.remove();
      this.agent.slot(cell, 'footer')?.querySelector(':scope > .mate-steps')?.remove();
      for (const s of ['draft', 'working', 'waiting', 'stopping', 'ok', 'stopped', 'undone', 'error']) {
        cell.removeClass(`mate-state-${s}`);
      }
    }
    if (cell.model.type === 'code') {
      this.watchOutputs(cell as CodeCell);
      this.agent.pyModules.renderHelperStub(cell as CodeCell);
      this.updateFixBar(cell as CodeCell);
      this.updateOutputActions(cell as CodeCell);
    } else {
      cell.removeClass('mate-helper-folded');
      this.agent.slot(cell, 'header')?.querySelector(':scope > .mate-helper-stub')?.remove();
    }
  }

  /** Status text for the running turn: [what, elapsed]. */
  private liveStatus(t: Turn): [string, string] {
    let what: string;
    if (t.stopping) {
      what = 'Stopping';
    } else if (t.waiting) {
      what = this.agent.currentWait(t)?.what ?? 'Waiting for you';
    } else if (t.executing) {
      what = t.live.startsWith('Looking at') ? t.live : 'Running a cell';
    } else if (t.live) {
      what = t.live;
    } else {
      const snippet = latestThoughtLine(t.thought);
      what = snippet ? `Thinking — “${snippet}”` : 'Thinking';
    }
    return [what, t.waiting ? '' : secs(Date.now() - t.started)];
  }

  renderLive(): void {
    const t = this.agent.turn;
    if (!t) {
      this.agent.askLine.setRunning(false);
      return;
    }
    const [what, time] = this.liveStatus(t);
    const who = agentLabel(this.agent.conn.agents, t.agent);
    this.agent.askLine.setRunning(
      true,
      `${who}: ${what}${time ? `  ${time}` : ''}`,
      t.waiting ? { label: 'Show', title: 'Scroll to what is waiting for you', run: () => this.agent.showWaiting() } : null
    );
    if (t.promptId) {
      const p = this.agent.cellById(t.promptId);
      if (p) {
        this.renderRequest(p);
      }
    } else if (t.target) {
      const tc = this.agent.cellById(t.target);
      const host = tc && this.agent.slot(tc, 'header');
      if (tc && host) {
        tc.addClass('mate-target-live');
        let bar = host.querySelector(':scope > .mate-bar-live') as HTMLElement | null;
        if (t.waiting) {
          bar?.remove();
          return;
        }
        if (!bar) {
          bar = el('div', 'mate-bar mate-bar-live');
          host.prepend(bar);
        }
        bar.textContent = '';
        bar.append(el('span', 'mate-bar-text', `${who}: ${what}`), el('span', 'mate-elapsed', time));
        const stop = el('button', 'mate-link', 'Stop');
        stop.addEventListener('click', () => this.agent.stop());
        bar.append(stop);
      }
    }
  }

  requestState(cell: Cell): string {
    const m = meta(cell);
    const t = this.agent.turn && this.agent.turn.promptId === cell.model.id ? this.agent.turn : null;
    if (t) {
      return t.stopping ? 'stopping' : t.waiting ? 'waiting' : 'working';
    }
    if (m.sent === undefined) {
      return 'draft';
    }
    return m.status || 'ok';
  }

  private renderRequest(cell: Cell): void {
    const host = this.agent.slot(cell, 'footer');
    if (!host) {
      return;
    }
    const m = meta(cell);
    const t = this.agent.turn && this.agent.turn.promptId === cell.model.id ? this.agent.turn : null;
    const state = this.requestState(cell);
    for (const s of ['draft', 'working', 'waiting', 'stopping', 'ok', 'stopped', 'undone', 'error']) {
      cell.toggleClass(`mate-state-${s}`, s === state);
    }
    let line = host.querySelector(':scope > .mate-meta') as HTMLElement | null;
    if (!line) {
      line = el('div', 'mate-meta');
      host.prepend(line);
    }
    line.textContent = '';
    const who = agentLabel(this.agent.conn.agents, m.agent || 'claude');
    const button = (text: string, title: string, fn: () => void, cls = 'mate-link') => {
      const b = el('button', cls, text);
      b.type = 'button';
      b.title = title;
      b.addEventListener('click', e => {
        e.stopPropagation();
        fn();
      });
      line!.append(b);
    };
    if (t) {
      const [what, time] = this.liveStatus(t);
      line.append(el('span', 'mate-meta-text', `${who}: ${what}`), el('span', 'mate-elapsed', time));
      if (t.waiting) {
        button('Show', 'Scroll to what is waiting for you', () => this.agent.showWaiting(), 'mate-link mate-link-strong');
      }
      button('Stop', 'Stop the agent and interrupt its running cell', () => this.agent.stop());
    } else if (state === 'draft') {
      line.append(el('span', 'mate-meta-text', `A request for ${who}, not sent yet.`));
      button('Send', 'Send it (or press Shift+Enter in the cell)', () => {
        const src = cell.model.sharedModel.getSource().trim();
        if (src) {
          void this.agent.ask(src, { fromCell: cell, target: m.target });
        }
      });
    } else {
      const n = (m.cells || []).length;
      const foldable = this.foldableCellsOf(cell);
      const desc =
        state === 'error'
          ? `${who} stopped: ${m.error || 'an error'}`
          : state === 'stopped'
            ? 'Stopped.'
            : state === 'undone'
              ? 'Undone.'
              : `${m.model || who}, ${m.elapsed !== undefined ? secs(m.elapsed * 1000) : ''}${n ? `, ${n} cell${n > 1 ? 's' : ''}` : ''}`;
      line.append(el('span', 'mate-meta-text', desc));

      if (foldable.length > 0) {
        button(
          m.folded ? `Expand (${foldable.length} hidden)` : 'Collapse',
          m.folded ? 'Show the intermediate cells of this turn' : 'Fold intermediate cells into this request',
          () => this.toggleFold(cell),
          m.folded ? 'mate-link mate-link-strong' : 'mate-link'
        );
      }

      const activity = this.agent.lastActivity.get(cell.model.id) ?? (m.warnings || []).map(w => ({ title: w, warn: true }));
      const thought = m.thought || '';
      if (activity.length || thought) {
        const warns = activity.filter(a => a.warn).length;
        const label = activity.length
          ? `${activity.length} step${activity.length > 1 ? 's' : ''}${warns ? `, ${warns} to check` : ''}`
          : 'Reasoning';
        button(
          label,
          'Reasoning and what the agent checked along the way',
          () => this.toggleSteps(cell, activity, thought),
          warns ? 'mate-link mate-warn' : 'mate-link'
        );
      }
      if (!this.agent.turn) {
        if (state === 'ok' && m.kind !== 'verify' && (n > 0 || Object.keys(m.edits || {}).length > 0)) {
          const rev = this.agent.reviewerFor(m.agent || 'claude');
          button(
            rev.cross ? `Verify with ${rev.label}` : 'Verify',
            `${rev.label} independently audits shapes, leakage, NaNs, and assumptions via peek()`,
            () => this.agent.verifyTurn(cell)
          );
        }
        const createdIds = (m.cells || []).filter(id => this.agent.indexOf(id) >= 0);
        const endId = createdIds.length ? createdIds[createdIds.length - 1] : cell.model.id;
        const endIdx = this.agent.timeline.endIndexOfTurn(cell);
        if (endIdx >= 0 && endIdx < this.agent.nb.widgets.length - 1) {
          button(
            'Rewind here',
            'Keep through this turn, delete all cells/turns below it, and reset agent context to this point',
            () => this.agent.timeline.rewindAfter(cell.model.id)
          );
        }
        button('Fork', 'Branch a new notebook containing everything up to the end of this turn', () =>
          this.agent.snapshots.forkHere(endId)
        );
        button('Retry', 'Undo this answer and ask again', () => this.agent.timeline.retry(cell));
        if (this.agent.timeline.hasUndoableChanges(m)) {
          button(
            'Undo',
            'Remove cells it added and restore cells or .py modules it edited, moved, or deleted (keeps request)',
            () => this.agent.timeline.undo(cell)
          );
        }
        button(
          'Delete',
          'Delete this request and all its LLM response cells, and purge it from agent context',
          () => this.agent.timeline.deleteTurn(cell.model.id),
          'mate-link mate-link-danger'
        );
      }
    }
    host.querySelector(':scope > .mate-plan')?.remove();
    if (m.plan && m.plan.status === 'approved') {
      const id = cell.model.id;
      const summary = planSummary(m.plan, this.plansOpen.has(id), () => {
        if (!this.plansOpen.delete(id)) {
          this.plansOpen.add(id);
        }
        this.renderRequest(cell);
      });
      line.after(summary);
    }
    const modList = t ? t.modules : m.modules || [];
    this.agent.pyModules.renderModuleCards(host, modList);
  }

  private toggleSteps(cell: Cell, activity: IActivity[], thought = ''): void {
    const host = this.agent.slot(cell, 'footer');
    if (!host) {
      return;
    }
    const open = host.querySelector(':scope > .mate-steps');
    if (open) {
      open.remove();
      return;
    }
    const list = el('div', 'mate-steps');
    if (thought) {
      const d = el('details', 'mate-step');
      d.append(el('summary', '', 'Model reasoning'));
      d.append(el('pre', 'mate-step-out', thought));
      list.append(d);
    }
    for (const a of activity) {
      if (a.code !== undefined) {
        const d = el('details', 'mate-step');
        d.append(el('summary', '', a.title));
        d.append(el('pre', 'mate-step-code', a.code));
        if (a.output) {
          d.append(el('pre', 'mate-step-out', a.output));
        }
        list.append(d);
      } else {
        list.append(el('div', a.warn ? 'mate-step mate-warn' : 'mate-step', a.title));
      }
    }
    host.append(list);
  }

  private watchOutputs(cell: CodeCell): void {
    if (this.watched.has(cell)) {
      return;
    }
    this.watched.add(cell);
    cell.model.outputs.changed.connect(() => {
      this.updateFixBar(cell);
      this.updateOutputActions(cell);
    });
    cell.model.sharedModel.changed.connect((_, change: any) => {
      if (change?.sourceChange && cell.model.executionCount !== null) {
        const ranSrc = this.agent.executedSource.get(cell.model.id);
        if (ranSrc !== undefined) {
          const cur = cell.model.sharedModel.getSource().trim();
          if (cur !== ranSrc) {
            this.agent.staleCells.add(cell.model.id);
          } else {
            this.agent.staleCells.delete(cell.model.id);
          }
          this.updateOutputActions(cell);
        }
      }
    });
  }

  private updateFixBar(cell: CodeCell): void {
    if (cell.isDisposed) {
      return;
    }
    const outputs = cell.model.outputs.toJSON() as any[];
    const err = outputs.find(o => o.output_type === 'error' && o.ename !== 'KeyboardInterrupt');
    const busy = this.agent.turn && (meta(cell).turn === this.agent.turn.id || this.agent.turn.target === cell.model.id);
    const host = this.agent.slot(cell, 'footer');
    if (!host) {
      return;
    }
    let bar = host.querySelector(':scope > .mate-fix');
    if (!err || busy) {
      bar?.remove();
      return;
    }
    if (bar) {
      return;
    }
    bar = el('div', 'mate-fix');
    const who = agentLabel(this.agent.conn.agents, this.agent.choice().agent);
    const fix = el('button', 'mate-link mate-link-strong', `Fix with ${who}`);
    fix.type = 'button';
    fix.title = `${who} proposes a fix as a change to this cell, for you to accept`;
    fix.addEventListener('click', () => void this.agent.ask('Fix the error in this cell.', { target: cell.model.id }));
    const ask = el('button', 'mate-link', 'Ask about it');
    ask.type = 'button';
    ask.title = 'Ctrl/Cmd+K';
    ask.addEventListener('click', () => this.agent.openInline(cell));
    bar.append(fix, ask);
    host.append(bar);
  }

  updateOutputActions(cell: CodeCell): void {
    if (cell.isDisposed) {
      return;
    }
    const host = this.agent.slot(cell, 'footer');
    if (!host) {
      return;
    }
    const outputs = cell.model.outputs.toJSON() as any[];
    const hasErr = outputs.some(o => o.output_type === 'error');
    const pinnable = !hasErr && this.agent.pinboard.extractPinnable(cell) !== null;
    const hasImg = !hasErr && outputs.some(o => o.data?.['image/png'] || o.data?.['image/jpeg'] || o.data?.['image/webp']);
    const isStale = this.agent.staleCells.has(cell.model.id) && cell.model.executionCount !== null;
    const staleMod = this.agent.staleModuleCells.get(cell.model.id);
    const outOfDate = !isStale && cell.model.executionCount !== null ? this.agent.flow.stale.get(cell.model.id) : undefined;
    const telemText = cell.model.executionCount !== null ? formatTelemetryPill(meta(cell).telemetry) : '';
    const src = cell.model.sharedModel.getSource();
    const sigInfo = extractPythonSignatures(src);
    const hasDefs = sigInfo.signatures.length > 0;
    const isHelper = !!meta(cell).helper;
    let bar = host.querySelector(':scope > .mate-out-actions') as HTMLElement | null;
    if (!pinnable && !isStale && !staleMod && !outOfDate && !telemText && !hasDefs) {
      bar?.remove();
      return;
    }
    const isPinned = this.agent.pinboard.pins().some(p => p.cellId === cell.model.id);
    if (!bar) {
      bar = el('div', 'mate-out-actions');
      host.append(bar);
    }
    bar.textContent = '';
    if (telemText) {
      const tSpan = el('span', 'mate-telemetry-pill', telemText);
      tSpan.title = 'Last execution runtime' + (telemText.includes('VRAM') ? ' and CUDA VRAM' : '');
      bar.append(tSpan);
    }
    if (isStale) {
      const staleTag = el(
        'span',
        'mate-stale-tag',
        `Edited since [${cell.model.executionCount}]`
      );
      staleTag.title = 'Code changed after this cell last ran; re-run so outputs and kernel variables match.';
      bar.append(staleTag);
    }
    if (staleMod) {
      const modWrap = el('span', 'mate-stale-mod');
      modWrap.append(
        el('span', 'mate-stale-tag', `${staleMod} updated since [${cell.model.executionCount ?? '?'}] · `)
      );
      const rerunBtn = el('button', 'mate-link mate-link-strong', 'Re-run');
      rerunBtn.type = 'button';
      rerunBtn.title = `Reload ${staleMod} and re-execute this cell`;
      rerunBtn.addEventListener('click', () => void this.agent.rerunCell(cell));
      modWrap.append(rerunBtn);
      bar.append(modWrap);
    } else if (outOfDate) {
      bar.append(this.agent.flow.renderTag(cell, outOfDate));
    }
    if (hasDefs && !isHelper) {
      const foldHelperBtn = el('button', 'mate-link', 'Fold as helper');
      foldHelperBtn.type = 'button';
      foldHelperBtn.title = 'Collapse this helper cell into a 1-line signature stub (tucked into Appendix on Report .md export)';
      foldHelperBtn.addEventListener('click', () => {
        setMeta(cell, { helper: true, helper_folded: true });
        this.agent.pyModules.renderHelperStub(cell);
        this.updateOutputActions(cell);
      });
      bar.append(foldHelperBtn);
    }
    if (hasDefs) {
      const extractBtn = el('button', 'mate-link', 'Extract to .py');
      extractBtn.type = 'button';
      extractBtn.title = 'Move definitions & required imports into a companion or src/ .py module and replace with import';
      extractBtn.addEventListener('click', () => this.agent.pyModules.openExtractForSelection(undefined, [cell.model.id]));
      bar.append(extractBtn);
    }
    if (pinnable) {
      const pinBtn = el('button', isPinned ? 'mate-link mate-link-strong' : 'mate-link', isPinned ? 'Pinned ✓' : 'Pin');
      pinBtn.type = 'button';
      pinBtn.title = isPinned
        ? 'Unpin from the Research Drawer'
        : 'Pin this plot or output into the Research Drawer (Ctrl/Cmd+Shift+Y) to compare while scrolling';
      pinBtn.addEventListener('click', () => this.agent.pinboard.togglePin(cell));
      bar.append(pinBtn);
      if (hasImg) {
        const cropBtn = el('button', 'mate-link', 'Crop & Ask');
        cropBtn.type = 'button';
        cropBtn.title = 'Drag a rectangle on this figure (or Alt+drag directly on any plot) to ask about a specific region';
        cropBtn.addEventListener('click', () => {
          const img = cell.node.querySelector('.jp-OutputArea img') as HTMLImageElement | null;
          if (img) {
            const idx = this.agent.nb.widgets.indexOf(cell);
            const num = cell.model.executionCount ?? idx + 1;
            this.agent.selectionCtrl.startInteractiveCrop(img, cell.model.id, Number(num));
          }
        });
        bar.append(cropBtn);
      }
      const askBtn = el('button', 'mate-link', 'Ask about output');
      askBtn.type = 'button';
      askBtn.title = 'Open an inline prompt on this cell (Ctrl/Cmd+K)';
      askBtn.addEventListener('click', () => this.agent.openInline(cell));
      bar.append(askBtn);
    }
  }

  // ---- naming ------------------------------------------------------------------

  offerRename(text: string): void {
    if (!this.agent.settings().suggestRename || this.renameOffered) {
      return;
    }
    const path = this.agent.panel.context.path;
    const base = path.split('/').pop() || '';
    const m = /^(\d{4}-\d{2}-\d{2})(-\d+)?\.ipynb$/.exec(base);
    if (!m || this.agent.nbMeta().rename_dismissed) {
      return;
    }
    const slug = slugify(text);
    if (!slug) {
      return;
    }
    this.renameOffered = true;
    const name = `${m[1]}-${slug}.ipynb`;
    const rename = async (to: string) => {
      const file = to.endsWith('.ipynb') ? to : `${to}.ipynb`;
      try {
        await this.agent.panel.context.rename(file);
      } catch (e) {
        Notification.error(`Couldn't rename the notebook: ${e}`, { autoClose: 8000 });
      }
    };
    Notification.info(`Name this notebook ${name}?`, {
      autoClose: false,
      actions: [
        { label: 'Rename', displayType: 'accent', callback: () => void rename(name) },
        {
          label: 'Another name',
          callback: () => {
            void InputDialog.getText({ title: 'Rename notebook', text: name.replace(/\.ipynb$/, '') }).then(r => {
              if (r.button.accept && r.value) {
                void rename(r.value.trim());
              }
            });
          }
        },
        { label: 'Keep the date', callback: () => this.agent.setNbMeta({ rename_dismissed: true }) }
      ]
    });
  }
}
