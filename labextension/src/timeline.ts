/**
 * Going back: undo, retry, delete, rewind, orphan clean-up, and /clean.
 *
 * Part of one notebook's NotebookAgent (agent.ts), which owns the shared state.
 */
import { Dialog, Notification, showDialog } from '@jupyterlab/apputils';
import { Cell, CodeCell } from '@jupyterlab/cells';
import { NotebookActions } from '@jupyterlab/notebook';
import { Widget } from '@lumino/widgets';

import { agentLabel } from './catalog';
import { Msg } from './connection';
import { ICCMeta, IDeletedCell, IModuleEditRecord, IMovedCell, KEY, el, meta, plainCellMeta, setMeta } from './util';
import { Turn } from './turn';
import type { NotebookAgent } from './agent';

export class Timeline {
  constructor(private readonly agent: NotebookAgent) {}

  hasUndoableChanges(m: ICCMeta): boolean {
    return (
      (m.cells || []).length > 0 ||
      Object.keys(m.edits || {}).length > 0 ||
      (m.deleted || []).length > 0 ||
      (m.moved || []).length > 0 ||
      (m.modules || []).length > 0
    );
  }

  /** After an accepted change to the cell the researcher asked about. */
  showChanged(t: Turn, cell: Cell): void {
    const id = cell.model.id;
    const before = t.edits[id];
    if (before === undefined) {
      return;
    }
    this.agent.changed.set(id, { before, snap: this.agent.beforeEdit.get(`${t.id}:${id}`) });
    this.agent.beforeEdit.delete(`${t.id}:${id}`);
    const host = this.agent.slot(cell, 'footer');
    if (!host) {
      return;
    }
    host.querySelector(':scope > .mate-changed')?.remove();
    const line = el('div', 'mate-changed');
    const who = agentLabel(this.agent.conn.agents, t.agent);
    line.append(el('span', 'mate-changed-text', t.explanation ? `${who}: ${t.explanation}` : `${who} changed this cell.`));
    const undo = el('button', 'mate-link', 'Undo the change');
    undo.addEventListener('click', () => this.undoChange(cell));
    const close = el('button', 'mate-link mate-dismiss', 'Dismiss');
    close.addEventListener('click', () => {
      this.agent.changed.delete(id);
      line.remove();
    });
    line.append(undo, close);
    host.append(line);
  }

  private undoChange(cell: Cell): void {
    const c = this.agent.changed.get(cell.model.id);
    if (!c) {
      return;
    }
    this.agent.changed.delete(cell.model.id);
    cell.model.sharedModel.setSource(c.before);
    if (cell.model.type === 'code') {
      const cm = (cell as CodeCell).model;
      cm.outputs.clear();
      cm.executionCount = null;
      if (c.snap) {
        cm.outputs.fromJSON(c.snap.outputs);
        cm.executionCount = c.snap.count;
      }
    }
    this.agent.slot(cell, 'footer')?.querySelector(':scope > .mate-changed')?.remove();
  }

  undo(prompt: Cell, quiet = false): void {
    if (this.agent.turn && this.agent.turn.promptId === prompt.model.id) {
      return;
    }
    const m = meta(prompt);
    const sm = this.agent.nb.model!.sharedModel;
    this.agent.suppressTurnCascade = true;
    try {
      const childIds = new Set<string>(m.cells || []);
      if (m.turn) {
        for (const w of this.agent.nb.widgets) {
          if (w.model.id !== prompt.model.id && meta(w).role === 'agent' && meta(w).turn === m.turn) {
            childIds.add(w.model.id);
          }
        }
      }
      const indicesToDelete = [...childIds]
        .map(id => this.agent.indexOf(id))
        .filter(i => i >= 0)
        .sort((a, b) => b - a);
      if (indicesToDelete.length) {
        sm.transact(() => {
          for (const i of indicesToDelete) {
            sm.deleteCell(i);
          }
        });
      }
      this.restoreStructure(m.deleted || [], m.moved || []);
      for (const [id, before] of Object.entries(m.edits || {})) {
        const c = this.agent.cellById(id);
        if (!c) {
          continue;
        }
        c.model.sharedModel.setSource(before);
        if (c.model.type === 'code') {
          const cm = (c as CodeCell).model;
          const snap = this.agent.beforeEdit.get(`${m.turn}:${id}`);
          cm.outputs.clear();
          cm.executionCount = null;
          if (snap) {
            cm.outputs.fromJSON(snap.outputs);
            cm.executionCount = snap.count;
            this.agent.beforeEdit.delete(`${m.turn}:${id}`);
          }
        }
      }
      if (m.modules && m.modules.length) {
        this.agent.conn.send({ type: 'module_revert', nb: this.agent.nbid, edits: m.modules });
      }
      setMeta(prompt, {
        cells: [],
        edits: {},
        deleted: undefined,
        moved: undefined,
        modules: undefined,
        folded: undefined,
        status: quiet ? m.status : 'undone'
      });
    } finally {
      this.agent.suppressTurnCascade = false;
    }
    if (!quiet) {
      // Purge the undone turn from the persistent LLM session so dead-end attempts
      // never pollute subsequent responses; surviving notebook cells re-ground the next turn.
      this.purgeAgentContext();
    }
    this.agent.decor.decorateAll();
    this.agent.onChanged();
  }

  /** Put back the cells a turn deleted and moved. */
  private restoreStructure(deleted: IDeletedCell[], moved: IMovedCell[]): void {
    const sm = this.agent.nb.model!.sharedModel;
    const n = () => this.agent.nb.widgets.length;
    const restore = (del: IDeletedCell, idx: number) => {
      if (del.cell && typeof del.cell === 'object' && !this.agent.cellById(del.cell.id)) {
        // the cell exactly as it was: same id (findings cite it), type, metadata, attachments
        sm.insertCell(idx, del.cell);
        return;
      }
      const restored = this.agent.insertCell(idx, del.type, del.source, {});
      if (del.type === 'code' && del.outputs) {
        const cm = (restored as CodeCell).model;
        cm.outputs.fromJSON(del.outputs);
        cm.executionCount = del.count ?? null;
      }
    };
    // right below the anchor when it's still there; else the recorded index
    const slot = (after: string | null | undefined, fallback: number): number => {
      if (after === null) {
        return 0;
      }
      const a = after ? this.agent.indexOf(after) : -1;
      return a >= 0 ? a + 1 : Math.min(Math.max(0, fallback), n());
    };
    if (![...deleted, ...moved].every(x => typeof x.seq === 'number')) {
      // records written before anchors were kept
      for (const del of [...deleted].sort((a, b) => a.index - b.index)) {
        restore(del, Math.min(Math.max(0, del.index), n()));
      }
      for (const mv of [...moved].reverse()) {
        const curIdx = this.agent.indexOf(mv.id);
        if (curIdx >= 0 && curIdx !== mv.fromIndex) {
          sm.moveCell(curIdx, Math.min(Math.max(0, mv.fromIndex), n() - 1));
        }
      }
      return;
    }
    const ops = [
      ...deleted.map(d => ({ seq: d.seq as number, del: d as IDeletedCell | null, mv: null as IMovedCell | null })),
      ...moved.map(mv => ({ seq: mv.seq as number, del: null as IDeletedCell | null, mv: mv as IMovedCell | null }))
    ].sort((a, b) => b.seq - a.seq);
    for (const op of ops) {
      if (op.del) {
        restore(op.del, slot(op.del.after, op.del.index));
      } else if (op.mv) {
        const cur = this.agent.indexOf(op.mv.id);
        if (cur < 0) {
          continue;
        }
        let to = slot(op.mv.after, op.mv.fromIndex);
        if (cur < to) {
          to -= 1;
        }
        if (to !== cur) {
          sm.moveCell(cur, Math.min(Math.max(0, to), n() - 1));
        }
      }
    }
  }

  purgeAgentContext(why: 'rewound' | 'cleaned' = 'rewound'): void {
    this.agent.conn.send({ type: 'reset', nb: this.agent.nbid });
    this.agent.setNbMeta({ sessions: undefined });
    this.agent.rewound = why;
  }

  /**
   * Save a drawer checkpoint before a destructive edit and return an Undo action that
   * puts back exactly this snapshot (held here, so it doesn't race the server's reply).
   */
  undoSnapshot(label: string): () => void {
    const snap = (this.agent.nb.model as any)?.toJSON?.();
    this.agent.snapshots.saveCheckpoint(label, 'auto');
    return () => {
      if (this.agent.turn) {
        Notification.info('Stop the running agent turn first.', { autoClose: 3500 });
        return;
      }
      // an old toast's Undo would drop everything done since: keep that too
      this.agent.snapshots.saveCheckpoint('Before undo', 'auto');
      this.agent.snapshots.applyRestoredCheckpoint(snap, label);
    };
  }

  endIndexOfTurn(promptCell: Cell): number {
    const pIdx = this.agent.indexOf(promptCell.model.id);
    if (pIdx < 0) {
      return -1;
    }
    const m = meta(promptCell);
    let end = pIdx;
    for (const cid of m.cells || []) {
      const idx = this.agent.indexOf(cid);
      if (idx > end) {
        end = idx;
      }
    }
    if (m.turn) {
      for (let k = pIdx + 1; k < this.agent.nb.widgets.length; k++) {
        const km = meta(this.agent.nb.widgets[k]);
        if (km.role === 'agent' && km.turn === m.turn) {
          end = Math.max(end, k);
        } else if (km.role === 'prompt') {
          break;
        }
      }
    }
    return end;
  }

  private async restartAndRunRemaining(): Promise<void> {
    try {
      await this.agent.panel.sessionContext.restartKernel();
      await this.agent.panel.sessionContext.ready;
      this.agent.restarted = false;
      void NotebookActions.runAll(this.agent.nb, this.agent.panel.sessionContext);
    } catch (e) {
      Notification.warning(`Kernel restart failed: ${e}`, { autoClose: 6000 });
    }
  }

  /**
   * Delete an entire turn (request cell + all LLM code/note cells + revert any cell/.py edits)
   * and purge it from the agent's conversation context.
   */
  deleteTurn(promptCellId: string, opts: { skipCheckpoint?: boolean; prefillAsk?: boolean; quietToast?: boolean } = {}): void {
    if (this.agent.turn) {
      Notification.info('Stop the running agent turn first.', { autoClose: 3500 });
      return;
    }
    const prompt = this.agent.cellById(promptCellId);
    if (!prompt || !this.agent.nb.model) {
      return;
    }
    const m = meta(prompt);
    const savedText = m.sent || prompt.model.sharedModel.getSource().trim();
    const savedImages = this.agent.extractCellAttachments(prompt);
    const undoDelete = opts.skipCheckpoint ? null : this.undoSnapshot('Before deleting turn');
    this.undo(prompt, true);
    const sm = this.agent.nb.model.sharedModel;
    this.agent.suppressTurnCascade = true;
    try {
      const idx = this.agent.indexOf(prompt.model.id);
      if (idx >= 0) {
        if (sm.cells.length <= 1) {
          sm.insertCell(0, { cell_type: 'code', source: '' });
          sm.deleteCell(idx + 1);
        } else {
          sm.deleteCell(idx);
        }
      }
      this.agent.knownPromptTurns.delete(promptCellId);
      if (this.agent.nb.activeCellIndex >= this.agent.nb.widgets.length) {
        this.agent.nb.activeCellIndex = Math.max(0, this.agent.nb.widgets.length - 1);
      }
    } finally {
      this.agent.suppressTurnCascade = false;
    }
    this.purgeAgentContext();
    this.agent.decor.decorateAll();
    this.agent.onChanged();

    if (opts.prefillAsk) {
      if (savedImages.length) {
        this.agent.askLine.setImages(savedImages);
      }
      this.agent.askLine.setText(savedText);
      this.agent.focusEnd();
    }

    if (!opts.quietToast) {
      const actions: { label: string; callback: () => void }[] = [
        { label: 'Restart & Run', callback: () => void this.restartAndRunRemaining() }
      ];
      if (undoDelete) {
        actions.push({ label: 'Undo', callback: undoDelete });
      }
      Notification.info('Deleted the turn and cleared it from the agent’s context.', { autoClose: 6000, actions });
    }
  }

  /**
   * Keep everything through `cellId` (or through the end of `cellId`'s turn if `cellId` is a request),
   * delete all turns and cells below it in reverse order, and purge agent context to this point.
   */
  rewindAfter(cellId: string): void {
    if (this.agent.turn) {
      Notification.info('Stop the running agent turn before rewinding.', { autoClose: 3500 });
      return;
    }
    const anchor = this.agent.cellById(cellId);
    if (!anchor || !this.agent.nb.model) {
      return;
    }
    const am = meta(anchor);
    let keepEndIdx = am.role === 'prompt' ? this.endIndexOfTurn(anchor) : this.agent.indexOf(anchor.model.id);
    if (am.role === 'agent' && am.turn) {
      const parentPrompt = this.agent.nb.widgets.find(w => meta(w).role === 'prompt' && meta(w).turn === am.turn);
      if (parentPrompt) {
        keepEndIdx = Math.max(keepEndIdx, this.endIndexOfTurn(parentPrompt));
      }
    }
    if (keepEndIdx < 0 || keepEndIdx >= this.agent.nb.widgets.length - 1) {
      Notification.info('Already at the latest cell — click Delete on this turn to remove it too.', {
        autoClose: 4000
      });
      return;
    }

    const keepEndCellId = this.agent.nb.widgets[keepEndIdx].model.id;
    const undoRewind = this.undoSnapshot('Before rewind');

    let removedTurns = 0;
    const beforeCount = this.agent.nb.widgets.length;
    const sm = this.agent.nb.model.sharedModel;
    this.agent.suppressTurnCascade = true;
    try {
      // Undo any turns strictly below the anchor in reverse chronological order
      // so edits to earlier cells and .py modules revert cleanly in LIFO order.
      const laterPrompts = this.agent.nb.widgets
        .slice(keepEndIdx + 1)
        .filter(w => meta(w).role === 'prompt')
        .reverse();
      removedTurns = laterPrompts.length;
      for (const p of laterPrompts) {
        this.undo(p, true);
      }
      const updatedKeepIdx = this.agent.indexOf(keepEndCellId);
      const cutFrom = (updatedKeepIdx >= 0 ? updatedKeepIdx : keepEndIdx) + 1;
      sm.transact(() => {
        for (let i = sm.cells.length - 1; i >= cutFrom; i--) {
          sm.deleteCell(i);
        }
      });
      this.agent.nb.activeCellIndex = Math.min(this.agent.nb.activeCellIndex, Math.max(0, this.agent.nb.widgets.length - 1));
    } finally {
      this.agent.suppressTurnCascade = false;
    }

    const removedCells = Math.max(0, beforeCount - this.agent.nb.widgets.length);
    this.purgeAgentContext();
    this.agent.decor.decorateAll();
    this.agent.onChanged();

    const turnDesc = removedTurns ? `${removedTurns} turn${removedTurns > 1 ? 's' : ''}, ` : '';
    Notification.info(`Rewound (${turnDesc}${removedCells} cell${removedCells !== 1 ? 's' : ''} removed) · fresh agent context.`, {
      autoClose: 6000,
      actions: [
        {
          label: 'Restart & Run',
          callback: () => void this.restartAndRunRemaining()
        },
        { label: 'Undo rewind', callback: undoRewind }
      ]
    });
  }

  rewindToActive(): void {
    const active = this.agent.nb.activeCell;
    if (!active) {
      return;
    }
    this.rewindAfter(active.model.id);
  }

  handleRewindSlash(rest: string): void {
    if (this.agent.turn) {
      Notification.info('Stop the running agent turn before rewinding.', { autoClose: 3500 });
      return;
    }
    const arg = rest.trim().toLowerCase();
    if (arg === 'here') {
      this.rewindToActive();
      return;
    }
    const prompts = this.agent.nb.widgets.filter(w => meta(w).role === 'prompt');
    if (!prompts.length) {
      Notification.info('No agent turns in this notebook to rewind.', { autoClose: 3500 });
      return;
    }
    const n = /^\d+$/.test(arg) ? Math.max(1, Math.min(prompts.length, Number(arg))) : 1;
    if (n === 1 && !arg) {
      // `/rewind` with no args removes the last turn & puts your prompt back in AskLine to tweak
      this.deleteTurn(prompts[prompts.length - 1].model.id, { prefillAsk: true });
      return;
    }
    const undoRewind = this.undoSnapshot(`Before rewinding ${n} turns`);
    const targets = prompts.slice(-n).reverse();
    for (const p of targets) {
      this.deleteTurn(p.model.id, { skipCheckpoint: true, quietToast: true });
    }
    Notification.info(`Rewound last ${n} turn${n > 1 ? 's' : ''} · fresh agent context.`, {
      autoClose: 6000,
      actions: [
        { label: 'Restart & Run', callback: () => void this.restartAndRunRemaining() },
        { label: 'Undo rewind', callback: undoRewind }
      ]
    });
  }

  /**
   * A request cell was deleted by hand (dd, cut): its turn is gone from the notebook, so
   * drop it from the agent's context too. Its answer cells and .py edits are left alone
   * (the request may have been cut to paste elsewhere); removing them is offered instead.
   */
  onCellsModelChanged(): void {
    if (!this.agent.suppressTurnCascade && !this.agent.turn && this.agent.nb.model && this.agent.knownPromptTurns.size) {
      const presentIds = new Set(this.agent.nb.widgets.map(w => w.model.id));
      const gone: { id: string; turn: string; modules?: IModuleEditRecord[] }[] = [];
      for (const [pid, info] of this.agent.knownPromptTurns.entries()) {
        if (!presentIds.has(pid)) {
          gone.push({ id: pid, ...info });
        }
      }
      if (gone.length) {
        for (const g of gone) {
          this.agent.knownPromptTurns.delete(g.id);
        }
        this.purgeAgentContext();
        this.offerOrphanCleanup(gone);
      }
    }
    this.agent.decor.scheduleDecorate();
  }

  private orphanCellIds(turns: Set<string>): string[] {
    return this.agent.nb.widgets
      .filter(w => meta(w).role === 'agent' && turns.has(meta(w).turn || ''))
      .map(w => w.model.id);
  }

  private offerOrphanCleanup(gone: { turn: string; modules?: IModuleEditRecord[] }[]): void {
    const turns = new Set(gone.map(g => g.turn).filter(Boolean));
    const modules = gone.flatMap(g => g.modules || []);
    const nCells = this.orphanCellIds(turns).length;
    const what = gone.length > 1 ? `${gone.length} requests` : 'the request';
    if (!nCells && !modules.length) {
      Notification.info(`Deleted ${what} and cleared it from the agent’s context.`, { autoClose: 4000 });
      return;
    }
    const parts = [];
    if (nCells) {
      parts.push(`${nCells} answer cell${nCells > 1 ? 's' : ''}`);
    }
    if (modules.length) {
      parts.push(`revert ${[...new Set(modules.map(e => e.path))].join(', ')}`);
    }
    Notification.info(`Deleted ${what} and cleared it from the agent’s context. Its answer is still here.`, {
      autoClose: 8000,
      actions: [
        {
          label: `Delete ${parts.join(' + ')}`,
          callback: () => this.deleteOrphans(turns, modules)
        }
      ]
    });
  }

  private deleteOrphans(turns: Set<string>, modules: IModuleEditRecord[]): void {
    if (this.agent.turn || !this.agent.nb.model) {
      return;
    }
    const ids = this.orphanCellIds(turns);
    const undoDelete = this.undoSnapshot('Before deleting answer cells');
    const sm = this.agent.nb.model.sharedModel;
    this.agent.suppressTurnCascade = true;
    try {
      const indices = ids.map(id => this.agent.indexOf(id)).filter(i => i >= 0).sort((a, b) => b - a);
      if (indices.length >= sm.cells.length) {
        // never let the notebook reach 0 cells (Yjs `Length exceeded!` in activeCell observers)
        sm.insertCell(0, { cell_type: 'code', source: '' });
        indices.forEach(i => sm.deleteCell(i + 1));
      } else {
        sm.transact(() => indices.forEach(i => sm.deleteCell(i)));
      }
      this.agent.nb.activeCellIndex = Math.min(this.agent.nb.activeCellIndex, Math.max(0, this.agent.nb.widgets.length - 1));
    } finally {
      this.agent.suppressTurnCascade = false;
    }
    if (modules.length) {
      this.agent.conn.send({ type: 'module_revert', nb: this.agent.nbid, edits: modules });
    }
    this.agent.decor.decorateAll();
    this.agent.onChanged();
    Notification.info(`Deleted ${ids.length} answer cell${ids.length !== 1 ? 's' : ''}.`, {
      autoClose: 6000,
      actions: [{ label: 'Undo', callback: undoDelete }]
    });
  }

  retry(prompt: Cell): void {
    if (this.agent.turn || !this.agent.requireConnection()) {
      return;
    }
    const m = meta(prompt);
    const text = m.sent || prompt.model.sharedModel.getSource().trim();
    this.undo(prompt, true);
    // like Undo: the first attempt leaves the conversation, so it can't steer the retry
    this.purgeAgentContext();
    void this.agent.ask(text, {
      fromCell: prompt,
      target: m.target,
      verify: m.kind === 'verify',
      agentOverride: m.agent
    });
  }

  /**
   * /clean: the agent tidies the notebook in place (dead ends, scratch, setup cell, headings,
   * top-to-bottom order) without confirming each cell. When it finishes, the request cells are
   * removed so the notebook reads as a document, and the agent starts a fresh context. One Undo
   * puts back the notebook exactly as it was.
   */
  cleanUp(extra?: string): void {
    const hasCode = this.agent.nb.widgets.some(
      w => w.model.type === 'code' && w.model.sharedModel.getSource().trim()
    );
    if (!hasCode) {
      Notification.info('Nothing to clean up yet: this notebook has no code.', { autoClose: 3500 });
      return;
    }
    void this.agent.ask(extra ? `Clean up this notebook. ${extra}` : 'Clean up this notebook.', { cleanup: true });
  }

  /** Code and markdown cells that aren't requests or blank (optionally ignoring one cell). */
  contentCellCount(except?: string): number {
    return this.agent.nb.widgets.filter(
      w => w.model.id !== except && meta(w).role !== 'prompt' && !this.agent.isBlank(w)
    ).length;
  }

  finishCleanup(t: Turn, m: Msg): void {
    const undo = t.undoCleanup;
    if (m.status !== 'ok') {
      const who = agentLabel(this.agent.conn.agents, t.agent);
      const why = m.status === 'error' ? `${who} stopped: ${m.error}` : 'Clean-up stopped';
      Notification.warning(`${why}. The notebook is only partly cleaned up.`, {
        autoClose: false,
        actions: undo ? [{ label: 'Undo clean-up', callback: undo }] : []
      });
      return;
    }
    this.flattenTurns();
    this.purgeAgentContext('cleaned');
    const after = this.contentCellCount();
    const head = `Cleaned up: ${t.cellsBefore} → ${after} cells.`;
    const summary = t.summary.trim();
    const actions: { label: string; callback: (e: MouseEvent) => void }[] = [];
    if (summary) {
      // toasts cut messages at 140 characters: show the agent's whole summary on request
      actions.push({
        label: 'What changed',
        callback: e => {
          e.preventDefault();
          const body = el('div', 'mate-cleanup-summary', `${head}\n\n${summary}`);
          body.style.whiteSpace = 'pre-wrap';
          void showDialog({ title: 'Clean-up', body: new Widget({ node: body }), buttons: [Dialog.okButton({ label: 'Close' })] });
        }
      });
    }
    actions.push({ label: 'Restart & Run all', callback: () => void this.restartAndRunRemaining() });
    if (undo) {
      actions.push({ label: 'Undo', callback: undo });
    }
    const message = summary ? `${head} ${summary.replace(/\s+/g, ' ')}` : head;
    Notification.success(message, { autoClose: false, actions });
  }

  /**
   * Make the notebook a plain document: remove every request cell and blank cell, and strip
   * turn bookkeeping and agent attribution from the rest (helper folding and telemetry stay).
   */
  private flattenTurns(): void {
    const sm = this.agent.nb.model!.sharedModel;
    this.agent.suppressTurnCascade = true;
    try {
      const drop: number[] = [];
      this.agent.nb.widgets.forEach((w, i) => {
        const m = meta(w);
        const empty =
          !w.model.sharedModel.getSource().trim() &&
          (w.model.type !== 'code' || (w as CodeCell).model.outputs.length === 0);
        if (m.role === 'prompt' || empty) {
          drop.push(i);
          return;
        }
        if (w.model.getMetadata(KEY) === undefined) {
          return;
        }
        const kept = plainCellMeta(m);
        if (kept) {
          w.model.setMetadata(KEY, kept);
        } else {
          w.model.deleteMetadata(KEY);
        }
      });
      sm.transact(() => {
        if (drop.length >= sm.cells.length) {
          sm.insertCell(sm.cells.length, { cell_type: 'code', source: '' });
        }
        for (const i of drop.reverse()) {
          sm.deleteCell(i);
        }
      });
      this.agent.nb.activeCellIndex = Math.min(this.agent.nb.activeCellIndex, Math.max(0, this.agent.nb.widgets.length - 1));
    } finally {
      this.agent.suppressTurnCascade = false;
    }
    this.agent.changed.clear();
    this.agent.lastActivity.clear();
    this.agent.knownPromptTurns.clear();
  }
}
