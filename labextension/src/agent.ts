/**
 * One notebook's agent and research workbench controller.
 *
 * The researcher asks in the notebook itself: on the line at its end (the next
 * step), or with Ctrl/Cmd+K on a cell (this cell). Images can be pasted and
 * files/variables/cells @-mentioned; follow-ups can be queued while long GPU
 * runs execute; completed turns can be folded or cross-verified by the other
 * agent; figures/tables can be pinned into the toggleable Research Drawer.
 *
 * NotebookAgent owns the shared state (the running Turn, queue, caches) and the
 * conversation with the server. Features live in their own modules, each a class
 * holding a reference back to the agent:
 *   tools.ts        the agent's notebook tools and the approval bars
 *   timeline.ts     undo, retry, delete, rewind, /clean
 *   snapshots.ts    checkpoints and forks
 *   pymodules.ts    helper cells, Extract to .py, module review, hot reload
 *   kernelstate.ts  variables, inspection, run timing, notifications
 *   pinboard.ts     pinned results and the comparator
 *   decorations.ts  everything drawn on cells (footers, live status, output actions)
 * Members without `private` that aren't part of IDrawerNotebook are shared with them.
 */
import { Notification } from '@jupyterlab/apputils';
import { Cell, CodeCell, MarkdownCell } from '@jupyterlab/cells';
import { NotebookActions, NotebookPanel } from '@jupyterlab/notebook';
import { UUID } from '@lumino/coreutils';
import { Widget } from '@lumino/widgets';

import { AskLine } from './askline';
import { agentLabel, agentOf, IChoice, modelName, modelOf, usableAgent } from './catalog';
import { Connection, Msg } from './connection';
import { Dataflow } from './flow';
import { ProjectMemory } from './memory';
import { Decorations } from './decorations';
import { IAuditReport, ICheckpointSummary, IDrawerNotebook, IOutlineEntry } from './drawer';
import { IVarInspection, VariableHoverController } from './inspector';
import { KernelState } from './kernelstate';
import { IMentionCandidate, arxivIdIn, extractCellReferences, parseSlashSubmission } from './mentions';
import { openModelMenu } from './modelmenu';
import { Pinboard } from './pinboard';
import { PyModules } from './pymodules';
import { SelectionAskController } from './selection';
import { Snapshots } from './snapshots';
import { Timeline } from './timeline';
import { ToolRunner } from './tools';
import { ISettings, TAB_PREFIX_RE, IActivity, IAskOpts, IWait, IQueuedPrompt, Turn, secs, IHostHooks } from './turn';
import {
  ICCMeta,
  IImageAttachment,
  IModuleEditRecord,
  IVarEntry,
  KEY,
  defangRemoteImages,
  formatDuration,
  meta,
  parseVarsOutput,
  setMeta
} from './util';

export { DEFAULT_SETTINGS } from './turn';
export type { IHostHooks, ISettings } from './turn';

/**
 * A spinner toast that appears only if the work takes a moment, then a fresh toast with the
 * outcome. (Updating a toast in place loses the update when the work beats the toast's own
 * lazy creation, leaving a spinner that never stops.)
 */
function slowToast(message: string): (outcome: string, type: 'success' | 'error') => void {
  let id = '';
  const timer = window.setTimeout(() => {
    id = Notification.emit(message, 'in-progress', { autoClose: false });
  }, 600);
  return (outcome, type) => {
    window.clearTimeout(timer);
    if (id) {
      Notification.dismiss(id);
    }
    Notification.emit(outcome, type, { autoClose: type === 'error' ? 8000 : 4000 });
  };
}

export class NotebookAgent implements IDrawerNotebook {
  readonly nbid = UUID.uuid4();

  readonly askLine: AskLine;
  readonly tools = new ToolRunner(this);
  readonly timeline = new Timeline(this);
  readonly snapshots = new Snapshots(this);
  readonly pyModules = new PyModules(this);
  readonly kernelState = new KernelState(this);
  readonly pinboard = new Pinboard(this);
  readonly decor = new Decorations(this);
  readonly flow = new Dataflow(this);
  readonly projectMemory = new ProjectMemory(this);

  // ---- public API implemented by the feature modules ---------------------------------

  undo(...args: Parameters<Timeline['undo']>): ReturnType<Timeline['undo']> {
    return this.timeline.undo(...args);
  }

  deleteTurn(...args: Parameters<Timeline['deleteTurn']>): ReturnType<Timeline['deleteTurn']> {
    return this.timeline.deleteTurn(...args);
  }

  rewindAfter(...args: Parameters<Timeline['rewindAfter']>): ReturnType<Timeline['rewindAfter']> {
    return this.timeline.rewindAfter(...args);
  }

  rewindToActive(...args: Parameters<Timeline['rewindToActive']>): ReturnType<Timeline['rewindToActive']> {
    return this.timeline.rewindToActive(...args);
  }

  retry(...args: Parameters<Timeline['retry']>): ReturnType<Timeline['retry']> {
    return this.timeline.retry(...args);
  }

  cleanUp(...args: Parameters<Timeline['cleanUp']>): ReturnType<Timeline['cleanUp']> {
    return this.timeline.cleanUp(...args);
  }

  checkpoints(...args: Parameters<Snapshots['checkpoints']>): ReturnType<Snapshots['checkpoints']> {
    return this.snapshots.checkpoints(...args);
  }

  saveCheckpoint(...args: Parameters<Snapshots['saveCheckpoint']>): ReturnType<Snapshots['saveCheckpoint']> {
    return this.snapshots.saveCheckpoint(...args);
  }

  restoreCheckpoint(...args: Parameters<Snapshots['restoreCheckpoint']>): ReturnType<Snapshots['restoreCheckpoint']> {
    return this.snapshots.restoreCheckpoint(...args);
  }

  forkCheckpoint(...args: Parameters<Snapshots['forkCheckpoint']>): ReturnType<Snapshots['forkCheckpoint']> {
    return this.snapshots.forkCheckpoint(...args);
  }

  deleteCheckpoint(...args: Parameters<Snapshots['deleteCheckpoint']>): ReturnType<Snapshots['deleteCheckpoint']> {
    return this.snapshots.deleteCheckpoint(...args);
  }

  liveVars(...args: Parameters<KernelState['liveVars']>): ReturnType<KernelState['liveVars']> {
    return this.kernelState.liveVars(...args);
  }

  refreshVars(...args: Parameters<KernelState['refreshVars']>): ReturnType<KernelState['refreshVars']> {
    return this.kernelState.refreshVars(...args);
  }

  inspectVar(...args: Parameters<KernelState['inspectVar']>): ReturnType<KernelState['inspectVar']> {
    return this.kernelState.inspectVar(...args);
  }

  mentionVar(...args: Parameters<KernelState['mentionVar']>): ReturnType<KernelState['mentionVar']> {
    return this.kernelState.mentionVar(...args);
  }

  mentionSymbol(...args: Parameters<KernelState['mentionSymbol']>): ReturnType<KernelState['mentionSymbol']> {
    return this.kernelState.mentionSymbol(...args);
  }

  openExtractForSelection(...args: Parameters<PyModules['openExtractForSelection']>): ReturnType<PyModules['openExtractForSelection']> {
    return this.pyModules.openExtractForSelection(...args);
  }

  runModularizeTurn(...args: Parameters<PyModules['runModularizeTurn']>): ReturnType<PyModules['runModularizeTurn']> {
    return this.pyModules.runModularizeTurn(...args);
  }

  compareTwoPins(...args: Parameters<Pinboard['compareTwoPins']>): ReturnType<Pinboard['compareTwoPins']> {
    return this.pinboard.compareTwoPins(...args);
  }

  forkHere(...args: Parameters<Snapshots['forkHere']>): ReturnType<Snapshots['forkHere']> {
    return this.snapshots.forkHere(...args);
  }

  toggleFold(...args: Parameters<Decorations['toggleFold']>): ReturnType<Decorations['toggleFold']> {
    return this.decor.toggleFold(...args);
  }

  hasFoldableTurns(...args: Parameters<Decorations['hasFoldableTurns']>): ReturnType<Decorations['hasFoldableTurns']> {
    return this.decor.hasFoldableTurns(...args);
  }

  toggleFoldAll(...args: Parameters<Decorations['toggleFoldAll']>): ReturnType<Decorations['toggleFoldAll']> {
    return this.decor.toggleFoldAll(...args);
  }

  pins(...args: Parameters<Pinboard['pins']>): ReturnType<Pinboard['pins']> {
    return this.pinboard.pins(...args);
  }

  togglePin(...args: Parameters<Pinboard['togglePin']>): ReturnType<Pinboard['togglePin']> {
    return this.pinboard.togglePin(...args);
  }

  unpin(...args: Parameters<Pinboard['unpin']>): ReturnType<Pinboard['unpin']> {
    return this.pinboard.unpin(...args);
  }

  comparePin(...args: Parameters<Pinboard['comparePin']>): ReturnType<Pinboard['comparePin']> {
    return this.pinboard.comparePin(...args);
  }

  constructor(
    readonly panel: NotebookPanel,
    readonly conn: Connection,
    readonly settings: () => ISettings,
    readonly onChanged: () => void = () => undefined,
    readonly hooks: IHostHooks = {}
  ) {
    this.askLine = new AskLine(
      {
        submit: (text, images) => {
          void this.submitFromAskLine(text, images);
        },
        stop: () => this.stop(),
        openMenu: anchor => this.openMenu(anchor),
        leave: () => this.toNotebook(),
        mentions: () => this.mentionCandidates(),
        addPdf: file => void this.addPdf(file, this.askLine)
      },
      'end',
      this.history
    );
    // The line at the end of the notebook replaces "Click to add a cell".
    (panel.content.layout as any).footer = this.askLine;

    this.onWindowFocus = () => {
      this.clearCompletedBadge();
      if (!document.hidden && this.contextReady) {
        this.flow.refresh(); // data files may have changed while away
      }
    };
    window.addEventListener('focus', this.onWindowFocus);
    document.addEventListener('visibilitychange', this.onWindowFocus);

    this.onPanelKeyDown = (e: KeyboardEvent) => this.handlePanelKeyDown(e);
    this.panel.node.addEventListener('keydown', this.onPanelKeyDown, true);

    this.selectionCtrl = new SelectionAskController(this.panel.content.node, {
      resolveCellId: node => this.resolveCellFromNode(node),
      askInline: (cellId, quoted, image) => {
        const cell = this.cellById(cellId);
        this.openInline(cell, {
          text: quoted ? `${quoted}\n\n` : '',
          images: image ? [image] : []
        });
      },
      askChat: (_cellId, cellNum, quoted, image) => {
        const parts: string[] = [`@[${cellNum}]`];
        if (quoted) {
          parts.push(quoted);
        }
        this.hooks.prefillChat?.(parts.join('\n') + '\n\n', image ? [image] : []);
      }
    });

    this.hoverCtrl = new VariableHoverController(this.panel.content.node, {
      knownVarNames: () => new Set(this.cachedVars.map(v => v.name)),
      inspectVar: name => this.kernelState.inspectVar(name),
      mentionInNotebook: name => this.kernelState.mentionVar(name, 'notebook'),
      askInChat: name => this.kernelState.mentionVar(name, 'chat')
    });

    this.unsubscribe = conn.onNotebook(this.nbid, m => this.onMessage(m));
    NotebookActions.executed.connect(this.onExecuted, this);
    NotebookActions.executionScheduled.connect(this.onScheduled, this);
    panel.sessionContext.statusChanged.connect((_, status) => {
      if (status === 'restarting' || status === 'autorestarting') {
        this.restarted = true;
        this.flow.refresh(true);
      }
    });
    panel.sessionContext.kernelChanged.connect(() => {
      this.restarted = true;
      this.flow.refresh(true);
    });
    panel.context.pathChanged.connect(() => {
      this.conn.send({ type: 'path', nb: this.nbid, path: panel.context.path });
      this.onChanged();
    });
    panel.disposed.connect(() => this.dispose());
    void panel.context.ready.then(() => {
      this.contextReady = true;
      this.revertUnreviewed();
      for (const w of this.nb.widgets) {
        if (w.model.type === 'code' && (w as CodeCell).model.executionCount !== null) {
          this.executedSource.set(w.model.id, w.model.sharedModel.getSource().trim());
        }
      }
      this.nb.model?.cells.changed.connect(() => {
        this.timeline.onCellsModelChanged();
        this.projectMemory.check(); // a cited cell may have been deleted
      });
      this.decor.decorateAll();
      this.showChoice();
      this.projectMemory.check();
      this.onChanged();
      void this.kernelState.refreshVarsAsync();
      this.pyModules.syncCellImportDeps();
      if (this.conn.connected) {
        this.attachToServer();
      }
    });
  }

  get path(): string {
    return this.panel.context.path;
  }

  /** Check the server is reachable (before anything is undone to re-ask); say so if not. */
  requireConnection(): boolean {
    if (this.conn.connected) {
      return true;
    }
    Notification.error('Not connected to the notebook server. If it stopped, run `cm` in a terminal again.', {
      autoClose: 8000
    });
    return false;
  }

  /**
   * A change the agent proposed sits in the cell (the inline diff needs it there) until it's
   * reviewed. If the page went away mid-review and the notebook was saved meanwhile, put
   * back the text it had: nothing unreviewed stays in the researcher's cells.
   */
  private revertUnreviewed(): void {
    const reverted: number[] = [];
    this.nb.widgets.forEach((w, i) => {
      const before = meta(w).pending_review;
      if (typeof before !== 'string') {
        return;
      }
      if (w.model.sharedModel.getSource() !== before) {
        w.model.sharedModel.setSource(before);
        reverted.push(i + 1);
      }
      setMeta(w, { pending_review: undefined });
    });
    if (reverted.length) {
      Notification.info(
        `Put back cell${reverted.length > 1 ? 's' : ''} ${reverted.join(', ')}: an agent's change there was never reviewed.`,
        { autoClose: 8000 }
      );
    }
  }

  get title(): string {
    return (
      this.panel.title.label.replace(TAB_PREFIX_RE, '').trim() ||
      this.path.split('/').pop() ||
      'Notebook'
    );
  }

  /** Expose @-mention candidates (live kernel variables, cells, project files) to Research Chat. */
  chatMentions(): Promise<IMentionCandidate[]> {
    return this.mentionCandidates();
  }

  /** Gather read-only notebook + active/selected cell + kernel variable context for Research Chat. */
  async chatContext(promptText: string): Promise<any> {
    const selected = this.nb.widgets
      .filter(w => this.nb.isSelectedOrActive(w) && meta(w).role !== 'prompt')
      .map(w => w.model.id);
    const mentioned = this.resolveMentionedCells(promptText);
    const attached = [...new Set([...selected, ...mentioned])];
    return this.gatherContext(attached);
  }

  /** Insert a code snippet or markdown note from Research Chat into this notebook (and optionally execute it). */
  async insertFromChat(source: string, type: 'code' | 'markdown', run = false): Promise<void> {
    if (!this.nb.model) {
      return;
    }
    const active = this.nb.activeCell;
    let cell: Cell;
    let idx: number;
    if (type === 'code' && active && this.isBlank(active)) {
      cell = active;
      idx = this.indexOf(active.model.id);
      cell.model.sharedModel.setSource(source);
    } else {
      if (active) {
        idx = this.indexOf(active.model.id) + 1;
        const m = meta(active);
        if (m.role === 'prompt' && m.turn) {
          for (let j = idx; j < this.nb.widgets.length; j++) {
            if (meta(this.nb.widgets[j]).turn === m.turn) {
              idx = j + 1;
            }
          }
        }
      } else {
        idx = this.nb.widgets.length;
      }
      if (idx < 0 || idx > this.nb.widgets.length) {
        idx = this.nb.widgets.length;
      }
      cell = this.insertCell(idx, type, source, {});
    }
    this.nb.activeCellIndex = idx;
    this.scrollTo(cell);
    if (type === 'code' && run) {
      const sc = this.panel.sessionContext;
      await sc.ready;
      if (!sc.session?.kernel) {
        Notification.warning('Inserted cell, but this notebook has no running kernel yet.', { autoClose: 4000 });
        return;
      }
      await CodeCell.execute(cell as CodeCell, sc);
    }
  }

  get forkedFrom(): string | null {
    const ff = this.nbMeta().forked_from;
    return ff && typeof ff.path === 'string' ? ff.path : null;
  }

  // ---- notebook helpers --------------------------------------------------------

  get nb() {
    return this.panel.content;
  }

  nbMeta(): any {
    return (this.nb.model?.getMetadata(KEY) as any) || {};
  }

  setNbMeta(patch: any): void {
    const next: any = { ...this.nbMeta(), ...patch };
    for (const k of Object.keys(next)) {
      if (next[k] === undefined) {
        delete next[k];
      }
    }
    this.nb.model?.setMetadata(KEY, next);
  }

  indexOf(id: string): number {
    return this.nb.widgets.findIndex(w => w.model.id === id);
  }

  cellById(id: string): Cell | null {
    if (!id) {
      return null;
    }
    const exact = this.nb.widgets.find(w => w.model.id === id);
    if (exact) {
      return exact;
    }
    const pre = this.nb.widgets.filter(w => w.model.id.startsWith(id));
    return pre.length === 1 ? pre[0] : null;
  }

  isBlank(c: Cell): boolean {
    return (
      c.model.type === 'code' &&
      !c.model.sharedModel.getSource().trim() &&
      (c as CodeCell).model.outputs.length === 0 &&
      !meta(c).role
    );
  }

  private buildAttachmentsPayload(
    text: string,
    images: IImageAttachment[]
  ): { source: string; attachments?: Record<string, Record<string, string>> } {
    if (!images.length) {
      return { source: text };
    }
    const attachments: Record<string, Record<string, string>> = {};
    const refs: string[] = [];
    images.forEach((img, idx) => {
      const ext = img.media_type === 'image/jpeg' ? 'jpg' : img.media_type === 'image/webp' ? 'webp' : 'png';
      const safe = (img.name || `image-${idx + 1}.${ext}`).replace(/[^a-zA-Z0-9._-]/g, '_');
      const key = safe in attachments ? `${idx + 1}-${safe}` : safe;
      attachments[key] = { [img.media_type]: img.data };
      if (!text.includes(`attachment:${key}`)) {
        refs.push(`![${key}](attachment:${key})`);
      }
    });
    const source = refs.length ? `${text}\n\n${refs.join(' ')}` : text;
    return { source, attachments };
  }

  extractCellAttachments(cell: Cell): IImageAttachment[] {
    const raw = (cell.model.sharedModel as any).attachments as Record<string, Record<string, string>> | undefined;
    if (!raw || typeof raw !== 'object') {
      return [];
    }
    const out: IImageAttachment[] = [];
    for (const [name, bundle] of Object.entries(raw)) {
      if (!bundle || typeof bundle !== 'object') {
        continue;
      }
      for (const mime of ['image/png', 'image/jpeg', 'image/webp'] as const) {
        if (typeof bundle[mime] === 'string' && bundle[mime]) {
          out.push({ name, media_type: mime, data: bundle[mime].replace(/\s+/g, '') });
          break;
        }
      }
    }
    return out;
  }

  insertCell(
    index: number,
    type: 'code' | 'markdown',
    source: string,
    m: ICCMeta,
    attachments?: Record<string, Record<string, string>>
  ): Cell {
    const sm = this.nb.model!.sharedModel;
    const spec: any = { cell_type: type, source, metadata: { [KEY]: m } };
    if (type === 'markdown' && attachments && Object.keys(attachments).length) {
      spec.attachments = attachments;
    }
    sm.insertCell(index, spec);
    const cell = this.nb.widgets[index];
    if (type === 'markdown') {
      (cell as MarkdownCell).rendered = true;
    }
    return cell;
  }

  /** Insert below the turn's last cell, and make it the turn's last cell. */
  insertForTurn(t: Turn, type: 'code' | 'markdown', source: string, extra: ICCMeta = {}): Cell {
    let i = this.indexOf(t.cursorId);
    i = i < 0 ? this.nb.widgets.length : i + 1;
    const cell = this.insertCell(i, type, source, { role: 'agent', agent: t.agent, turn: t.id, ...extra });
    t.cursorId = cell.model.id;
    t.created.push(cell.model.id);
    this.decor.scheduleDecorate();
    return cell;
  }

  cellJSON(id: string, full: boolean): any {
    const c = this.cellById(id);
    if (!c) {
      return null;
    }
    const m = meta(c);
    const source = c.model.sharedModel.getSource();
    let outputs: any[] = [];
    if (c.model.type === 'code') {
      outputs = (c as CodeCell).model.outputs.toJSON() as any[];
      if (!full) {
        outputs = outputs.filter(o => o.output_type === 'error');
      }
    }
    return {
      id: c.model.id,
      cell_type: c.model.type,
      source: full ? source : source.slice(0, 300),
      execution_count: c.model.type === 'code' ? (c as CodeCell).model.executionCount : null,
      outputs,
      role: m.role,
      agent: m.agent
    };
  }

  /** The cell's (empty by default) header or footer node, once the cell is rendered. */
  slot(cell: Cell, which: 'header' | 'footer'): HTMLElement | null {
    const host = cell.node.querySelector(
      `:scope > ${which === 'header' ? '.jp-CellHeader' : '.jp-CellFooter'}`
    ) as HTMLElement | null;
    if (!host && !cell.isDisposed && !this.pendingReady.has(cell)) {
      this.pendingReady.add(cell);
      void cell.ready.then(() => {
        this.pendingReady.delete(cell);
        if (!cell.isDisposed) {
          this.decor.decorate(cell, this.nb.widgets.indexOf(cell));
        }
      });
    }
    return host;
  }

  scrollTo(cell: Cell): void {
    requestAnimationFrame(() => cell.node.scrollIntoView({ block: 'nearest', behavior: 'smooth' }));
  }

  /** Run a code cell again on the researcher's behalf (Re-run buttons), with the usual bookkeeping. */
  async rerunCell(cell: CodeCell): Promise<boolean> {
    const sc = this.panel.sessionContext;
    await sc.ready;
    if (!sc.session?.kernel) {
      return false;
    }
    this.staleModuleCells.delete(cell.model.id);
    this.kernelState.startCellTiming(cell.model.id);
    let ok = false;
    try {
      const reply = await CodeCell.execute(cell, sc);
      ok = !!reply && (reply.content as any).status === 'ok';
    } catch {
      ok = false;
    }
    this.executedSource.set(cell.model.id, cell.model.sharedModel.getSource().trim());
    this.cellExecutedAt.set(cell.model.id, Date.now() / 1000);
    this.staleCells.delete(cell.model.id);
    this.ranSince.add(cell.model.id);
    this.varsCachedAt = 0;
    this.inspectCache.clear();
    void this.kernelState.finishCellTiming(cell, false);
    this.kernelState.scheduleVarsRefresh();
    this.pyModules.syncCellImportDeps();
    this.flow.ran(cell);
    this.projectMemory.check();
    this.decor.updateOutputActions(cell);
    return ok;
  }

  jumpToCell(cellId: string): void {
    const i = this.indexOf(cellId);
    if (i < 0) {
      return;
    }
    const cell = this.nb.widgets[i];
    // If jumping to a cell inside a folded turn, unfold it first
    const t = meta(cell).turn;
    if (t && cell.hasClass('mate-folded-cell')) {
      const req = this.nb.widgets.find(w => meta(w).role === 'prompt' && meta(w).turn === t);
      if (req) {
        this.decor.toggleFold(req);
      }
    }
    this.nb.activeCellIndex = i;
    this.scrollTo(cell);
  }

  /**
   * Make a cell visible: expand the collapsed turn it's hidden in, and unfold it if it's a
   * folded helper (so its code, or a diff in it, can be read before approving).
   */
  revealCell(cell: Cell): void {
    if (cell.hasClass('mate-folded-cell')) {
      const turn = meta(cell).turn;
      const req = this.nb.widgets.find(w => meta(w).role === 'prompt' && meta(w).turn === turn && meta(w).folded);
      if (req) {
        this.decor.toggleFold(req);
      }
    }
    if (cell.model.type === 'code' && meta(cell).helper && meta(cell).helper_folded !== false) {
      setMeta(cell, { helper_folded: false });
      this.pyModules.renderHelperStub(cell as CodeCell);
    }
  }

  /**
   * Bring an approval bar or question into view, even if its cell is far up the notebook
   * (windowed out of the DOM) or hidden in a collapsed turn. Doesn't move the active cell.
   */
  revealWait(cell: Cell, bar: HTMLElement, focus = false): void {
    this.revealCell(cell);
    const i = this.nb.widgets.indexOf(cell);
    const settle = () =>
      requestAnimationFrame(() => {
        if (bar.isConnected) {
          bar.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
          if (focus) {
            (bar.querySelector('button') as HTMLButtonElement | null)?.focus({ preventScroll: true });
          }
          bar.classList.remove('mate-flash');
          void bar.offsetWidth;
          bar.classList.add('mate-flash');
        }
      });
    if (i >= 0) {
      void this.nb.scrollToItem(i, 'center').then(settle, settle);
    } else {
      settle();
    }
  }

  currentWait(t: Turn): IWait | null {
    const all = [...t.approvals.values()];
    return all.length ? all[all.length - 1] : null;
  }

  /** "Show": scroll to what the running turn is waiting for. */
  showWaiting(): void {
    const t = this.turn;
    const w = t && this.currentWait(t);
    const cell = w && this.cellById(w.cellId);
    if (w && cell) {
      this.revealWait(cell, w.bar, true);
    }
  }

  /** Back to the notebook in command mode (Escape, or ArrowUp from an empty line). */
  private toNotebook(index?: number): void {
    if (index !== undefined) {
      this.nb.activeCellIndex = index;
    }
    this.nb.mode = 'command';
    this.nb.activeCell?.node.focus();
  }

  // ---- @-mentions & kernel variables -------------------------------------------

  private async mentionCandidates(): Promise<IMentionCandidate[]> {
    const out: IMentionCandidate[] = [];
    const sc = this.panel.sessionContext;
    const k = sc.session?.kernel ?? null;
    if (k && k.status === 'idle' && Date.now() - this.varsCachedAt > 4000) {
      const raw = await this.kernelState.variables(k);
      if (raw !== null) {
        this.cachedVars = parseVarsOutput(raw).vars;
        this.varsCachedAt = Date.now();
      }
    }
    for (const v of this.cachedVars) {
      out.push({ kind: 'var', token: v.name, label: v.name, detail: v.detail });
    }
    this.nb.widgets.forEach((w, idx) => {
      const m = meta(w);
      if (m.role === 'prompt') {
        return;
      }
      const num = w.model.type === 'code' && (w as CodeCell).model.executionCount
        ? Number((w as CodeCell).model.executionCount)
        : idx + 1;
      const first = w.model.sharedModel.getSource().trim().split('\n')[0] || '(empty)';
      out.push({
        kind: 'cell',
        token: `[${num}]`,
        label: `cell [${num}]`,
        detail: first.slice(0, 64),
        cellId: w.model.id
      });
    });
    const files = await this.conn.requestFiles();
    const curPath = this.panel.context.path;
    for (const mod of this.conn.modules) {
      for (const s of mod.symbols) {
        out.push({
          kind: 'symbol',
          token: `${mod.path}:${s.name}`,
          label: `${mod.path}:${s.name}`,
          detail: `${s.signature} (L${s.line})`
        });
      }
    }
    for (const f of files) {
      if (f === curPath) {
        continue;
      }
      const isNb = f.endsWith('.ipynb');
      out.push({
        kind: isNb ? 'notebook' : 'file',
        token: f,
        label: f,
        detail: isNb ? 'prior notebook (includes digest)' : 'project file'
      });
    }
    return out;
  }

  private resolveMentionedCells(text: string): string[] {
    const refs = extractCellReferences(text);
    const ids = new Set<string>();
    for (const num of refs.numbers) {
      const byExec = this.nb.widgets.find(
        w => w.model.type === 'code' && Number((w as CodeCell).model.executionCount) === num
      );
      if (byExec) {
        ids.add(byExec.model.id);
      } else if (num >= 1 && num <= this.nb.widgets.length) {
        ids.add(this.nb.widgets[num - 1].model.id);
      }
    }
    for (const cid of refs.ids) {
      const c = this.cellById(cid);
      if (c) {
        ids.add(c.model.id);
      }
    }
    return [...ids];
  }

  // ---- tab title status badges -------------------------------------------------

  setTabBadge(badge: 'working' | 'waiting' | 'done' | 'error' | null): void {
    const clean = document.title.replace(TAB_PREFIX_RE, '');
    if (!badge) {
      if (document.title !== clean) {
        document.title = clean;
      }
      this.completedBadge = false;
      return;
    }
    const sym = badge === 'working' ? '●' : badge === 'waiting' ? '?' : badge === 'done' ? '✓' : '!';
    document.title = `${sym} ${clean}`;
    this.completedBadge = badge === 'done' || badge === 'error';
  }

  private clearCompletedBadge(): void {
    if (this.completedBadge && document.visibilityState === 'visible') {
      this.setTabBadge(null);
    }
  }

  // ---- agent and model ---------------------------------------------------------

  choice(agentOverride?: string): IChoice {
    const m = this.nbMeta();
    const s = this.settings();
    const agent = agentOverride || usableAgent(this.conn.agents, m.agent || s.agent || 'claude');
    const saved = this.remembered()[agent];
    if (saved) {
      return { agent, ...saved };
    }
    return agent === 'agy'
      ? { agent, model: s.agyModel || '', effort: s.agyEffort || '' }
      : { agent, model: s.claudeModel || '', effort: s.claudeEffort || '' };
  }

  private remembered(): Record<string, { model: string; effort: string }> {
    const out: Record<string, { model: string; effort: string }> = {};
    for (const [k, v] of Object.entries((this.nbMeta().models || {}) as Record<string, any>)) {
      out[k] = typeof v === 'string' ? { model: v, effort: '' } : { model: v?.model || '', effort: v?.effort || '' };
    }
    return out;
  }

  private setChoice(c: IChoice): void {
    const models = { ...(this.nbMeta().models || {}), [c.agent]: { model: c.model, effort: c.effort } };
    this.setNbMeta({ agent: c.agent, models });
    this.showChoice();
    if (c.agent === 'agy') {
      this.conn.send({ type: 'warm', nb: this.nbid, agent: 'agy' });
    }
  }

  private showChoice(): void {
    const c = this.choice();
    const agents = this.conn.agents;
    for (const line of [this.askLine, this.inline?.line]) {
      line?.setChoice(agentLabel(agents, c.agent), modelName(agents, c), c.effort);
    }
  }

  private openMenu(anchor: HTMLElement): void {
    openModelMenu(anchor, {
      agents: this.conn.agents,
      current: this.choice(),
      remembered: this.remembered(),
      pick: c => this.setChoice(c),
      needModels: agent => {
        if (agent === 'agy') {
          this.conn.send({ type: 'warm', nb: this.nbid, agent });
        }
      },
      hasSession: this.canReset,
      reset: () => this.resetConversation()
    });
  }

  get canReset(): boolean {
    return !this.turn && Object.keys(this.nbMeta().sessions || {}).length > 0;
  }

  resetConversation(): void {
    if (this.turn) {
      Notification.info('Stop the running request before starting a new conversation.', { autoClose: 4000 });
      return;
    }
    this.conn.send({ type: 'reset', nb: this.nbid });
    this.setNbMeta({ sessions: undefined });
    this.ranSince.clear();
    this.restarted = false;
    this.rewound = '';
    Notification.info('Started a new conversation. Cells and kernel variables are unchanged.', { autoClose: 4000 });
  }

  // ---- server ------------------------------------------------------------------

  private attachToServer(): void {
    this.conn.send({
      type: 'attach',
      nb: this.nbid,
      path: this.panel.context.path,
      sessions: this.nbMeta().sessions || {}
    });
    if (this.choice().agent === 'agy') {
      this.conn.send({ type: 'warm', nb: this.nbid, agent: 'agy' });
    }
  }

  private onMessage(m: Msg): void {
    const t = this.turn;
    switch (m.type) {
      case 'hello':
        this.showChoice();
        if (this.contextReady) {
          this.attachToServer();
        }
        return;
      case 'agents':
        this.showChoice();
        this.decor.decorateAll();
        return;
      case 'disconnected':
        if (t) {
          this.finish({ type: 'done', turn: t.id, status: 'error', error: 'lost the connection to the notebook server' });
        }
        return;
      case 'session': {
        const sessions = { ...(this.nbMeta().sessions || {}) };
        if (m.id) {
          sessions[m.agent] = m.id;
        } else {
          delete sessions[m.agent];
        }
        this.setNbMeta({ sessions: Object.keys(sessions).length ? sessions : undefined });
        return;
      }
      case 'notice':
        Notification.warning(m.text, { autoClose: 8000 });
        if (t) {
          t.activity.push({ title: m.text, warn: true });
        }
        return;
      case 'audit_result':
        this.latestAudit = { clean: !!m.clean, issues: m.issues || [], summary: m.summary || '' };
        this.onChanged();
        return;
      case 'exported':
        Notification.success(`Exported ${m.rel_path}`, {
          autoClose: 6000,
          actions: this.hooks.openDoc
            ? [{ label: 'Open', displayType: 'accent', callback: () => this.hooks.openDoc?.(m.rel_path) }]
            : []
        });
        return;
      case 'forked':
        if (this.pendingModularizePkg) {
          const pkg = this.pendingModularizePkg;
          this.pendingModularizePkg = null;
          Notification.success(`Created clean driver notebook ${m.path}`, { autoClose: 4500 });
          this.hooks.scheduleModularizeOnOpen?.(m.path, pkg);
          this.hooks.openDoc?.(m.path);
          return;
        }
        Notification.success(`Branched to ${m.path}`, { autoClose: 4000 });
        this.hooks.openDoc?.(m.path);
        return;
      case 'flow':
        this.flow.update((m.stale || {}) as any);
        return;
      case 'cell_imports_result':
        this.cellModuleDeps.clear();
        for (const [cid, list] of Object.entries((m.deps || {}) as Record<string, string[]>)) {
          if (Array.isArray(list) && list.length) {
            this.cellModuleDeps.set(cid, list);
          }
        }
        return;
      case 'module_changed':
        void this.pyModules.onExternalModuleChanged(String(m.module || ''), String(m.path || ''), Number(m.mtime || 0));
        return;
      case 'module_extracted':
        void this.pyModules.applyExtractedModule(m);
        return;
      case 'modules_reverted':
        for (const modName of (m.modules || []) as string[]) {
          void this.pyModules.hotReloadModule(modName);
        }
        if ((m.paths || []).length) {
          Notification.info(`Reverted module changes (${(m.paths || []).join(', ')})`, { autoClose: 3500 });
        }
        if ((m.kept || []).length) {
          Notification.warning(`Kept ${(m.kept as string[]).join(', ')}: changed since the agent wrote it, so it wasn't reverted.`, {
            autoClose: 8000
          });
        }
        return;
      case 'checkpoints':
        this.checkpointList = Array.isArray(m.checkpoints) ? m.checkpoints : [];
        if (m.saved && m.saved.kind === 'manual') {
          Notification.success(`Saved checkpoint “${m.saved.label}”`, { autoClose: 3000 });
        }
        this.onChanged();
        return;
      case 'checkpoint_data':
        if (Array.isArray(m.checkpoints)) {
          this.checkpointList = m.checkpoints;
        }
        this.snapshots.applyRestoredCheckpoint(m.notebook, m.label || 'Checkpoint');
        return;
    }
    if (m.type === 'tool' && m.chat_ro) {
      void this.tools.runReadOnlyChatTool(m);
      return;
    }
    if (!t || m.turn !== t.id) {
      if (m.type === 'tool') {
        this.conn.send({ type: 'tool_result', nb: this.nbid, call: m.call, status: 'failed', note: 'That turn is over.' });
      }
      return;
    }
    switch (m.type) {
      case 'text':
        this.addText(t, m.text);
        break;
      case 'thought':
        t.thought += String(m.text || '');
        this.decor.renderLive();
        break;
      case 'break':
        this.closeNote(t);
        break;
      case 'activity':
        t.activity.push({ title: m.title, warn: m.warn });
        if (!m.warn) {
          t.live = m.title;
        }
        this.decor.renderLive();
        break;
      case 'tool':
        this.closeNote(t);
        t.tools = t.tools.then(() => this.tools.runTool(t, m));
        break;
      case 'module_event':
        this.closeNote(t);
        this.pyModules.recordTurnModuleEvent(t, m);
        break;
      case 'done':
        void t.tools.then(() => this.finish(m));
        break;
    }
  }

  // ---- asking & prompt queue ---------------------------------------------------

  private async submitFromAskLine(text: string, images: IImageAttachment[], opts: IAskOpts = {}): Promise<void> {
    const slash = parseSlashSubmission(text);
    if (slash) {
      this.askLine.setText('');
      if (this.handleImmediateSlash(slash.cmd, slash.rest)) {
        return;
      }
      let rest = slash.rest;
      if (slash.cmd === 'paper' && arxivIdIn(rest)) {
        // /paper 1706.03762 eq. 1: fetch it into papers/ first, then mention it
        const id = arxivIdIn(rest)!;
        const paper = await this.fetchArxiv(rest);
        if (!paper) {
          this.askLine.setText(text);
          return;
        }
        rest = rest.replace(id.match, '').replace(/\s+/g, ' ').trim();
        rest = `${rest ? rest + ' ' : ''}@${paper.path}`;
      }
      const expanded = this.expandSlashPrompt(slash.cmd, rest);
      if (!expanded) {
        return;
      }
      text = expanded.text;
      opts = { ...opts, ...expanded.opts };
    }
    if (this.turn) {
      this.enqueue(text, images, opts);
      this.askLine.setText('');
      this.askLine.setImages([]);
      return;
    }
    const ok = await this.ask(text, { ...opts, images });
    if (ok) {
      this.askLine.setText('');
      this.askLine.setImages([]);
    }
  }

  /** A PDF dropped or pasted on an ask line: store it under papers/ and mention it there. */
  async addPdf(file: File, line: AskLine): Promise<void> {
    const data = await new Promise<string>((resolve, reject) => {
      const r = new FileReader();
      r.onload = () => resolve(String(r.result || ''));
      r.onerror = () => reject(r.error);
      r.readAsDataURL(file);
    });
    const done = slowToast(`Adding ${file.name} to papers/…`);
    try {
      const m = await this.conn.request({ type: 'paper_upload', name: file.name, data });
      if (m.type === 'paper_error') {
        throw new Error(m.error);
      }
      done(`Added ${m.path}${m.pages ? ` (${m.pages} pages)` : ''}. Mention a page with #p5.`, 'success');
      void this.conn.requestFiles(true);
      line.insertText(`@${m.path} `);
    } catch (e) {
      done(`Couldn't add ${file.name}: ${e instanceof Error ? e.message : e}`, 'error');
    }
  }

  /** The Drawer's Mention button: put @path in the ask line at the end of the notebook. */
  mentionPaper(path: string): void {
    this.askLine.insertText(`@${path} `);
  }

  /** Download an arXiv paper into papers/ (or find it there). */
  async fetchArxiv(text: string): Promise<{ path: string; title?: string } | null> {
    const done = slowToast('Fetching the paper from arXiv…');
    try {
      const m = await this.conn.request({ type: 'paper_arxiv', text });
      if (m.type === 'paper_error') {
        throw new Error(m.error);
      }
      done(`${m.existing ? 'Using' : 'Saved'} ${m.path}${m.title ? `: ${m.title}` : ''}`, 'success');
      void this.conn.requestFiles(true);
      return { path: m.path, title: m.title };
    } catch (e) {
      done(`Couldn't fetch the paper: ${e instanceof Error ? e.message : e}`, 'error');
      return null;
    }
  }

  private handleImmediateSlash(cmd: string, rest: string): boolean {
    if (cmd === 'chat') {
      this.hooks.openChat?.(rest || undefined);
      return true;
    }
    if (cmd === 'checkpoint') {
      this.snapshots.saveCheckpoint(rest || undefined);
      return true;
    }
    if (cmd === 'extract') {
      this.pyModules.openExtractForSelection(rest || undefined);
      return true;
    }
    if (cmd === 'modularize') {
      this.pyModules.startModularizeDriver(rest || undefined);
      return true;
    }
    if (cmd === 'clean') {
      this.timeline.cleanUp(rest || undefined);
      return true;
    }
    if (cmd === 'drawer') {
      this.hooks.toggleDrawer?.();
      return true;
    }
    if (cmd === 'rewind') {
      this.timeline.handleRewindSlash(rest);
      return true;
    }
    if (cmd === 'reset') {
      this.resetConversation();
      return true;
    }
    if (cmd === 'fork') {
      this.snapshots.forkHere(undefined, rest || undefined);
      return true;
    }
    if (cmd === 'export') {
      const fmt = rest.toLowerCase().startsWith('py') ? 'py' : 'md';
      this.exportNotebook(fmt);
      return true;
    }
    return false;
  }

  private expandSlashPrompt(cmd: string, rest: string): { text: string; opts?: IAskOpts } | null {
    if (cmd === 'verify') {
      const prompts = this.nb.widgets.filter(w => meta(w).role === 'prompt' && meta(w).kind !== 'verify');
      const last = prompts.length ? prompts[prompts.length - 1] : null;
      if (last && !rest && !this.turn) {
        this.verifyTurn(last);
        return null;
      }
      const curAgent = this.choice().agent;
      const rev = this.reviewerFor(curAgent);
      return {
        text: rest
          ? `Peer-review this notebook (${rest}): verify shapes, leakage, NaNs, eval/seeds, and equations via peek().`
          : 'Peer-review the analysis in this notebook: verify shapes, leakage, NaNs, eval/seeds, and assumptions via peek().',
        opts: { agentOverride: rev.id, verify: true }
      };
    }
    if (cmd === 'plan') {
      return { text: rest, opts: { plan: 'always' } };
    }
    if (cmd === 'distill') {
      return {
        text:
          'Distill the experiments and results in this notebook so far into a concise, self-contained markdown ' +
          'summary cell (key setup, metrics/findings, and caveats/next steps).' +
          (rest ? ` Focus on: ${rest}` : '')
      };
    }
    if (cmd === 'paper') {
      return {
        text:
          `Reproduce from paper specification${rest ? `: ${rest}` : ''}. First state the equations, tensor shapes, ` +
          'and hyperparameters; call ask_researcher for any ambiguity that affects results; then implement step by ' +
          'step with explicit shape/invariant assertions and a toy sanity check.'
      };
    }
    if (cmd === 'ablate') {
      return {
        text:
          `Run a controlled ablation${rest ? ` varying: ${rest}` : ''}. Keep all baseline settings fixed, ` +
          'compare against the baseline in a concise table/plot, and record the takeaway with log_finding.'
      };
    }
    return { text: rest };
  }

  private enqueue(text: string, images: IImageAttachment[], opts: IAskOpts = {}): void {
    if (!this.history.length || this.history[this.history.length - 1] !== text) {
      this.history.push(text);
    }
    this.queue.push({ text, images, opts });
    this.syncQueueUI();
  }

  private syncQueueUI(): void {
    this.askLine.renderQueue(
      this.queue.map(q => ({ text: q.text, images: q.images.length })),
      this.queuePaused,
      {
        runNow: i => {
          if (this.turn) {
            return;
          }
          const [item] = this.queue.splice(i, 1);
          this.queuePaused = false;
          this.syncQueueUI();
          if (item) {
            void this.ask(item.text, { ...item.opts, images: item.images });
          }
        },
        edit: i => {
          const [item] = this.queue.splice(i, 1);
          if (!this.queue.length) {
            this.queuePaused = false;
          }
          this.syncQueueUI();
          if (item) {
            this.askLine.setText(item.text);
            this.askLine.setImages(item.images);
            this.askLine.focusInput();
          }
        },
        remove: i => {
          this.queue.splice(i, 1);
          if (!this.queue.length) {
            this.queuePaused = false;
          }
          this.syncQueueUI();
        }
      }
    );
  }

  /**
   * Start a turn. With `target`, the request is about that cell; with `fromCell`,
   * that (request) cell is the request.
   */
  async ask(text: string, opts: IAskOpts = {}): Promise<boolean> {
    if (this.turn) {
      if (!opts.fromCell) {
        this.enqueue(text, opts.images || [], opts);
        return true;
      }
      Notification.info('The agent is still working on the last request. Stop it first.', { autoClose: 4000 });
      return false;
    }
    if (!this.requireConnection()) {
      return false;
    }
    if (!this.nb.model) {
      return false;
    }
    const c = this.choice(opts.agentOverride);
    const tid = UUID.uuid4().slice(0, 8);
    let target = opts.target ?? null;
    const cleanupSnap = opts.cleanup ? this.timeline.undoSnapshot('Before clean up') : null;
    const images =
      opts.images && opts.images.length
        ? opts.images
        : opts.fromCell
          ? this.extractCellAttachments(opts.fromCell)
          : [];
    const request = (extra: ICCMeta = {}): ICCMeta => ({
      role: 'prompt',
      kind: opts.verify ? 'verify' : undefined,
      agent: c.agent,
      turn: tid,
      sent: text,
      model: undefined,
      status: undefined,
      elapsed: undefined,
      cells: [],
      edits: {},
      deleted: undefined,
      moved: undefined,
      folded: undefined,
      warnings: [],
      thought: undefined,
      error: undefined,
      ...extra
    });
    let prompt: Cell | null = null;
    if (opts.fromCell) {
      prompt = opts.fromCell;
      setMeta(prompt, request({ target: target ?? undefined }));
      (prompt as MarkdownCell).rendered = true;
    } else if (target && !opts.verify) {
      const tc = this.cellById(target);
      if (tc && this.isBlank(tc)) {
        const i = this.indexOf(tc.model.id);
        const payload = this.buildAttachmentsPayload(text, images);
        prompt = this.insertCell(i, 'markdown', payload.source, request(), payload.attachments);
        this.nb.model.sharedModel.deleteCell(i + 1);
        target = null;
      }
    } else {
      const payload = this.buildAttachmentsPayload(text, images);
      let insertIdx = this.nb.widgets.length;
      if (opts.afterCellId) {
        const afterIdx = this.indexOf(opts.afterCellId);
        if (afterIdx >= 0) {
          insertIdx = afterIdx + 1;
        }
      }
      prompt = this.insertCell(insertIdx, 'markdown', payload.source, request(), payload.attachments);
      if (!opts.afterCellId) {
        this.removeEmptyCellsBefore(prompt);
      }
    }
    if (!this.history.length || this.history[this.history.length - 1] !== text) {
      this.history.push(text);
    }
    const t = new Turn(tid, c.agent, text, target, prompt ? prompt.model.id : null, images, !!opts.verify);
    if (opts.cleanup) {
      t.cleanup = true;
      t.autoCheckpointed = true;
      t.cellsBefore = this.timeline.contentCellCount(prompt?.model.id);
      // snapshot before the request cell was added, so Undo leaves no trace of the clean-up
      t.undoCleanup = cleanupSnap;
    }
    this.turn = t;
    this.closeInline(false);
    this.setTabBadge('working');
    this.timer = window.setInterval(() => this.decor.renderLive(), 1000);
    this.decor.decorateAll();
    this.decor.renderLive();
    this.onChanged();
    if (prompt) {
      this.scrollTo(prompt);
    }
    const explicitAttached = opts.attached?.length ? opts.attached : target ? [target] : [];
    const mentionedCells = this.resolveMentionedCells(text);
    const attachedIds = [...new Set([...explicitAttached, ...mentionedCells])];
    let context: any = {};
    try {
      context = await this.gatherContext(attachedIds);
    } catch (e) {
      console.warn('cellmate: context', e);
    }
    if (this.turn !== t || t.stopping) {
      // stopped while the context was being gathered: never send it
      if (this.turn === t) {
        this.finish({ type: 'done', turn: tid, status: 'stopped' });
      }
      return false;
    }
    this.ranSince.clear();
    this.restarted = false;
    this.rewound = '';
    const known = modelOf(this.conn.agents, c);
    const effort = !known || (known.efforts || []).includes(c.effort) ? c.effort : '';
    const ok = this.conn.send({
      type: 'prompt',
      nb: this.nbid,
      turn: tid,
      agent: c.agent,
      model: c.model,
      effort,
      text,
      images,
      context,
      target: target ?? undefined,
      verify: opts.verify || undefined,
      cleanup: opts.cleanup || undefined,
      plan: opts.plan ?? (this.settings().planFirst && this.settings().planFirst !== 'auto' ? this.settings().planFirst : undefined)
    });
    if (!ok) {
      this.finish({ type: 'done', turn: tid, status: 'error', error: 'not connected to the notebook server' });
    }
    return ok;
  }

  /** The empty code cells a new notebook (or Shift+Enter) leaves just above a request. */
  private removeEmptyCellsBefore(prompt: Cell): void {
    const sm = this.nb.model!.sharedModel;
    let i = this.indexOf(prompt.model.id) - 1;
    while (i >= 0 && this.isBlank(this.nb.widgets[i])) {
      sm.deleteCell(i);
      i--;
    }
  }

  private async gatherContext(attached: string[]): Promise<any> {
    const sc = this.panel.sessionContext;
    const k = sc.session?.kernel ?? null;
    const ctx: any = {
      kernel: sc.kernelDisplayName,
      restarted: this.restarted,
      rewound: this.rewound === 'rewound' || undefined,
      cleaned: this.rewound === 'cleaned' || undefined,
      forked_from: this.nbMeta().forked_from
    };
    if (this.staleCells.size) {
      const staleLabels: string[] = [];
      this.nb.widgets.forEach((w, idx) => {
        if (this.staleCells.has(w.model.id)) {
          const ec = w.model.type === 'code' ? (w as CodeCell).model.executionCount : null;
          staleLabels.push(`[cell ${w.model.id.slice(0, 8)}, run [${ec ?? idx + 1}]]`);
        }
      });
      if (staleLabels.length) {
        ctx.stale = staleLabels;
      }
    }
    if (k && k.status === 'idle') {
      const raw = await this.kernelState.variables(k);
      if (raw !== null) {
        const parsed = parseVarsOutput(raw);
        this.cachedVars = parsed.vars;
        this.varsCachedAt = Date.now();
        ctx.variables = parsed.summary;
        if (parsed.gpu) {
          ctx.gpu = parsed.gpu;
        }
      }
    } else if (k && k.status === 'busy') {
      ctx.busy = true;
    }
    const outOfDate = this.flow.contextLines();
    if (outOfDate.length) {
      ctx.out_of_date = outOfDate;
    }
    ctx.attached = attached.map(id => this.cellJSON(id, true)).filter(Boolean);
    ctx.ran = [...this.ranSince]
      .filter(id => !attached.includes(id))
      .map(id => this.cellJSON(id, true))
      .filter(Boolean);
    ctx.cells = this.nb.widgets.map(w => this.cellJSON(w.model.id, false));
    return ctx;
  }

  /** Ctrl/Cmd+K: ask about the active (or selected) cell(s), on a line opened in the cell. */
  openInline(cell?: Cell | null, prefill?: { text?: string; images?: IImageAttachment[] }): void {
    const selected = cell
      ? [cell]
      : this.nb.widgets.filter(w => this.nb.isSelectedOrActive(w) && meta(w).role !== 'prompt');
    const c = selected.length ? selected[selected.length - 1] : (cell ?? this.nb.activeCell);
    if (!c) {
      if (prefill?.text || prefill?.images?.length) {
        if (prefill.images?.length) {
          prefill.images.forEach(img => this.askLine.addImageAttachment(img));
        }
        if (prefill.text) {
          this.askLine.setText((this.askLine.text ? `${this.askLine.text}\n\n` : '') + prefill.text);
        }
      }
      return this.focusEnd();
    }
    if (meta(c).role === 'prompt') {
      return this.focusEnd();
    }
    const host = this.slot(c, 'header');
    if (!host) {
      void c.ready.then(() => this.openInline(c, prefill));
      return;
    }
    this.closeInline(false);
    const id = c.model.id;
    const attached = selected.length > 1 ? selected.map(w => w.model.id) : [id];
    const line = new AskLine(
      {
        submit: (text, images) => {
          this.closeInline(false);
          if (this.turn) {
            this.enqueue(text, images, { target: id, attached });
          } else {
            void this.ask(text, { target: id, attached, images });
          }
        },
        stop: () => this.stop(),
        openMenu: anchor => this.openMenu(anchor),
        leave: () => this.closeInline(true),
        mentions: () => this.mentionCandidates(),
        addPdf: file => void this.addPdf(file, line)
      },
      'cell',
      this.history
    );
    line.setSelectedCount(attached.length);
    if (prefill?.images?.length) {
      line.setImages(prefill.images);
    }
    if (prefill?.text) {
      line.setText(prefill.text);
    }
    Widget.attach(line, host, host.firstChild as HTMLElement | null);
    this.inline = { line, cellId: id };
    c.addClass('mate-asking');
    this.showChoice();
    line.focusInput();
    this.scrollTo(c);
  }

  private closeInline(refocus: boolean): void {
    if (!this.inline) {
      return;
    }
    const { line, cellId } = this.inline;
    this.inline = null;
    this.cellById(cellId)?.removeClass('mate-asking');
    if (line.isAttached) {
      Widget.detach(line);
    }
    line.dispose();
    if (refocus) {
      const i = this.indexOf(cellId);
      this.toNotebook(i >= 0 ? i : undefined);
    }
  }

  /** Ctrl/Cmd+Shift+Enter: the line at the end. */
  focusEnd(): void {
    this.askLine.node.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
    this.askLine.focusInput();
  }

  /** P: turn the active cell into a request (sent with Shift+Enter). */
  toPrompt(): void {
    let c = this.nb.activeCell;
    if (!c || meta(c).role === 'prompt') {
      return;
    }
    if (c.model.type !== 'markdown') {
      NotebookActions.changeCellType(this.nb, 'markdown');
      c = this.nb.activeCell;
    }
    if (!c) {
      return;
    }
    setMeta(c, { role: 'prompt', agent: this.choice().agent });
    (c as MarkdownCell).rendered = false;
    this.decor.decorateAll();
    this.nb.mode = 'edit';
  }

  // ---- runs of request cells (Shift+Enter) -------------------------------------

  private batchFor(): { count: number; prompts: { cell: Cell; active: boolean }[] } {
    if (!this.batch) {
      const b = { count: 0, prompts: [] as { cell: Cell; active: boolean }[] };
      this.batch = b;
      window.setTimeout(() => {
        this.batch = null;
        this.flushBatch(b);
      }, 0);
    }
    return this.batch;
  }

  private onScheduled(_: any, args: { notebook: any; cell: Cell }): void {
    if (args.notebook === this.nb) {
      this.batchFor().count++;
      if (args.cell.model.type === 'code') {
        this.kernelState.startCellTiming(args.cell.model.id);
      }
    }
  }

  private onExecuted(_: any, args: { notebook: any; cell: Cell; success: boolean }): void {
    if (args.notebook !== this.nb) {
      return;
    }
    const cell = args.cell;
    const m = meta(cell);
    if (cell.model.type === 'markdown') {
      const b = this.batchFor();
      b.count++;
      if (m.role === 'prompt') {
        const src = cell.model.sharedModel.getSource().trim();
        if (src && src !== m.sent) {
          b.prompts.push({ cell, active: this.nb.activeCell === cell });
        }
        return;
      }
    }
    if (cell.model.type === 'code') {
      this.executedSource.set(cell.model.id, cell.model.sharedModel.getSource().trim());
      this.cellExecutedAt.set(cell.model.id, Date.now() / 1000);
      this.staleCells.delete(cell.model.id);
      this.staleModuleCells.delete(cell.model.id);
      void this.kernelState.finishCellTiming(cell as CodeCell, true);
      this.decor.updateOutputActions(cell as CodeCell);
      this.pyModules.syncCellImportDeps();
      this.flow.ran(cell);
      this.projectMemory.check();
    }
    this.changed.delete(cell.model.id);
    this.slot(cell, 'footer')?.querySelector(':scope > .mate-changed')?.remove();
    this.ranSince.add(cell.model.id);
    this.varsCachedAt = 0;
    this.inspectCache.clear();
    this.kernelState.scheduleVarsRefresh();
  }

  private flushBatch(b: { count: number; prompts: { cell: Cell; active: boolean }[] }): void {
    if (!b.prompts.length) {
      return;
    }
    const only = b.prompts[0];
    if (b.count > 1 || b.prompts.length > 1 || !only.active || only.cell.isDisposed) {
      Notification.info('Requests are sent one at a time: press Shift+Enter on the request itself.', {
        autoClose: 5000
      });
      return;
    }
    const cell = only.cell;
    const m = meta(cell);
    if (this.turn) {
      Notification.info('The agent is still working on the last request. Stop it first.', { autoClose: 4000 });
      return;
    }
    if (!this.requireConnection()) {
      return;
    }
    if (this.timeline.hasUndoableChanges(m)) {
      this.timeline.undo(cell, true);
    }
    if (m.sent !== undefined) {
      // re-asking an edited request: the old answer is gone, so the agent forgets it too
      this.timeline.purgeAgentContext();
    }
    void this.ask(cell.model.sharedModel.getSource().trim(), {
      fromCell: cell,
      target: m.target,
      verify: m.kind === 'verify',
      agentOverride: m.agent
    });
  }

  // ---- the agent's words -------------------------------------------------------

  /** A cell's request gets a request cell once the agent adds something below it. */
  ensureRequest(t: Turn): void {
    if (t.promptId) {
      return;
    }
    const tc = t.target ? this.cellById(t.target) : null;
    const i = tc ? this.indexOf(tc.model.id) + 1 : this.nb.widgets.length;
    const payload = this.buildAttachmentsPayload(t.text, t.images);
    const p = this.insertCell(
      i,
      'markdown',
      payload.source,
      {
        role: 'prompt',
        kind: t.verify ? 'verify' : undefined,
        agent: t.agent,
        turn: t.id,
        sent: t.text,
        target: t.target ?? undefined,
        cells: [],
        edits: {}
      },
      payload.attachments
    );
    t.promptId = p.model.id;
    t.cursorId = p.model.id;
    const words = t.pending;
    t.pending = '';
    if (words.trim()) {
      this.addText(t, words);
      this.closeNote(t);
    }
    this.decor.decorateAll();
    this.onChanged();
  }

  private addText(t: Turn, text: string): void {
    if (t.cleanup) {
      t.noteText += text;
      return;
    }
    if (!t.promptId) {
      t.pending += text;
      return;
    }
    t.noteText += text;
    if (!t.noteId && !t.noteText.trim()) {
      return;
    }
    if (!t.noteId) {
      const cell = this.insertForTurn(t, 'markdown', defangRemoteImages(t.noteText.trim()), { note: true });
      t.noteId = cell.model.id;
      this.scrollTo(cell);
      return;
    }
    if (t.noteTimer === null) {
      t.noteTimer = window.setTimeout(() => {
        t.noteTimer = null;
        this.flushNote(t);
      }, 120);
    }
  }

  private flushNote(t: Turn): void {
    if (!t.noteId) {
      return;
    }
    const c = this.cellById(t.noteId);
    if (c) {
      const sm = c.model.sharedModel as any;
      const next = defangRemoteImages(t.noteText.trim());
      if (typeof sm.transact === 'function') {
        sm.transact(() => sm.setSource(next), false);
      } else {
        sm.setSource(next);
      }
      (c as MarkdownCell).rendered = true;
    }
  }

  private closeNote(t: Turn): void {
    if (t.cleanup) {
      if (t.noteText.trim()) {
        t.summary = t.noteText.trim();
      }
      t.noteText = '';
      return;
    }
    if (t.noteTimer !== null) {
      window.clearTimeout(t.noteTimer);
      t.noteTimer = null;
    }
    if (t.noteId) {
      this.flushNote(t);
      const c = this.cellById(t.noteId);
      if (c && !t.noteText.trim()) {
        const gone = t.noteId;
        this.nb.model!.sharedModel.deleteCell(this.indexOf(gone));
        t.created = t.created.filter(id => id !== gone);
        if (t.cursorId === gone) {
          t.cursorId = t.created.length ? t.created[t.created.length - 1] : t.promptId ?? t.target ?? '';
        }
      }
    }
    t.noteId = null;
    t.noteText = '';
  }

  // ---- stop, finish, verify ----------------------------------------------------

  stop(): void {
    const t = this.turn;
    if (!t || t.stopping) {
      return;
    }
    t.stopping = true;
    for (const cancel of [...t.approvals.keys()]) {
      cancel();
    }
    if (t.executing) {
      void this.panel.sessionContext.session?.kernel?.interrupt();
    }
    this.conn.send({ type: 'stop', nb: this.nbid, turn: t.id });
    this.decor.renderLive();
    window.setTimeout(() => {
      if (this.turn === t) {
        this.finish({ type: 'done', turn: t.id, status: 'stopped' });
      }
    }, 20000);
  }

  get running(): boolean {
    return this.turn !== null;
  }

  private finish(m: Msg): void {
    const t = this.turn;
    if (!t || (m.turn && m.turn !== t.id)) {
      return;
    }
    this.closeNote(t);
    for (const cancel of [...t.approvals.keys()]) {
      cancel();
    }
    if (t.pending.trim()) {
      if (t.changedTarget && !t.promptId) {
        t.explanation = (t.explanation + ' ' + t.pending.trim()).trim();
        t.pending = '';
      } else {
        this.ensureRequest(t);
        this.closeNote(t);
      }
    }
    this.turn = null;
    if (this.timer !== null) {
      window.clearInterval(this.timer);
      this.timer = null;
    }
    const elapsed = m.elapsed ?? Math.round((Date.now() - t.started) / 100) / 10;
    const prompt = t.promptId ? this.cellById(t.promptId) : null;
    if (prompt) {
      setMeta(prompt, {
        status: m.status,
        elapsed,
        model: m.model_label || m.model || undefined,
        cells: t.created.filter(id => this.indexOf(id) >= 0),
        edits: t.edits,
        deleted: t.deleted.length ? t.deleted : undefined,
        moved: t.moved.length ? t.moved : undefined,
        modules: t.modules.length ? t.modules : undefined,
        thought: t.thought.trim() ? t.thought.trim().slice(0, 6000) : undefined,
        warnings: t.activity.filter(a => a.warn).map(a => a.title),
        error: m.status === 'error' ? String(m.error || 'unknown error') : undefined
      });
      this.lastActivity.set(t.promptId!, t.activity);
    }
    if (t.target) {
      const tc = this.cellById(t.target);
      tc?.removeClass('mate-target-live');
      tc && this.slot(tc, 'header')?.querySelector(':scope > .mate-bar-live')?.remove();
      if (tc && t.changedTarget && !prompt) {
        this.timeline.showChanged(t, tc);
      }
    }
    const backgrounded = document.visibilityState !== 'visible' || !document.hasFocus();
    if (backgrounded) {
      this.setTabBadge(m.status === 'error' ? 'error' : 'done');
      this.kernelState.maybeDesktopNotify(
        m.status === 'error' ? `${agentLabel(this.conn.agents, t.agent)} stopped` : `${agentLabel(this.conn.agents, t.agent)} finished`,
        `${this.title} (${formatDuration(elapsed * 1000)}): ${t.text.slice(0, 90)}`,
        elapsed * 1000,
        prompt ?? undefined
      );
    } else {
      this.setTabBadge(null);
    }
    this.askLine.setRunning(false);
    const who = agentLabel(this.conn.agents, t.agent);
    if (t.cleanup) {
      this.timeline.finishCleanup(t, m);
    } else if (m.status === 'error') {
      Notification.error(`${who} stopped: ${m.error}`, { autoClose: 12000 });
    } else if (m.note) {
      Notification.warning(`${who}: ${m.note}`, { autoClose: 8000 });
    } else if (m.status === 'ok' && !prompt && !t.changedTarget) {
      Notification.info(`${who} finished without changing anything.`, { autoClose: 4000 });
    }
    this.decor.decorateAll();
    this.onChanged();
    if (prompt && m.status === 'ok' && !t.cleanup) {
      this.decor.offerRename(meta(prompt).sent || '');
    }

    // Drain prompt queue if finished cleanly; pause queue on error/stop so issues don't cascade
    if (this.queue.length > 0) {
      if (m.status === 'ok' && !this.queuePaused) {
        const next = this.queue.shift()!;
        this.syncQueueUI();
        void this.ask(next.text, { ...next.opts, images: next.images });
      } else {
        this.queuePaused = true;
        this.syncQueueUI();
      }
    }
  }

  reviewerFor(turnAgent: string): { id: string; label: string; cross: boolean } {
    const other = turnAgent === 'claude' ? 'agy' : 'claude';
    const otherInfo = agentOf(this.conn.agents, other);
    if (otherInfo?.available) {
      return { id: other, label: agentLabel(this.conn.agents, other), cross: true };
    }
    return { id: turnAgent, label: agentLabel(this.conn.agents, turnAgent), cross: false };
  }

  verifyTurn(promptCell: Cell): void {
    if (this.turn) {
      return;
    }
    const m = meta(promptCell);
    const rev = this.reviewerFor(m.agent || 'claude');
    const createdIds = (m.cells || []).filter(id => this.indexOf(id) >= 0);
    const editedIds = Object.keys(m.edits || {}).filter(id => this.indexOf(id) >= 0);
    const attached = [...new Set([promptCell.model.id, ...createdIds, ...editedIds])];
    const lastId = createdIds.length ? createdIds[createdIds.length - 1] : promptCell.model.id;
    const origWho = agentLabel(this.conn.agents, m.agent || 'claude');
    const summary = (m.sent || promptCell.model.sharedModel.getSource()).trim().split('\n')[0].slice(0, 90);
    const reqText = `Verify ${origWho}'s turn (“${summary}”): check shapes, leakage, NaNs, eval/seed invariants, and assumptions.`;
    void this.ask(reqText, {
      agentOverride: rev.id,
      afterCellId: lastId,
      attached,
      verify: true
    });
  }

  // ---- reproducibility audit, export & fork ------------------------------------

  auditReport(): IAuditReport | null {
    return this.latestAudit;
  }

  runAudit(): void {
    void this.tools.collectAuditPayload().then(payload => {
      this.conn.send({ type: 'audit', nb: this.nbid, ...payload });
    });
  }

  fixReproducibility(): void {
    this.snapshots.saveCheckpoint('Before reproducibility fix', 'auto');
    void this.ask(
      'Call check_reproducibility() and fix the reported reproducibility and hidden-state issues so this notebook runs cleanly top to bottom.'
    );
  }

  private resolveCellFromNode(node: Node): { cellId: string; cellNum: number } | null {
    const elNode = node.nodeType === Node.ELEMENT_NODE ? (node as HTMLElement) : node.parentElement;
    const cellDom = elNode?.closest('.jp-Cell');
    if (!cellDom) {
      return null;
    }
    const idx = this.nb.widgets.findIndex(w => w.node === cellDom);
    if (idx < 0) {
      return null;
    }
    const w = this.nb.widgets[idx];
    const num =
      w.model.type === 'code' && (w as CodeCell).model.executionCount
        ? Number((w as CodeCell).model.executionCount)
        : idx + 1;
    return { cellId: w.model.id, cellNum: num };
  }

  private handlePanelKeyDown(e: KeyboardEvent): void {
    if (this.activeApproval) {
      // Only from the waiting cell itself (focus inside it, or selected in command mode):
      // Alt+Enter is also JupyterLab's "run and insert below", and must never approve a
      // change the researcher is not looking at.
      const waitingCell = this.cellById(this.activeApproval.cellId);
      const inWaiting = !!waitingCell && e.target instanceof Node && waitingCell.node.contains(e.target);
      const inAskLine = e.target instanceof Element && !!e.target.closest('.mate-ask');
      const atWaiting =
        inWaiting || inAskLine || (!!waitingCell && this.nb.mode === 'command' && this.nb.activeCell === waitingCell);
      if (atWaiting && e.altKey && !e.ctrlKey && !e.metaKey && e.key === 'Enter') {
        e.preventDefault();
        e.stopPropagation();
        this.activeApproval.accept();
        return;
      }
      if (atWaiting && e.altKey && !e.ctrlKey && !e.metaKey && e.key === 'Backspace') {
        e.preventDefault();
        e.stopPropagation();
        this.activeApproval.reject();
        return;
      }
      if ((e.metaKey || e.ctrlKey) && !e.altKey && !e.shiftKey && e.key === 'Enter') {
        if (inWaiting) {
          e.preventDefault();
          e.stopPropagation();
          this.activeApproval.accept();
          return;
        }
      }
    }
    if (this.activeQuestion && !e.altKey && !e.ctrlKey && !e.metaKey && /^[1-6]$/.test(e.key)) {
      const targetEl = e.target as HTMLElement | null;
      const tag = targetEl?.tagName;
      if (tag !== 'INPUT' && tag !== 'TEXTAREA' && !targetEl?.closest('.cm-editor')) {
        if (this.activeQuestion.pick(Number(e.key) - 1)) {
          e.preventDefault();
          e.stopPropagation();
        }
      }
    }
  }

  exportNotebook(fmt: 'md' | 'py'): void {
    const nbJson = (this.nb.model as any)?.toJSON?.();
    this.conn.send({ type: 'export', nb: this.nbid, format: fmt, notebook: nbJson });
  }

  outline(): IOutlineEntry[] {
    const entries: IOutlineEntry[] = [];
    for (const w of this.nb.widgets) {
      const m = meta(w);
      if (m.role === 'prompt') {
        const src = (m.sent || w.model.sharedModel.getSource()).trim().split('\n')[0] || 'Request';
        const who = agentLabel(this.conn.agents, m.agent || 'claude');
        const state = this.decor.requestState(w);
        const sub =
          state === 'working' || state === 'waiting'
            ? `${who} · ${state}`
            : `${m.model || who}${m.elapsed !== undefined ? ` · ${secs(m.elapsed * 1000)}` : ''}`;
        const endIdx = this.timeline.endIndexOfTurn(w);
        entries.push({
          cellId: w.model.id,
          kind: 'turn',
          title: src.slice(0, 72),
          subtitle: sub,
          state,
          folded: !!m.folded,
          hasAfter: endIdx >= 0 && endIdx < this.nb.widgets.length - 1,
          prediction: m.plan?.status === 'approved' ? m.plan.verdict?.outcome || 'open' : undefined
        });
      } else if (w.model.type === 'markdown' && !m.role) {
        const line = w.model.sharedModel.getSource().trim().split('\n')[0] || '';
        const hm = /^(#{1,4})\s+(.+)$/.exec(line);
        if (hm) {
          entries.push({
            cellId: w.model.id,
            kind: 'heading',
            level: hm[1].length,
            title: hm[2].trim().slice(0, 72)
          });
        }
      }
    }
    return entries;
  }

  private dispose(): void {
    if (this.turn) {
      this.stop();
    }
    this.setTabBadge(null);
    window.removeEventListener('focus', this.onWindowFocus);
    document.removeEventListener('visibilitychange', this.onWindowFocus);
    this.panel.node.removeEventListener('keydown', this.onPanelKeyDown, true);
    this.selectionCtrl.dispose();
    this.hoverCtrl.dispose();
    if (this.varsRefreshTimer !== null) {
      window.clearTimeout(this.varsRefreshTimer);
    }
    this.closeInline(false);
    this.conn.send({ type: 'detach', nb: this.nbid });
    this.unsubscribe();
    NotebookActions.executed.disconnect(this.onExecuted, this);
    NotebookActions.executionScheduled.disconnect(this.onScheduled, this);
    if (this.timer !== null) {
      window.clearInterval(this.timer);
    }
  }

  turn: Turn | null = null;

  private queue: IQueuedPrompt[] = [];

  private queuePaused = false;

  private inline: { line: AskLine; cellId: string } | null = null;

  private timer: number | null = null;

  contextReady = false;

  private completedBadge = false;

  private history: string[] = [];

  cachedVars: IVarEntry[] = [];

  varsCachedAt = 0;

  executedSource = new Map<string, string>();

  staleCells = new Set<string>();

  private latestAudit: IAuditReport | null = null;

  private ranSince = new Set<string>();

  restarted = false;

  /** Why the agent's conversation was reset since its last turn, for the next turn's context. */
  rewound: '' | 'rewound' | 'cleaned' = '';

  suppressTurnCascade = false;

  knownPromptTurns = new Map<string, { turn: string; modules?: IModuleEditRecord[] }>();

  private pendingReady = new WeakSet<Cell>();

  private batch: { count: number; prompts: { cell: Cell; active: boolean }[] } | null = null;

  beforeEdit = new Map<string, { outputs: any[]; count: number | null }>();

  changed = new Map<string, { before: string; snap?: { outputs: any[]; count: number | null } }>();

  lastActivity = new Map<string, IActivity[]>();

  checkpointList: ICheckpointSummary[] = [];

  inspectCache = new Map<string, IVarInspection>();

  cellExecutedAt = new Map<string, number>();

  cellModuleDeps = new Map<string, string[]>();

  staleModuleCells = new Map<string, string>();

  pendingModularizePkg: string | null = null;

  varsRefreshTimer: number | null = null;

  activeApproval: { owner: HTMLElement; cellId: string; accept: () => void; reject: () => void } | null = null;

  activeQuestion: { owner: HTMLElement; pick: (idx: number) => boolean } | null = null;

  selectionCtrl: SelectionAskController;

  private hoverCtrl: VariableHoverController;

  private onPanelKeyDown: (e: KeyboardEvent) => void;

  private onWindowFocus: () => void;

  private unsubscribe: () => void;
}
