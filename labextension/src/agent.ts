/**
 * One notebook's agent and research workbench controller.
 *
 * The researcher asks in the notebook itself: on the line at its end (the next
 * step), or with Ctrl/Cmd+K on a cell (this cell). Images can be pasted and
 * files/variables/cells @-mentioned; follow-ups can be queued while long GPU
 * runs execute; completed turns can be folded or cross-verified by the other
 * agent; figures/tables can be pinned into the toggleable Research Drawer.
 */
import { Dialog, InputDialog, Notification, showDialog } from '@jupyterlab/apputils';
import { Cell, CodeCell, MarkdownCell } from '@jupyterlab/cells';
import { NotebookActions, NotebookPanel } from '@jupyterlab/notebook';
import { Kernel, KernelMessage } from '@jupyterlab/services';
import { UUID } from '@lumino/coreutils';
import { Widget } from '@lumino/widgets';

import { AskLine } from './askline';
import { agentLabel, agentOf, IChoice, modelName, modelOf } from './catalog';
import { Connection, Msg } from './connection';
import { lineDiff } from './diff';
import { IAuditReport, ICheckpointSummary, IDrawerNotebook, IOutlineEntry } from './drawer';
import { openExtractDialog } from './extract';
import {
  IVarInspection,
  VariableHoverController,
  buildInspectVarCode,
  parseInspectOutput
} from './inspector';
import { IMentionCandidate, extractCellReferences, parseSlashSubmission } from './mentions';
import { hideDiff, showDiff } from './mergediff';
import { openModelMenu } from './modelmenu';
import { SelectionAskController } from './selection';
import {
  ICCMeta,
  ICellTelemetry,
  IDeletedCell,
  IImageAttachment,
  IModuleEditRecord,
  IMovedCell,
  IPinnedItem,
  IVarEntry,
  KEY,
  VARS_CODE,
  el,
  extractPythonSignatures,
  formatDuration,
  formatTelemetryPill,
  meta,
  outputsText,
  parseVarsOutput,
  plainCellMeta,
  setMeta,
  slugify
} from './util';

export interface ISettings {
  agent: string;
  claudeModel: string;
  claudeEffort: string;
  agyModel: string;
  agyEffort: string;
  askBefore: Record<string, boolean>;
  suggestRename: boolean;
  notifyLongRunsSeconds: number;
}

export const DEFAULT_SETTINGS: ISettings = {
  agent: 'claude',
  claudeModel: '',
  claudeEffort: '',
  agyModel: '',
  agyEffort: '',
  askBefore: {
    shell: true,
    delete: true,
    install: true,
    overwrite: true,
    editMyCells: true,
    editProjectFiles: true
  },
  suggestRename: true,
  notifyLongRunsSeconds: 20
};

const CUDA_PEAK_CODE = `
def __cc_cuda_mem():
    import sys
    torch = sys.modules.get("torch")
    if torch is not None:
        try:
            if torch.cuda.is_available():
                idx = torch.cuda.current_device()
                cur = torch.cuda.memory_allocated(idx) / (1024 ** 3)
                peak = torch.cuda.max_memory_allocated(idx) / (1024 ** 3)
                torch.cuda.reset_peak_memory_stats(idx)
                print(f"__CC_VRAM__:{cur:.3f},{peak:.3f}")
        except Exception:
            pass
try:
    __cc_cuda_mem()
finally:
    globals().pop("__cc_cuda_mem", None)
`;

const RISK: Record<string, string> = {
  shell: 'runs a shell command',
  delete: 'deletes or moves files',
  install: 'installs packages',
  overwrite: 'overwrites a file'
};

const TAB_PREFIX_RE = /^(?:[●?✓!]\s+)/;

interface IActivity {
  title: string;
  warn?: boolean;
  code?: string;
  output?: string;
}

interface IToolResult {
  status: string;
  [key: string]: any;
}

interface IDecision {
  ok: boolean;
  reason: string;
}

interface IAskOpts {
  target?: string;
  attached?: string[];
  fromCell?: Cell;
  images?: IImageAttachment[];
  agentOverride?: string;
  afterCellId?: string;
  verify?: boolean;
  /** /clean: tidy the notebook in place, then drop request cells (see cleanUp). */
  cleanup?: boolean;
}

/** Something the turn is waiting on the researcher for: an approval bar or a question. */
interface IWait {
  /** Status line text, e.g. "Waiting for your OK to run a cell". */
  what: string;
  cellId: string;
  bar: HTMLElement;
}

interface IQueuedPrompt {
  text: string;
  images: IImageAttachment[];
  opts: IAskOpts;
}

class Turn {
  constructor(
    readonly id: string,
    readonly agent: string,
    readonly text: string,
    /** Asked from this cell (Ctrl/Cmd+K). */
    readonly target: string | null,
    /** The request cell; for a cell's request, made only once the agent adds cells. */
    public promptId: string | null,
    readonly images: IImageAttachment[] = [],
    readonly verify = false
  ) {
    this.cursorId = promptId ?? target ?? '';
  }
  cursorId: string;
  created: string[] = [];
  edits: Record<string, string> = {};
  deleted: IDeletedCell[] = [];
  moved: IMovedCell[] = [];
  modules: IModuleEditRecord[] = [];
  noteId: string | null = null;
  noteText = '';
  noteTimer: number | null = null;
  thought = '';
  /** A cell's request: the agent's words before it's clear where they belong. */
  pending = '';
  /** ...which explain its change to that cell, if that's what it did. */
  explanation = '';
  changedTarget = false;
  activity: IActivity[] = [];
  live = '';
  started = Date.now();
  stopping = false;
  executing = false;
  waiting = false;
  autoCheckpointed = false;
  /** Open approvals and questions: cancel function -> what it is and where its bar is. */
  approvals = new Map<() => void, IWait>();
  tools: Promise<void> = Promise.resolve();
  /** A clean-up turn: no per-cell confirmations, no note cells, flattened when done. */
  cleanup = false;
  /** Clean-up: the agent's last words, shown in the closing toast instead of a note cell. */
  summary = '';
  /** Clean-up: puts back the exact notebook from before it. */
  undoCleanup: (() => void) | null = null;
  cellsBefore = 0;
}

function secs(ms: number): string {
  const s = Math.round(ms / 1000);
  return s < 60 ? `${s} s` : `${Math.floor(s / 60)} min ${s % 60} s`;
}

function latestThoughtLine(raw: string): string {
  const lines = raw
    .split('\n')
    .map(l => l.replace(/^[#>*\-\s]+/, '').trim())
    .filter(Boolean);
  if (!lines.length) {
    return '';
  }
  const last = lines[lines.length - 1];
  return last.length > 72 ? last.slice(0, 71) + '…' : last;
}

export interface IHostHooks {
  openDoc?: (path: string, opts?: { split?: boolean; line?: number }) => void;
  toggleDrawer?: () => void;
  openChat?: (initialPrompt?: string) => void;
  prefillChat?: (text: string, images?: IImageAttachment[]) => void;
  scheduleModularizeOnOpen?: (path: string, pkgDir: string) => void;
}

export class NotebookAgent implements IDrawerNotebook {
  readonly nbid = UUID.uuid4();
  readonly askLine: AskLine;

  constructor(
    readonly panel: NotebookPanel,
    private conn: Connection,
    private settings: () => ISettings,
    private onChanged: () => void = () => undefined,
    private hooks: IHostHooks = {}
  ) {
    this.askLine = new AskLine(
      {
        submit: (text, images) => {
          void this.submitFromAskLine(text, images);
        },
        stop: () => this.stop(),
        openMenu: anchor => this.openMenu(anchor),
        leave: () => this.toNotebook(),
        mentions: () => this.mentionCandidates()
      },
      'end',
      this.history
    );
    // The line at the end of the notebook replaces "Click to add a cell".
    (panel.content.layout as any).footer = this.askLine;

    this.onWindowFocus = () => this.clearCompletedBadge();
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
      inspectVar: name => this.inspectVar(name),
      mentionInNotebook: name => this.mentionVar(name, 'notebook'),
      askInChat: name => this.mentionVar(name, 'chat')
    });

    this.unsubscribe = conn.onNotebook(this.nbid, m => this.onMessage(m));
    NotebookActions.executed.connect(this.onExecuted, this);
    NotebookActions.executionScheduled.connect(this.onScheduled, this);
    panel.sessionContext.statusChanged.connect((_, status) => {
      if (status === 'restarting' || status === 'autorestarting') {
        this.restarted = true;
      }
    });
    panel.sessionContext.kernelChanged.connect(() => {
      this.restarted = true;
    });
    panel.context.pathChanged.connect(() => {
      this.conn.send({ type: 'path', nb: this.nbid, path: panel.context.path });
      this.onChanged();
    });
    panel.disposed.connect(() => this.dispose());
    void panel.context.ready.then(() => {
      this.contextReady = true;
      for (const w of this.nb.widgets) {
        if (w.model.type === 'code' && (w as CodeCell).model.executionCount !== null) {
          this.executedSource.set(w.model.id, w.model.sharedModel.getSource().trim());
        }
      }
      this.nb.model?.cells.changed.connect(() => this.onCellsModelChanged());
      this.decorateAll();
      this.showChoice();
      this.onChanged();
      void this.refreshVarsAsync();
      this.syncCellImportDeps();
      if (this.conn.connected) {
        this.attachToServer();
      }
    });
  }

  get path(): string {
    return this.panel.context.path;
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

  private get nb() {
    return this.panel.content;
  }

  private nbMeta(): any {
    return (this.nb.model?.getMetadata(KEY) as any) || {};
  }

  private setNbMeta(patch: any): void {
    const next: any = { ...this.nbMeta(), ...patch };
    for (const k of Object.keys(next)) {
      if (next[k] === undefined) {
        delete next[k];
      }
    }
    this.nb.model?.setMetadata(KEY, next);
  }

  private indexOf(id: string): number {
    return this.nb.widgets.findIndex(w => w.model.id === id);
  }

  private cellById(id: string): Cell | null {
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

  private isBlank(c: Cell): boolean {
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

  private extractCellAttachments(cell: Cell): IImageAttachment[] {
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

  private insertCell(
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
  private insertForTurn(t: Turn, type: 'code' | 'markdown', source: string, extra: ICCMeta = {}): Cell {
    let i = this.indexOf(t.cursorId);
    i = i < 0 ? this.nb.widgets.length : i + 1;
    const cell = this.insertCell(i, type, source, { role: 'agent', agent: t.agent, turn: t.id, ...extra });
    t.cursorId = cell.model.id;
    t.created.push(cell.model.id);
    this.scheduleDecorate();
    return cell;
  }

  private cellJSON(id: string, full: boolean): any {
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
  private slot(cell: Cell, which: 'header' | 'footer'): HTMLElement | null {
    const host = cell.node.querySelector(
      `:scope > ${which === 'header' ? '.jp-CellHeader' : '.jp-CellFooter'}`
    ) as HTMLElement | null;
    if (!host && !cell.isDisposed && !this.pendingReady.has(cell)) {
      this.pendingReady.add(cell);
      void cell.ready.then(() => {
        this.pendingReady.delete(cell);
        if (!cell.isDisposed) {
          this.decorate(cell, this.nb.widgets.indexOf(cell));
        }
      });
    }
    return host;
  }

  private scrollTo(cell: Cell): void {
    requestAnimationFrame(() => cell.node.scrollIntoView({ block: 'nearest', behavior: 'smooth' }));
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
        this.toggleFold(req);
      }
    }
    this.nb.activeCellIndex = i;
    this.scrollTo(cell);
  }

  /**
   * Make a cell visible: expand the collapsed turn it's hidden in, and unfold it if it's a
   * folded helper (so its code, or a diff in it, can be read before approving).
   */
  private revealCell(cell: Cell): void {
    if (cell.hasClass('mate-folded-cell')) {
      const turn = meta(cell).turn;
      const req = this.nb.widgets.find(w => meta(w).role === 'prompt' && meta(w).turn === turn && meta(w).folded);
      if (req) {
        this.toggleFold(req);
      }
    }
    if (cell.model.type === 'code' && meta(cell).helper && meta(cell).helper_folded !== false) {
      setMeta(cell, { helper_folded: false });
      this.renderHelperStub(cell as CodeCell);
    }
  }

  /**
   * Bring an approval bar or question into view, even if its cell is far up the notebook
   * (windowed out of the DOM) or hidden in a collapsed turn. Doesn't move the active cell.
   */
  private revealWait(cell: Cell, bar: HTMLElement, focus = false): void {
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

  private currentWait(t: Turn): IWait | null {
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
      const raw = await this.variables(k);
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

  private setTabBadge(badge: 'working' | 'waiting' | 'done' | 'error' | null): void {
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

  private choice(agentOverride?: string): IChoice {
    const m = this.nbMeta();
    const s = this.settings();
    const agent = agentOverride || m.agent || s.agent || 'claude';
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
        this.decorateAll();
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
      case 'cell_imports_result':
        this.cellModuleDeps.clear();
        for (const [cid, list] of Object.entries((m.deps || {}) as Record<string, string[]>)) {
          if (Array.isArray(list) && list.length) {
            this.cellModuleDeps.set(cid, list);
          }
        }
        return;
      case 'module_changed':
        void this.onExternalModuleChanged(String(m.module || ''), String(m.path || ''), Number(m.mtime || 0));
        return;
      case 'module_extracted':
        void this.applyExtractedModule(m);
        return;
      case 'modules_reverted':
        for (const modName of (m.modules || []) as string[]) {
          void this.hotReloadModule(modName);
        }
        Notification.info(`Reverted module changes (${(m.paths || []).join(', ')})`, { autoClose: 3500 });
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
        this.applyRestoredCheckpoint(m.notebook, m.label || 'Checkpoint');
        return;
    }
    if (m.type === 'tool' && m.chat_ro) {
      void this.runReadOnlyChatTool(m);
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
        this.renderLive();
        break;
      case 'break':
        this.closeNote(t);
        break;
      case 'activity':
        t.activity.push({ title: m.title, warn: m.warn });
        if (!m.warn) {
          t.live = m.title;
        }
        this.renderLive();
        break;
      case 'tool':
        this.closeNote(t);
        t.tools = t.tools.then(() => this.runTool(t, m));
        break;
      case 'module_event':
        this.closeNote(t);
        this.recordTurnModuleEvent(t, m);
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
      const expanded = this.expandSlashPrompt(slash.cmd, slash.rest);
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

  private handleImmediateSlash(cmd: string, rest: string): boolean {
    if (cmd === 'chat') {
      this.hooks.openChat?.(rest || undefined);
      return true;
    }
    if (cmd === 'checkpoint') {
      this.saveCheckpoint(rest || undefined);
      return true;
    }
    if (cmd === 'extract') {
      this.openExtractForSelection(rest || undefined);
      return true;
    }
    if (cmd === 'modularize') {
      this.startModularizeDriver(rest || undefined);
      return true;
    }
    if (cmd === 'clean') {
      this.cleanUp(rest || undefined);
      return true;
    }
    if (cmd === 'drawer') {
      this.hooks.toggleDrawer?.();
      return true;
    }
    if (cmd === 'rewind') {
      this.handleRewindSlash(rest);
      return true;
    }
    if (cmd === 'reset') {
      this.resetConversation();
      return true;
    }
    if (cmd === 'fork') {
      this.forkHere(undefined, rest || undefined);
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
    if (!this.conn.connected) {
      Notification.error(
        'Not connected to the notebook server. If it stopped, run `cm` in a terminal again.',
        { autoClose: 8000 }
      );
      return false;
    }
    if (!this.nb.model) {
      return false;
    }
    const c = this.choice(opts.agentOverride);
    const tid = UUID.uuid4().slice(0, 8);
    let target = opts.target ?? null;
    const cleanupSnap = opts.cleanup ? this.undoSnapshot('Before clean up') : null;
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
      t.cellsBefore = this.contentCellCount(prompt?.model.id);
      // snapshot before the request cell was added, so Undo leaves no trace of the clean-up
      t.undoCleanup = cleanupSnap;
    }
    this.turn = t;
    this.closeInline(false);
    this.setTabBadge('working');
    this.timer = window.setInterval(() => this.renderLive(), 1000);
    this.decorateAll();
    this.renderLive();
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
      cleanup: opts.cleanup || undefined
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
      const raw = await this.variables(k);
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
    ctx.attached = attached.map(id => this.cellJSON(id, true)).filter(Boolean);
    ctx.ran = [...this.ranSince]
      .filter(id => !attached.includes(id))
      .map(id => this.cellJSON(id, true))
      .filter(Boolean);
    ctx.cells = this.nb.widgets.map(w => this.cellJSON(w.model.id, false));
    return ctx;
  }

  private variables(k: Kernel.IKernelConnection): Promise<string | null> {
    return new Promise(resolve => {
      let text = '';
      const timer = window.setTimeout(() => resolve(null), 4000);
      try {
        const f = k.requestExecute({ code: VARS_CODE, silent: false, store_history: false, allow_stdin: false });
        f.onIOPub = msg => {
          if (msg.header.msg_type === 'stream') {
            text += (msg.content as any).text;
          }
        };
        void f.done.then(
          () => {
            window.clearTimeout(timer);
            resolve(text);
          },
          () => {
            window.clearTimeout(timer);
            resolve(null);
          }
        );
      } catch {
        window.clearTimeout(timer);
        resolve(null);
      }
    });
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
        mentions: () => this.mentionCandidates()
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

  /** Ctrl/Cmd+Shift+K: the line at the end. */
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
    this.decorateAll();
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
        this.startCellTiming(args.cell.model.id);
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
      void this.finishCellTiming(cell as CodeCell, true);
      this.updateOutputActions(cell as CodeCell);
      this.syncCellImportDeps();
    }
    this.changed.delete(cell.model.id);
    this.slot(cell, 'footer')?.querySelector(':scope > .mate-changed')?.remove();
    this.ranSince.add(cell.model.id);
    this.varsCachedAt = 0;
    this.inspectCache.clear();
    this.scheduleVarsRefresh();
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
    if (this.hasUndoableChanges(m)) {
      this.undo(cell, true);
    }
    if (m.sent !== undefined) {
      // re-asking an edited request: the old answer is gone, so the agent forgets it too
      this.purgeAgentContext();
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
  private ensureRequest(t: Turn): void {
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
    this.decorateAll();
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
      const cell = this.insertForTurn(t, 'markdown', t.noteText.trim(), { note: true });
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
      const next = t.noteText.trim();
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

  // ---- tools -------------------------------------------------------------------

  private async runReadOnlyChatTool(m: Msg): Promise<void> {
    let res: IToolResult;
    try {
      if (m.name === 'read_notebook') {
        res = this.toolRead(m.args?.cell_ids, m.args?.include_outputs !== false);
      } else if (m.name === 'peek') {
        const sc = this.panel.sessionContext;
        await sc.ready;
        const k = sc.session?.kernel;
        if (!k) {
          res = { status: 'failed', note: 'This notebook has no kernel running.' };
        } else {
          const outputs: any[] = [];
          const f = k.requestExecute({
            code: String(m.args?.code || ''),
            silent: false,
            store_history: false,
            allow_stdin: false,
            stop_on_error: false
          });
          f.onIOPub = msg => {
            const ty = msg.header.msg_type;
            const c: any = msg.content;
            if (ty === 'stream') {
              outputs.push({ output_type: 'stream', name: c.name, text: c.text });
            } else if (ty === 'display_data' || ty === 'execute_result') {
              outputs.push({ output_type: ty, data: c.data, metadata: c.metadata });
            } else if (ty === 'error') {
              outputs.push({ output_type: 'error', ename: c.ename, evalue: c.evalue, traceback: c.traceback });
            }
          };
          const reply: any = await f.done;
          const interrupted = outputs.some(o => o.output_type === 'error' && o.ename === 'KeyboardInterrupt');
          res = { status: interrupted ? 'interrupted' : reply?.content?.status === 'ok' ? 'ok' : 'error', outputs };
        }
      } else {
        res = { status: 'failed', note: 'Only read-only tools are available from Research Chat.' };
      }
    } catch (e) {
      res = { status: 'failed', note: `Read-only lookup failed: ${e}` };
    }
    this.conn.send({ type: 'tool_result', nb: this.nbid, call: m.call, ...res });
  }

  private async runTool(t: Turn, m: Msg): Promise<void> {
    let res: IToolResult;
    try {
      if (t.stopping) {
        res = { status: 'failed', note: 'Not run: the researcher stopped this turn.' };
      } else if (m.name === 'run_cell') {
        this.ensureRequest(t);
        res = await this.toolRunCell(t, m.args.code, m.risk || [], !!m.args.helper);
      } else if (m.name === 'approve_module') {
        this.ensureRequest(t);
        res = await this.toolApproveModule(t, m.args);
      } else if (m.name === 'peek') {
        res = await this.toolPeek(t, m.args.code);
      } else if (m.name === 'edit_cell') {
        res = await this.toolEditCell(t, m.args.cell_id, m.args.code, m.args.run !== false, m.risk || []);
      } else if (m.name === 'insert_markdown') {
        this.ensureRequest(t);
        res = this.toolInsertMarkdown(t, m.args.markdown, m.args.after_cell_id);
      } else if (m.name === 'delete_cell') {
        res = await this.toolDeleteCell(t, m.args.cell_id);
      } else if (m.name === 'move_cell') {
        this.ensureRequest(t);
        res = this.toolMoveCell(t, m.args.cell_id, m.args.after_cell_id);
      } else if (m.name === 'ask_researcher') {
        res = await this.toolAskResearcher(t, m.args.question, m.args.options || [], !!m.args.allow_multiple);
      } else if (m.name === 'check_reproducibility') {
        res = await this.toolCheckReproducibility();
      } else if (m.name === 'read_notebook') {
        res = this.toolRead(m.args.cell_ids, m.args.include_outputs !== false);
      } else {
        res = { status: 'failed', note: `unknown tool ${m.name}` };
      }
    } catch (e) {
      console.error('cellmate tool', e);
      res = { status: 'failed', note: `The notebook couldn't do that: ${e}` };
    }
    this.conn.send({ type: 'tool_result', nb: this.nbid, call: m.call, ...res });
    this.renderLive();
  }

  private needsOk(risks: any[]): any[] {
    const ask = this.settings().askBefore || {};
    return risks.filter(r => ask[r.kind] !== false);
  }

  private async toolRunCell(t: Turn, code: string, risks: any[], helperFlag = false): Promise<IToolResult> {
    const sigInfo = extractPythonSignatures(code);
    const isHelper = helperFlag || (sigInfo.isPureDefinitions && sigInfo.lines >= 22);
    const extraMeta: ICCMeta = isHelper ? { helper: true, helper_folded: true } : {};
    const cell = this.insertForTurn(t, 'code', code, extraMeta);
    const cid = cell.model.id;
    this.scrollTo(cell);
    const needs = this.needsOk(risks);
    if (needs.length) {
      const d = await this.approveRun(t, cell, needs);
      if (!d.ok) {
        const i = this.indexOf(cid);
        if (i >= 0) {
          this.nb.model!.sharedModel.deleteCell(i);
        }
        t.created = t.created.filter(id => id !== cid);
        t.cursorId = t.created.length ? t.created[t.created.length - 1] : t.promptId ?? t.target ?? '';
        return { status: 'declined', note: d.reason };
      }
    }
    const now = cell.model.sharedModel.getSource();
    const r = await this.execute(t, cell as CodeCell);
    return { ...r, cell_id: cid, edited: now !== code ? now : undefined };
  }

  private async execute(t: Turn, cell: CodeCell): Promise<IToolResult> {
    const sc = this.panel.sessionContext;
    await sc.ready;
    if (!sc.session?.kernel) {
      return { status: 'failed', note: 'This notebook has no kernel running, so nothing can run. Ask the researcher to start one.' };
    }
    this.startCellTiming(cell.model.id);
    t.executing = true;
    this.renderLive();
    let reply: KernelMessage.IExecuteReplyMsg | void = undefined;
    try {
      reply = await CodeCell.execute(cell, sc);
    } catch (e) {
      return { status: 'failed', note: `The run was cut off: ${e}`, outputs: cell.model.outputs.toJSON() };
    } finally {
      t.executing = false;
      this.varsCachedAt = 0;
      this.inspectCache.clear();
      void this.finishCellTiming(cell, false);
      this.scheduleVarsRefresh();
    }
    const outputs = cell.model.outputs.toJSON() as any[];
    if (cell.model.id) {
      this.executedSource.set(cell.model.id, cell.model.sharedModel.getSource().trim());
      this.cellExecutedAt.set(cell.model.id, Date.now() / 1000);
      this.staleModuleCells.delete(cell.model.id);
    }
    this.staleCells.delete(cell.model.id);
    this.syncCellImportDeps();
    const interrupted = outputs.some(o => o.output_type === 'error' && o.ename === 'KeyboardInterrupt');
    const ok = reply && (reply.content as any).status === 'ok';
    return { status: interrupted ? 'interrupted' : ok ? 'ok' : 'error', outputs };
  }

  private async toolPeek(t: Turn, code: string): Promise<IToolResult> {
    const sc = this.panel.sessionContext;
    await sc.ready;
    const k = sc.session?.kernel;
    if (!k) {
      return { status: 'failed', note: 'This notebook has no kernel running.' };
    }
    const first = code.trim().split('\n')[0];
    const short = first.length > 60 ? first.slice(0, 59) + '…' : first;
    t.live = `Looking at ${short}`;
    this.renderLive();
    const outputs: any[] = [];
    t.executing = true;
    let reply: any;
    try {
      const f = k.requestExecute({ code, silent: false, store_history: false, allow_stdin: false, stop_on_error: false });
      f.onIOPub = msg => {
        const ty = msg.header.msg_type;
        const c: any = msg.content;
        if (ty === 'stream') {
          outputs.push({ output_type: 'stream', name: c.name, text: c.text });
        } else if (ty === 'display_data' || ty === 'execute_result') {
          outputs.push({ output_type: ty, data: c.data, metadata: c.metadata });
        } else if (ty === 'error') {
          outputs.push({ output_type: 'error', ename: c.ename, evalue: c.evalue, traceback: c.traceback });
        }
      };
      reply = await f.done;
    } catch (e) {
      return { status: 'failed', note: `The look was cut off: ${e}`, outputs };
    } finally {
      t.executing = false;
    }
    t.activity.push({ title: `Looked at ${short}`, code, output: outputsText(outputs) });
    const interrupted = outputs.some(o => o.output_type === 'error' && o.ename === 'KeyboardInterrupt');
    return { status: interrupted ? 'interrupted' : reply?.content?.status === 'ok' ? 'ok' : 'error', outputs };
  }

  private async toolEditCell(t: Turn, id: string, code: string, run: boolean, risks: any[]): Promise<IToolResult> {
    const cell = this.cellById(String(id));
    if (!cell) {
      return { status: 'missing' };
    }
    const cid = cell.model.id;
    if (meta(cell).role === 'prompt') {
      return { status: 'failed', note: "That cell is the researcher's request; it can't be edited." };
    }
    if (!t.promptId && cid !== t.target) {
      this.ensureRequest(t);
    }
    if (cid === t.target && t.pending.trim()) {
      t.explanation = (t.explanation + ' ' + t.pending.trim()).trim();
      t.pending = '';
    }
    const before = cell.model.sharedModel.getSource();
    const mine = t.created.includes(cid);
    if (!mine && !t.autoCheckpointed) {
      t.autoCheckpointed = true;
      this.saveCheckpoint(`Before: ${t.text.slice(0, 36)}`, 'auto');
    }
    const needs = this.needsOk(risks);
    const review = (!mine && !t.cleanup && this.settings().askBefore.editMyCells !== false) || needs.length > 0;
    const firstEdit = !mine && !(cid in t.edits);
    if (firstEdit) {
      t.edits[cid] = before;
      if (cell.model.type === 'code') {
        const cm = (cell as CodeCell).model;
        this.beforeEdit.set(`${t.id}:${cid}`, { outputs: cm.outputs.toJSON(), count: cm.executionCount });
      }
    }
    cell.model.sharedModel.setSource(code);
    if (review) {
      // the diff must be visible: open a collapsed turn or folded helper that hides this cell
      this.revealCell(cell);
      if (cell.model.type === 'markdown') {
        (cell as MarkdownCell).rendered = false;
        await new Promise(r => requestAnimationFrame(() => r(undefined)));
      }
      await cell.ready;
      const inEditor = showDiff(cell, before);
      if (!inEditor && cell.model.type === 'markdown') {
        (cell as MarkdownCell).rendered = true;
      }
      const d = await this.approveEdit(t, cell, before, code, needs, inEditor, run);
      hideDiff(cell);
      if (!d.ok) {
        cell.model.sharedModel.setSource(before);
        if (cell.model.type === 'markdown') {
          (cell as MarkdownCell).rendered = true;
        }
        if (firstEdit) {
          delete t.edits[cid];
          this.beforeEdit.delete(`${t.id}:${cid}`);
        }
        return { status: 'declined', note: d.reason || 'they rejected the change' };
      }
    }
    const now = cell.model.sharedModel.getSource();
    if (cid === t.target) {
      t.changedTarget = true;
    }
    if (cell.model.type === 'markdown') {
      (cell as MarkdownCell).rendered = true;
    }
    if (!run || cell.model.type !== 'code') {
      return { status: 'ok', cell_id: cid, not_run: true, edited: now !== code ? now : undefined };
    }
    this.scrollTo(cell);
    const r = await this.execute(t, cell as CodeCell);
    return { ...r, cell_id: cid, edited: now !== code ? now : undefined };
  }

  private toolInsertMarkdown(t: Turn, markdown: string, afterCellId?: string): IToolResult {
    if (afterCellId === undefined) {
      const cell = this.insertForTurn(t, 'markdown', markdown);
      this.scrollTo(cell);
      return { status: 'ok', cell_id: cell.model.id };
    }
    let idx = this.nb.widgets.length;
    if (afterCellId === '') {
      idx = 0;
    } else {
      const target = this.cellById(String(afterCellId));
      if (!target) {
        return { status: 'missing' };
      }
      idx = this.indexOf(target.model.id) + 1;
    }
    const cell = this.insertCell(idx, 'markdown', markdown, { role: 'agent', agent: t.agent, turn: t.id });
    t.created.push(cell.model.id);
    t.cursorId = cell.model.id;
    this.scheduleDecorate();
    this.scrollTo(cell);
    return { status: 'ok', cell_id: cell.model.id };
  }

  private async toolDeleteCell(t: Turn, id: string): Promise<IToolResult> {
    const cell = this.cellById(String(id));
    if (!cell) {
      return { status: 'missing' };
    }
    const cid = cell.model.id;
    if (meta(cell).role === 'prompt') {
      return { status: 'failed', note: "That cell is the researcher's request; it can't be deleted." };
    }
    const mine = t.created.includes(cid);
    if (!mine) {
      if (!t.autoCheckpointed) {
        t.autoCheckpointed = true;
        this.saveCheckpoint(`Before: ${t.text.slice(0, 36)}`, 'auto');
      }
      this.ensureRequest(t);
      if (!t.cleanup && this.settings().askBefore.editMyCells !== false) {
        const who = agentLabel(this.conn.agents, t.agent);
        const bar = el('div', 'mate-bar mate-bar-review');
        bar.append(el('span', 'mate-bar-text', `${who} wants to delete this cell.`));
        const d = await this.decide(t, cell, 'header', bar, 'Delete cell', 'Keep', 'Waiting for your OK to delete a cell');
        if (!d.ok) {
          return { status: 'declined', note: d.reason || 'they kept the cell' };
        }
      }
      const idx = this.indexOf(cid);
      const snap: IDeletedCell = {
        id: cid,
        index: idx,
        type: cell.model.type === 'markdown' ? 'markdown' : 'code',
        source: cell.model.sharedModel.getSource()
      };
      if (cell.model.type === 'code') {
        const cm = (cell as CodeCell).model;
        snap.outputs = cm.outputs.toJSON();
        snap.count = cm.executionCount;
      }
      t.deleted.push(snap);
    }
    const idx = this.indexOf(cid);
    if (idx >= 0) {
      this.nb.model!.sharedModel.deleteCell(idx);
    }
    t.created = t.created.filter(x => x !== cid);
    if (t.cursorId === cid) {
      t.cursorId = t.created.length ? t.created[t.created.length - 1] : t.promptId ?? t.target ?? '';
    }
    this.scheduleDecorate();
    return { status: 'ok', cell_id: cid };
  }

  private toolMoveCell(t: Turn, id: string, afterCellId: string): IToolResult {
    const cell = this.cellById(String(id));
    if (!cell) {
      return { status: 'missing' };
    }
    const cid = cell.model.id;
    const fromIndex = this.indexOf(cid);
    let afterIdx = -1;
    if (afterCellId !== '') {
      const after = this.cellById(String(afterCellId));
      if (!after) {
        return { status: 'failed', note: `No cell with id ${afterCellId}; call read_notebook for ids.` };
      }
      afterIdx = this.indexOf(after.model.id);
    }
    if (fromIndex === afterIdx || (fromIndex === afterIdx + 1)) {
      return { status: 'ok', cell_id: cid };
    }
    if (!t.created.includes(cid) && !t.moved.some(m => m.id === cid)) {
      if (!t.autoCheckpointed) {
        t.autoCheckpointed = true;
        this.saveCheckpoint(`Before: ${t.text.slice(0, 36)}`, 'auto');
      }
      t.moved.push({ id: cid, fromIndex });
    }
    const toIndex = afterIdx < 0 ? 0 : fromIndex > afterIdx ? afterIdx + 1 : afterIdx;
    this.nb.model!.sharedModel.moveCell(fromIndex, toIndex);
    this.scheduleDecorate();
    return { status: 'ok', cell_id: cid };
  }

  private async toolAskResearcher(
    t: Turn,
    question: string,
    options: string[],
    allowMultiple: boolean
  ): Promise<IToolResult> {
    if (!t.promptId && !t.target) {
      this.ensureRequest(t);
    }
    const hostCell = (t.promptId && this.cellById(t.promptId)) || (t.target && this.cellById(t.target)) || null;
    if (!hostCell) {
      return { status: 'failed', note: 'No cell available to display the question.' };
    }
    await hostCell.ready;
    return new Promise(resolve => {
      const who = agentLabel(this.conn.agents, t.agent);
      const bar = el('div', 'mate-bar mate-bar-question');
      bar.setAttribute('data-lm-suppress-shortcuts', '');
      for (const ev of ['keydown', 'focusin', 'mousedown']) {
        bar.addEventListener(ev, e => e.stopPropagation());
      }
      bar.append(el('div', 'mate-question-title', `${who} asks: ${question}`));

      const chips = el('div', 'mate-chips');
      const selected = new Set<string>();
      const chipBtns: HTMLButtonElement[] = [];
      const done = (res: IToolResult) => {
        if (this.activeQuestion?.owner === bar) {
          this.activeQuestion = null;
        }
        bar.remove();
        hostCell.removeClass('mate-waiting');
        t.approvals.delete(cancel);
        t.waiting = t.approvals.size > 0;
        this.setTabBadge(this.turn ? (t.waiting ? 'waiting' : 'working') : null);
        this.renderLive();
        resolve(res);
      };
      const cancel = () => done({ status: 'failed', note: 'Not answered: the researcher stopped the turn.' });
      t.approvals.set(cancel, { what: 'Waiting for your answer', cellId: hostCell.model.id, bar });
      t.waiting = true;
      hostCell.addClass('mate-waiting');
      this.setTabBadge('waiting');

      options.slice(0, 6).forEach((rawOpt, idx) => {
        const label = String(rawOpt);
        const chip = el('button', 'mate-choice-chip');
        chip.type = 'button';
        chip.title = `Press ${idx + 1} to pick`;
        chip.append(el('span', 'mate-chip-key', String(idx + 1)), el('span', '', label));
        chip.addEventListener('click', () => {
          if (!allowMultiple) {
            done({ status: 'ok', answer: label });
            return;
          }
          if (selected.has(label)) {
            selected.delete(label);
            chip.classList.remove('mate-selected');
          } else {
            selected.add(label);
            chip.classList.add('mate-selected');
          }
        });
        chipBtns.push(chip);
        chips.append(chip);
      });
      this.activeQuestion = {
        owner: bar,
        pick: idx => {
          const btn = chipBtns[idx];
          if (!btn) {
            return false;
          }
          btn.click();
          return true;
        }
      };
      bar.append(chips);

      const customRow = el('div', 'mate-bar-actions');
      const custom = el('input', 'mate-reason mate-question-input');
      custom.placeholder = allowMultiple ? 'Optional extra instructions…' : 'Or type a custom answer and press Enter…';
      customRow.append(custom);
      if (allowMultiple) {
        const sendBtn = el('button', 'mate-btn mate-btn-primary', 'Answer');
        sendBtn.type = 'button';
        sendBtn.addEventListener('click', () => {
          const parts = [...selected];
          if (custom.value.trim()) {
            parts.push(custom.value.trim());
          }
          if (parts.length) {
            done({ status: 'ok', answer: parts.join('; ') });
          }
        });
        customRow.append(sendBtn);
      } else {
        const sendCustom = el('button', 'mate-btn', 'Send');
        sendCustom.type = 'button';
        sendCustom.addEventListener('click', () => {
          if (custom.value.trim()) {
            done({ status: 'ok', answer: custom.value.trim() });
          }
        });
        customRow.append(sendCustom);
      }
      custom.addEventListener('keydown', e => {
        if (e.key === 'Enter') {
          e.preventDefault();
          const parts = [...selected];
          if (custom.value.trim()) {
            parts.push(custom.value.trim());
          }
          if (parts.length) {
            done({ status: 'ok', answer: parts.join('; ') });
          }
        }
      });
      bar.append(customRow);

      const where = t.promptId ? 'footer' : 'header';
      const host = this.slot(hostCell, where) ?? hostCell.node;
      if (where === 'header') {
        host.prepend(bar);
      } else {
        host.append(bar);
      }
      this.renderLive();
      this.revealWait(hostCell, bar);
    });
  }

  private toolRead(ids: string[] | undefined, outputs: boolean): IToolResult {
    let widgets = this.nb.widgets;
    if (Array.isArray(ids) && ids.length) {
      widgets = widgets.filter(w => ids.some(id => w.model.id.startsWith(String(id))));
    }
    const cells = widgets.map(w => {
      const j = this.cellJSON(w.model.id, true);
      if (!outputs) {
        j.outputs = [];
      }
      return j;
    });
    return { status: 'ok', cells };
  }

  private async collectAuditPayload(): Promise<{ cells: any[]; kernel_vars: string[]; stale_ids: string[] }> {
    const sc = this.panel.sessionContext;
    const k = sc.session?.kernel ?? null;
    if (k && k.status === 'idle' && Date.now() - this.varsCachedAt > 3000) {
      const raw = await this.variables(k);
      if (raw !== null) {
        this.cachedVars = parseVarsOutput(raw).vars;
        this.varsCachedAt = Date.now();
      }
    }
    const cells = this.nb.widgets.map(w => this.cellJSON(w.model.id, true)).filter(Boolean);
    return {
      cells,
      kernel_vars: this.cachedVars.map(v => v.name),
      stale_ids: [...this.staleCells]
    };
  }

  private async toolCheckReproducibility(): Promise<IToolResult> {
    const payload = await this.collectAuditPayload();
    return { status: 'ok', ...payload };
  }

  // ---- asking the researcher (approvals) ---------------------------------------

  private async decide(
    t: Turn,
    cell: Cell,
    where: 'header' | 'footer',
    bar: HTMLElement,
    yes: string,
    no: string,
    what: string
  ): Promise<IDecision> {
    await cell.ready;
    return new Promise(resolve => {
      const row = el('div', 'mate-bar-actions');
      const ok = el('button', 'mate-btn mate-btn-primary');
      ok.type = 'button';
      ok.title = 'Shortcut: Alt+Enter (or Ctrl/Cmd+Enter inside this cell)';
      ok.append(el('span', '', yes), el('span', 'mate-btn-kbd', 'Alt+↵'));
      const skip = el('button', 'mate-btn');
      skip.type = 'button';
      skip.title = 'Shortcut: Alt+Backspace';
      skip.append(el('span', '', no), el('span', 'mate-btn-kbd', 'Alt+⌫'));
      const reason = el('input', 'mate-reason');
      reason.placeholder = 'Why not? (optional, goes to the agent)';
      row.append(ok, skip, reason);
      bar.append(row);
      bar.setAttribute('data-lm-suppress-shortcuts', '');
      for (const ev of ['keydown', 'focusin', 'mousedown']) {
        bar.addEventListener(ev, e => e.stopPropagation());
      }
      const done = (d: IDecision) => {
        if (this.activeApproval?.owner === bar) {
          this.activeApproval = null;
        }
        bar.remove();
        cell.removeClass('mate-waiting');
        t.approvals.delete(cancel);
        t.waiting = t.approvals.size > 0;
        this.setTabBadge(this.turn ? (t.waiting ? 'waiting' : 'working') : null);
        this.renderLive();
        resolve(d);
      };
      const cancel = () => done({ ok: false, reason: 'the researcher stopped the turn' });
      t.approvals.set(cancel, { what, cellId: cell.model.id, bar });
      t.waiting = true;
      cell.addClass('mate-waiting');
      this.setTabBadge('waiting');
      const acceptFn = () => done({ ok: true, reason: '' });
      const rejectFn = () => done({ ok: false, reason: reason.value.trim() });
      this.activeApproval = { owner: bar, cellId: cell.model.id, accept: acceptFn, reject: rejectFn };
      ok.addEventListener('click', acceptFn);
      skip.addEventListener('click', rejectFn);
      reason.addEventListener('keydown', e => {
        if (e.key === 'Enter' && !e.altKey) {
          e.preventDefault();
          rejectFn();
        }
      });
      const host = this.slot(cell, where) ?? cell.node;
      if (where === 'header') {
        host.prepend(bar);
      } else {
        host.append(bar);
      }
      this.renderLive();
      this.revealWait(cell, bar);
    });
  }

  private approveRun(t: Turn, cell: Cell, risks: any[]): Promise<IDecision> {
    const bar = el('div', 'mate-bar mate-bar-wait');
    const why = risks.map(r => `${RISK[r.kind] || r.kind} (${r.detail})`).join('; ');
    bar.append(el('span', 'mate-bar-text', `Runs only with your OK: it ${why}. You can edit the code first.`));
    return this.decide(t, cell, 'footer', bar, 'Run', 'Skip', 'Waiting for your OK to run a cell');
  }

  private approveEdit(
    t: Turn,
    cell: Cell,
    before: string,
    after: string,
    risks: any[],
    inEditor: boolean,
    run: boolean
  ): Promise<IDecision> {
    const who = agentLabel(this.conn.agents, t.agent);
    const bar = el('div', 'mate-bar mate-bar-review');
    let text = t.explanation ? `${who}: ${t.explanation}` : `${who} suggests this change.`;
    if (risks.length) {
      text += ` It ${risks.map(r => `${RISK[r.kind] || r.kind} (${r.detail})`).join('; ')}.`;
    }
    if (inEditor) {
      text += ' You can edit the code first.';
    }
    bar.append(el('span', 'mate-bar-text', text));
    if (!inEditor) {
      const pre = el('pre', 'mate-diff');
      for (const line of lineDiff(before, after)) {
        pre.append(el('span', line.op === '+' ? 'mate-add' : line.op === '-' ? 'mate-del' : '', `${line.op} ${line.text}\n`));
      }
      bar.append(pre);
    }
    t.explanation = '';
    const runs = run && cell.model.type === 'code';
    return this.decide(
      t,
      cell,
      'header',
      bar,
      runs ? 'Accept and run' : 'Accept',
      'Reject',
      risks.length ? 'Waiting for your OK on a change' : 'Waiting for you to review a change'
    );
  }

  // ---- stop, finish, undo, verify ----------------------------------------------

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
    this.renderLive();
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
        this.showChanged(t, tc);
      }
    }
    const backgrounded = document.visibilityState !== 'visible' || !document.hasFocus();
    if (backgrounded) {
      this.setTabBadge(m.status === 'error' ? 'error' : 'done');
      this.maybeDesktopNotify(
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
      this.finishCleanup(t, m);
    } else if (m.status === 'error') {
      Notification.error(`${who} stopped: ${m.error}`, { autoClose: 12000 });
    } else if (m.note) {
      Notification.warning(`${who}: ${m.note}`, { autoClose: 8000 });
    } else if (m.status === 'ok' && !prompt && !t.changedTarget) {
      Notification.info(`${who} finished without changing anything.`, { autoClose: 4000 });
    }
    this.decorateAll();
    this.onChanged();
    if (prompt && m.status === 'ok' && !t.cleanup) {
      this.offerRename(meta(prompt).sent || '');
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

  private hasUndoableChanges(m: ICCMeta): boolean {
    return (
      (m.cells || []).length > 0 ||
      Object.keys(m.edits || {}).length > 0 ||
      (m.deleted || []).length > 0 ||
      (m.moved || []).length > 0 ||
      (m.modules || []).length > 0
    );
  }

  /** After an accepted change to the cell the researcher asked about. */
  private showChanged(t: Turn, cell: Cell): void {
    const id = cell.model.id;
    const before = t.edits[id];
    if (before === undefined) {
      return;
    }
    this.changed.set(id, { before, snap: this.beforeEdit.get(`${t.id}:${id}`) });
    this.beforeEdit.delete(`${t.id}:${id}`);
    const host = this.slot(cell, 'footer');
    if (!host) {
      return;
    }
    host.querySelector(':scope > .mate-changed')?.remove();
    const line = el('div', 'mate-changed');
    const who = agentLabel(this.conn.agents, t.agent);
    line.append(el('span', 'mate-changed-text', t.explanation ? `${who}: ${t.explanation}` : `${who} changed this cell.`));
    const undo = el('button', 'mate-link', 'Undo the change');
    undo.addEventListener('click', () => this.undoChange(cell));
    const close = el('button', 'mate-link mate-dismiss', 'Dismiss');
    close.addEventListener('click', () => {
      this.changed.delete(id);
      line.remove();
    });
    line.append(undo, close);
    host.append(line);
  }

  private undoChange(cell: Cell): void {
    const c = this.changed.get(cell.model.id);
    if (!c) {
      return;
    }
    this.changed.delete(cell.model.id);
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
    this.slot(cell, 'footer')?.querySelector(':scope > .mate-changed')?.remove();
  }

  undo(prompt: Cell, quiet = false): void {
    if (this.turn && this.turn.promptId === prompt.model.id) {
      return;
    }
    const m = meta(prompt);
    const sm = this.nb.model!.sharedModel;
    this.suppressTurnCascade = true;
    try {
      const childIds = new Set<string>(m.cells || []);
      if (m.turn) {
        for (const w of this.nb.widgets) {
          if (w.model.id !== prompt.model.id && meta(w).role === 'agent' && meta(w).turn === m.turn) {
            childIds.add(w.model.id);
          }
        }
      }
      const indicesToDelete = [...childIds]
        .map(id => this.indexOf(id))
        .filter(i => i >= 0)
        .sort((a, b) => b - a);
      if (indicesToDelete.length) {
        sm.transact(() => {
          for (const i of indicesToDelete) {
            sm.deleteCell(i);
          }
        });
      }
      for (const del of [...(m.deleted || [])].sort((a, b) => a.index - b.index)) {
        const idx = Math.min(Math.max(0, del.index), this.nb.widgets.length);
        const restored = this.insertCell(idx, del.type, del.source, {});
        if (del.type === 'code' && del.outputs) {
          const cm = (restored as CodeCell).model;
          cm.outputs.fromJSON(del.outputs);
          cm.executionCount = del.count ?? null;
        }
      }
      for (const mv of [...(m.moved || [])].reverse()) {
        const curIdx = this.indexOf(mv.id);
        if (curIdx >= 0 && curIdx !== mv.fromIndex) {
          const to = Math.min(Math.max(0, mv.fromIndex), this.nb.widgets.length - 1);
          sm.moveCell(curIdx, to);
        }
      }
      for (const [id, before] of Object.entries(m.edits || {})) {
        const c = this.cellById(id);
        if (!c) {
          continue;
        }
        c.model.sharedModel.setSource(before);
        if (c.model.type === 'code') {
          const cm = (c as CodeCell).model;
          const snap = this.beforeEdit.get(`${m.turn}:${id}`);
          cm.outputs.clear();
          cm.executionCount = null;
          if (snap) {
            cm.outputs.fromJSON(snap.outputs);
            cm.executionCount = snap.count;
            this.beforeEdit.delete(`${m.turn}:${id}`);
          }
        }
      }
      if (m.modules && m.modules.length) {
        this.conn.send({ type: 'module_revert', nb: this.nbid, edits: m.modules });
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
      this.suppressTurnCascade = false;
    }
    if (!quiet) {
      // Purge the undone turn from the persistent LLM session so dead-end attempts
      // never pollute subsequent responses; surviving notebook cells re-ground the next turn.
      this.purgeAgentContext();
    }
    this.decorateAll();
    this.onChanged();
  }

  private purgeAgentContext(why: 'rewound' | 'cleaned' = 'rewound'): void {
    this.conn.send({ type: 'reset', nb: this.nbid });
    this.setNbMeta({ sessions: undefined });
    this.rewound = why;
  }

  /**
   * Save a drawer checkpoint before a destructive edit and return an Undo action that
   * puts back exactly this snapshot (held here, so it doesn't race the server's reply).
   */
  private undoSnapshot(label: string): () => void {
    const snap = (this.nb.model as any)?.toJSON?.();
    this.saveCheckpoint(label, 'auto');
    return () => {
      if (this.turn) {
        Notification.info('Stop the running agent turn first.', { autoClose: 3500 });
        return;
      }
      // an old toast's Undo would drop everything done since: keep that too
      this.saveCheckpoint('Before undo', 'auto');
      this.applyRestoredCheckpoint(snap, label);
    };
  }

  private endIndexOfTurn(promptCell: Cell): number {
    const pIdx = this.indexOf(promptCell.model.id);
    if (pIdx < 0) {
      return -1;
    }
    const m = meta(promptCell);
    let end = pIdx;
    for (const cid of m.cells || []) {
      const idx = this.indexOf(cid);
      if (idx > end) {
        end = idx;
      }
    }
    if (m.turn) {
      for (let k = pIdx + 1; k < this.nb.widgets.length; k++) {
        const km = meta(this.nb.widgets[k]);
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
      await this.panel.sessionContext.restartKernel();
      await this.panel.sessionContext.ready;
      this.restarted = false;
      void NotebookActions.runAll(this.nb, this.panel.sessionContext);
    } catch (e) {
      Notification.warning(`Kernel restart failed: ${e}`, { autoClose: 6000 });
    }
  }

  /**
   * Delete an entire turn (request cell + all LLM code/note cells + revert any cell/.py edits)
   * and purge it from the agent's conversation context.
   */
  deleteTurn(promptCellId: string, opts: { skipCheckpoint?: boolean; prefillAsk?: boolean; quietToast?: boolean } = {}): void {
    if (this.turn) {
      Notification.info('Stop the running agent turn first.', { autoClose: 3500 });
      return;
    }
    const prompt = this.cellById(promptCellId);
    if (!prompt || !this.nb.model) {
      return;
    }
    const m = meta(prompt);
    const savedText = m.sent || prompt.model.sharedModel.getSource().trim();
    const savedImages = this.extractCellAttachments(prompt);
    const undoDelete = opts.skipCheckpoint ? null : this.undoSnapshot('Before deleting turn');
    this.undo(prompt, true);
    const sm = this.nb.model.sharedModel;
    this.suppressTurnCascade = true;
    try {
      const idx = this.indexOf(prompt.model.id);
      if (idx >= 0) {
        if (sm.cells.length <= 1) {
          sm.insertCell(0, { cell_type: 'code', source: '' });
          sm.deleteCell(idx + 1);
        } else {
          sm.deleteCell(idx);
        }
      }
      this.knownPromptTurns.delete(promptCellId);
      if (this.nb.activeCellIndex >= this.nb.widgets.length) {
        this.nb.activeCellIndex = Math.max(0, this.nb.widgets.length - 1);
      }
    } finally {
      this.suppressTurnCascade = false;
    }
    this.purgeAgentContext();
    this.decorateAll();
    this.onChanged();

    if (opts.prefillAsk) {
      if (savedImages.length) {
        this.askLine.setImages(savedImages);
      }
      this.askLine.setText(savedText);
      this.focusEnd();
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
    if (this.turn) {
      Notification.info('Stop the running agent turn before rewinding.', { autoClose: 3500 });
      return;
    }
    const anchor = this.cellById(cellId);
    if (!anchor || !this.nb.model) {
      return;
    }
    const am = meta(anchor);
    let keepEndIdx = am.role === 'prompt' ? this.endIndexOfTurn(anchor) : this.indexOf(anchor.model.id);
    if (am.role === 'agent' && am.turn) {
      const parentPrompt = this.nb.widgets.find(w => meta(w).role === 'prompt' && meta(w).turn === am.turn);
      if (parentPrompt) {
        keepEndIdx = Math.max(keepEndIdx, this.endIndexOfTurn(parentPrompt));
      }
    }
    if (keepEndIdx < 0 || keepEndIdx >= this.nb.widgets.length - 1) {
      Notification.info('Already at the latest cell — click Delete on this turn to remove it too.', {
        autoClose: 4000
      });
      return;
    }

    const keepEndCellId = this.nb.widgets[keepEndIdx].model.id;
    const undoRewind = this.undoSnapshot('Before rewind');

    let removedTurns = 0;
    const beforeCount = this.nb.widgets.length;
    const sm = this.nb.model.sharedModel;
    this.suppressTurnCascade = true;
    try {
      // Undo any turns strictly below the anchor in reverse chronological order
      // so edits to earlier cells and .py modules revert cleanly in LIFO order.
      const laterPrompts = this.nb.widgets
        .slice(keepEndIdx + 1)
        .filter(w => meta(w).role === 'prompt')
        .reverse();
      removedTurns = laterPrompts.length;
      for (const p of laterPrompts) {
        this.undo(p, true);
      }
      const updatedKeepIdx = this.indexOf(keepEndCellId);
      const cutFrom = (updatedKeepIdx >= 0 ? updatedKeepIdx : keepEndIdx) + 1;
      sm.transact(() => {
        for (let i = sm.cells.length - 1; i >= cutFrom; i--) {
          sm.deleteCell(i);
        }
      });
      this.nb.activeCellIndex = Math.min(this.nb.activeCellIndex, Math.max(0, this.nb.widgets.length - 1));
    } finally {
      this.suppressTurnCascade = false;
    }

    const removedCells = Math.max(0, beforeCount - this.nb.widgets.length);
    this.purgeAgentContext();
    this.decorateAll();
    this.onChanged();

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
    const active = this.nb.activeCell;
    if (!active) {
      return;
    }
    this.rewindAfter(active.model.id);
  }

  private handleRewindSlash(rest: string): void {
    if (this.turn) {
      Notification.info('Stop the running agent turn before rewinding.', { autoClose: 3500 });
      return;
    }
    const arg = rest.trim().toLowerCase();
    if (arg === 'here') {
      this.rewindToActive();
      return;
    }
    const prompts = this.nb.widgets.filter(w => meta(w).role === 'prompt');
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
  private onCellsModelChanged(): void {
    if (!this.suppressTurnCascade && !this.turn && this.nb.model && this.knownPromptTurns.size) {
      const presentIds = new Set(this.nb.widgets.map(w => w.model.id));
      const gone: { id: string; turn: string; modules?: IModuleEditRecord[] }[] = [];
      for (const [pid, info] of this.knownPromptTurns.entries()) {
        if (!presentIds.has(pid)) {
          gone.push({ id: pid, ...info });
        }
      }
      if (gone.length) {
        for (const g of gone) {
          this.knownPromptTurns.delete(g.id);
        }
        this.purgeAgentContext();
        this.offerOrphanCleanup(gone);
      }
    }
    this.scheduleDecorate();
  }

  private orphanCellIds(turns: Set<string>): string[] {
    return this.nb.widgets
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
    if (this.turn || !this.nb.model) {
      return;
    }
    const ids = this.orphanCellIds(turns);
    const undoDelete = this.undoSnapshot('Before deleting answer cells');
    const sm = this.nb.model.sharedModel;
    this.suppressTurnCascade = true;
    try {
      const indices = ids.map(id => this.indexOf(id)).filter(i => i >= 0).sort((a, b) => b - a);
      if (indices.length >= sm.cells.length) {
        // never let the notebook reach 0 cells (Yjs `Length exceeded!` in activeCell observers)
        sm.insertCell(0, { cell_type: 'code', source: '' });
        indices.forEach(i => sm.deleteCell(i + 1));
      } else {
        sm.transact(() => indices.forEach(i => sm.deleteCell(i)));
      }
      this.nb.activeCellIndex = Math.min(this.nb.activeCellIndex, Math.max(0, this.nb.widgets.length - 1));
    } finally {
      this.suppressTurnCascade = false;
    }
    if (modules.length) {
      this.conn.send({ type: 'module_revert', nb: this.nbid, edits: modules });
    }
    this.decorateAll();
    this.onChanged();
    Notification.info(`Deleted ${ids.length} answer cell${ids.length !== 1 ? 's' : ''}.`, {
      autoClose: 6000,
      actions: [{ label: 'Undo', callback: undoDelete }]
    });
  }

  retry(prompt: Cell): void {
    if (this.turn) {
      return;
    }
    const m = meta(prompt);
    const text = m.sent || prompt.model.sharedModel.getSource().trim();
    this.undo(prompt, true);
    // like Undo: the first attempt leaves the conversation, so it can't steer the retry
    this.purgeAgentContext();
    void this.ask(text, {
      fromCell: prompt,
      target: m.target,
      verify: m.kind === 'verify',
      agentOverride: m.agent
    });
  }

  private reviewerFor(turnAgent: string): { id: string; label: string; cross: boolean } {
    const other = turnAgent === 'claude' ? 'agy' : 'claude';
    const otherInfo = agentOf(this.conn.agents, other);
    if (otherInfo?.available) {
      return { id: other, label: agentLabel(this.conn.agents, other), cross: true };
    }
    return { id: turnAgent, label: agentLabel(this.conn.agents, turnAgent), cross: false };
  }

  private verifyTurn(promptCell: Cell): void {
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
    void this.collectAuditPayload().then(payload => {
      this.conn.send({ type: 'audit', nb: this.nbid, ...payload });
    });
  }

  /**
   * /clean: the agent tidies the notebook in place (dead ends, scratch, setup cell, headings,
   * top-to-bottom order) without confirming each cell. When it finishes, the request cells are
   * removed so the notebook reads as a document, and the agent starts a fresh context. One Undo
   * puts back the notebook exactly as it was.
   */
  cleanUp(extra?: string): void {
    const hasCode = this.nb.widgets.some(
      w => w.model.type === 'code' && w.model.sharedModel.getSource().trim()
    );
    if (!hasCode) {
      Notification.info('Nothing to clean up yet: this notebook has no code.', { autoClose: 3500 });
      return;
    }
    void this.ask(extra ? `Clean up this notebook. ${extra}` : 'Clean up this notebook.', { cleanup: true });
  }

  /** Code and markdown cells that aren't requests or blank (optionally ignoring one cell). */
  private contentCellCount(except?: string): number {
    return this.nb.widgets.filter(
      w => w.model.id !== except && meta(w).role !== 'prompt' && !this.isBlank(w)
    ).length;
  }

  private finishCleanup(t: Turn, m: Msg): void {
    const undo = t.undoCleanup;
    if (m.status !== 'ok') {
      const who = agentLabel(this.conn.agents, t.agent);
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
    const sm = this.nb.model!.sharedModel;
    this.suppressTurnCascade = true;
    try {
      const drop: number[] = [];
      this.nb.widgets.forEach((w, i) => {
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
      this.nb.activeCellIndex = Math.min(this.nb.activeCellIndex, Math.max(0, this.nb.widgets.length - 1));
    } finally {
      this.suppressTurnCascade = false;
    }
    this.changed.clear();
    this.lastActivity.clear();
    this.knownPromptTurns.clear();
  }

  fixReproducibility(): void {
    this.saveCheckpoint('Before reproducibility fix', 'auto');
    void this.ask(
      'Call check_reproducibility() and fix the reported reproducibility and hidden-state issues so this notebook runs cleanly top to bottom.'
    );
  }

  // ---- checkpoints, live variable inspector & A/B pin comparison --------------

  checkpoints(): ICheckpointSummary[] {
    return this.checkpointList;
  }

  saveCheckpoint(label?: string, kind: 'manual' | 'auto' = 'manual'): void {
    const nbJson = (this.nb.model as any)?.toJSON?.();
    if (!nbJson || !this.path) {
      return;
    }
    if (kind === 'manual' && !label) {
      const defaultName = `Snapshot (${this.nb.widgets.length} cells)`;
      void InputDialog.getText({
        title: 'Save notebook checkpoint',
        label: 'Checkpoint label:',
        text: defaultName
      }).then(r => {
        if (r.button.accept && r.value?.trim()) {
          this.conn.send({
            type: 'checkpoint_save',
            nb: this.nbid,
            label: r.value.trim(),
            kind: 'manual',
            notebook: (this.nb.model as any)?.toJSON?.()
          });
        }
      });
      return;
    }
    this.conn.send({
      type: 'checkpoint_save',
      nb: this.nbid,
      label: label || 'Checkpoint',
      kind,
      notebook: nbJson
    });
  }

  restoreCheckpoint(id: string): void {
    if (this.turn) {
      Notification.info('Stop the running agent turn before restoring a checkpoint.', { autoClose: 4000 });
      return;
    }
    const curNb = (this.nb.model as any)?.toJSON?.();
    this.conn.send({
      type: 'checkpoint_restore',
      nb: this.nbid,
      id,
      current_notebook: curNb
    });
  }

  forkCheckpoint(id: string): void {
    this.conn.send({ type: 'checkpoint_fork', nb: this.nbid, id });
  }

  deleteCheckpoint(id: string): void {
    this.conn.send({ type: 'checkpoint_delete', nb: this.nbid, id });
  }

  private applyRestoredCheckpoint(nbData: any, label: string): void {
    if (!nbData || !Array.isArray(nbData.cells) || !this.nb.model) {
      return;
    }
    const savedCells = nbData.cells.length
      ? nbData.cells
      : [{ cell_type: 'code', source: '', metadata: {}, outputs: [], execution_count: null }];
    const sm = this.nb.model.sharedModel;

    this.nb.deselectAll();
    this.nb.activeCellIndex = 0;

    this.suppressTurnCascade = true;
    try {
      // Insert a temporary guard cell at index 0 so `sm.cells` never empties to 0
      // (avoiding Yjs `Length exceeded!` in JupyterLab's activeCell observers)
      // while clearing all old cell IDs before re-inserting restored cells.
      sm.insertCell(0, { cell_type: 'code', source: '' });
      while (sm.cells.length > 1) {
        sm.deleteCell(sm.cells.length - 1);
      }
      savedCells.forEach((c: any, idx: number) => {
        const src = Array.isArray(c.source) ? c.source.join('') : String(c.source || '');
        const spec: any = {
          cell_type: c.cell_type || 'code',
          source: src,
          metadata: c.metadata || {}
        };
        if (c.id) {
          spec.id = c.id;
        }
        if (c.attachments) {
          spec.attachments = c.attachments;
        }
        if (spec.cell_type === 'code') {
          spec.execution_count = c.execution_count ?? null;
          spec.outputs = Array.isArray(c.outputs) ? c.outputs : [];
        }
        sm.insertCell(idx + 1, spec);
      });
      sm.deleteCell(0);
      this.nb.activeCellIndex = 0;
    } finally {
      this.suppressTurnCascade = false;
    }
    this.purgeAgentContext();

    this.staleCells.clear();
    this.executedSource.clear();
    this.nb.widgets.forEach((w, idx) => {
      const orig = savedCells[idx];
      if (w.model.type === 'markdown') {
        (w as MarkdownCell).rendered = true;
      } else if (w.model.type === 'code') {
        const cm = (w as CodeCell).model;
        if (orig && Array.isArray(orig.outputs) && cm.outputs.length === 0 && orig.outputs.length > 0) {
          cm.outputs.fromJSON(orig.outputs);
        }
        if (orig && orig.execution_count !== undefined && cm.executionCount === null) {
          cm.executionCount = orig.execution_count;
        }
        if (cm.executionCount !== null) {
          this.executedSource.set(w.model.id, w.model.sharedModel.getSource().trim());
        }
      }
    });
    this.decorateAll();
    this.onChanged();
    Notification.success(`Restored “${label}” (previous state saved in Checkpoints).`, { autoClose: 4500 });
  }

  liveVars(): IVarEntry[] {
    return this.cachedVars;
  }

  refreshVars(): void {
    void this.refreshVarsAsync(true);
  }

  private scheduleVarsRefresh(): void {
    if (this.varsRefreshTimer !== null) {
      window.clearTimeout(this.varsRefreshTimer);
    }
    this.varsRefreshTimer = window.setTimeout(() => {
      this.varsRefreshTimer = null;
      void this.refreshVarsAsync(true);
    }, 350);
  }

  private async refreshVarsAsync(force = false): Promise<void> {
    const k = this.panel.sessionContext.session?.kernel ?? null;
    if (!k || k.status !== 'idle') {
      return;
    }
    if (!force && Date.now() - this.varsCachedAt < 2500) {
      return;
    }
    const raw = await this.variables(k);
    if (raw !== null) {
      this.cachedVars = parseVarsOutput(raw).vars;
      this.varsCachedAt = Date.now();
      this.onChanged();
    }
  }

  async inspectVar(name: string): Promise<IVarInspection | null> {
    const cached = this.inspectCache.get(name);
    if (cached) {
      return cached;
    }
    const k = this.panel.sessionContext.session?.kernel ?? null;
    if (!k || this.turn?.executing) {
      return null;
    }
    const code = buildInspectVarCode(name);
    const out = await this.silentExecText(k, code, 3500);
    if (!out) {
      return null;
    }
    const parsed = parseInspectOutput(out);
    if (parsed) {
      this.inspectCache.set(name, parsed);
    }
    return parsed;
  }

  mentionVar(name: string, where: 'notebook' | 'chat'): void {
    if (where === 'chat') {
      this.hooks.prefillChat?.(`@${name} `);
      return;
    }
    const cur = this.askLine.text;
    const token = `@${name} `;
    if (!cur.includes(`@${name}`)) {
      this.askLine.setText((cur ? `${cur} ` : '') + token);
    }
    this.focusEnd();
  }

  mentionSymbol(path: string, symbol: string): void {
    const token = `@${path}:${symbol} `;
    const cur = this.askLine.text;
    if (!cur.includes(`@${path}:${symbol}`)) {
      this.askLine.setText((cur ? `${cur} ` : '') + token);
    }
    this.focusEnd();
  }

  // ---- Helper signature stubs, Extract to .py, Module Cards & Hot-Reload ------

  private renderHelperStub(cell: CodeCell): void {
    const host = this.slot(cell, 'header');
    if (!host) {
      return;
    }
    const m = meta(cell);
    host.querySelector(':scope > .mate-helper-stub')?.remove();
    if (!m.helper) {
      cell.removeClass('mate-helper-folded');
      return;
    }
    const folded = m.helper_folded !== false;
    cell.toggleClass('mate-helper-folded', folded);
    const info = extractPythonSignatures(cell.model.sharedModel.getSource());
    const stub = el('div', 'mate-helper-stub' + (folded ? '' : ' mate-helper-open'));
    const badge = el('span', 'mate-helper-fn', 'ƒ');
    const summaryText = info.signatures.length
      ? `${info.signatures.slice(0, 4).join(' · ')}${info.signatures.length > 4 ? ' …' : ''}`
      : 'Helper definitions';
    const sigSpan = el('span', 'mate-helper-sigs', summaryText);
    const linesSpan = el('span', 'mate-helper-lines', `(${info.lines} lines)`);

    const acts = el('div', 'mate-helper-acts');
    const toggleBtn = el('button', 'mate-link mate-link-strong', folded ? 'Expand' : 'Fold helper');
    toggleBtn.type = 'button';
    toggleBtn.addEventListener('click', () => {
      setMeta(cell, { helper_folded: !folded });
      this.renderHelperStub(cell);
    });
    const extBtn = el('button', 'mate-link', 'Extract to .py');
    extBtn.type = 'button';
    extBtn.title = 'Move these definitions into a companion or project .py module';
    extBtn.addEventListener('click', () => this.openExtractForSelection(undefined, [cell.model.id]));
    const unmarkBtn = el('button', 'mate-link', '×');
    unmarkBtn.type = 'button';
    unmarkBtn.title = 'Keep expanded as a regular code cell';
    unmarkBtn.addEventListener('click', () => {
      setMeta(cell, { helper: undefined, helper_folded: undefined });
      this.renderHelperStub(cell);
      this.updateOutputActions(cell);
    });
    acts.append(toggleBtn, extBtn, unmarkBtn);
    stub.append(badge, sigSpan, linesSpan, acts);
    host.append(stub);
  }

  openExtractForSelection(presetDest?: string, explicitIds?: string[]): void {
    const selected = explicitIds?.length
      ? explicitIds.map(id => this.cellById(id)).filter((c): c is Cell => !!c && c.model.type === 'code')
      : this.nb.widgets.filter(w => this.nb.isSelectedOrActive(w) && w.model.type === 'code');
    if (!selected.length) {
      Notification.info('Select a code cell containing functions or classes to extract.', { autoClose: 3500 });
      return;
    }
    const targetIds = selected.map(w => w.model.id);
    const allSigs: string[] = [];
    for (const c of selected) {
      allSigs.push(...extractPythonSignatures(c.model.sharedModel.getSource()).signatures);
    }

    const sendExtract = (destPath: string, generateTest: boolean) => {
      const cells = this.nb.widgets.map(w => this.cellJSON(w.model.id, true)).filter(Boolean);
      this.conn.send({
        type: 'extract_module',
        nb: this.nbid,
        cells,
        target_ids: targetIds,
        dest_path: destPath,
        generate_test: generateTest
      });
    };

    if (presetDest && presetDest.trim()) {
      sendExtract(presetDest.trim(), false);
      return;
    }
    openExtractDialog({
      nbPath: this.path || 'notebook.ipynb',
      defaultPkg: this.conn.defaultPkg,
      existingModules: this.conn.modules,
      signatures: allSigs,
      onConfirm: sendExtract
    });
  }

  private async applyExtractedModule(m: Msg): Promise<void> {
    this.saveCheckpoint(`Before Extract to ${m.rel_path}`, 'auto');
    const primary = this.cellById(String(m.primary_cell_id || ''));
    if (primary && primary.model.type === 'code') {
      setMeta(primary, { helper: undefined, helper_folded: undefined });
      primary.model.sharedModel.setSource(String(m.replacement_code || ''));
      this.renderHelperStub(primary as CodeCell);
    }
    for (const remId of (m.removed_cell_ids || []) as string[]) {
      const idx = this.indexOf(remId);
      if (idx >= 0) {
        this.nb.model?.sharedModel.deleteCell(idx);
      }
    }
    await this.hotReloadModule(String(m.module || ''));
    if (primary && primary.model.type === 'code') {
      await this.panel.sessionContext.ready;
      if (this.panel.sessionContext.session?.kernel) {
        this.startCellTiming(primary.model.id);
        await CodeCell.execute(primary as CodeCell, this.panel.sessionContext);
        this.executedSource.set(primary.model.id, primary.model.sharedModel.getSource().trim());
        this.cellExecutedAt.set(primary.model.id, Date.now() / 1000);
        void this.finishCellTiming(primary as CodeCell, false);
      }
    }
    this.syncCellImportDeps();
    this.decorateAll();
    this.onChanged();

    Notification.success(`Extracted ${(m.exported || []).join(', ')} → ${m.rel_path}`, {
      autoClose: 5500,
      actions: this.hooks.openDoc
        ? [
            {
              label: 'Open split',
              displayType: 'accent',
              callback: () => this.hooks.openDoc?.(m.rel_path, { split: true })
            }
          ]
        : []
    });

    if (m.generate_test) {
      const modStem = String(m.rel_path || 'module.py')
        .split('/')
        .pop()!
        .replace(/\.py$/i, '');
      void this.ask(
        `Write a concise sanity pytest module in \`tests/test_${modStem}.py\` (via write_module) covering ` +
          `${(m.exported || []).map((x: string) => `\`${x}\``).join(', ')} in @${m.rel_path} (shapes, edge cases, NaNs), ` +
          `and verify the assertions via peek().`
      );
    }
  }

  private async toolApproveModule(t: Turn, args: any): Promise<IToolResult> {
    if (this.settings().askBefore.editProjectFiles === false) {
      return { status: 'ok' };
    }
    const hostCell = (t.promptId && this.cellById(t.promptId)) || (t.target && this.cellById(t.target)) || null;
    if (!hostCell) {
      return { status: 'ok' };
    }
    const who = agentLabel(this.conn.agents, t.agent);
    const bar = el('div', 'mate-bar mate-bar-review mate-mod-review');
    const hdrRow = el('div', 'mate-mod-review-hdr');
    const desc = args.summary
      ? `${who} proposes updating ${args.path}: ${args.summary}`
      : `${who} proposes updating ${args.path}.`;
    hdrRow.append(el('span', 'mate-bar-text', desc));
    if (this.hooks.openDoc) {
      const openBtn = el('button', 'mate-link', 'Open file');
      openBtn.type = 'button';
      openBtn.addEventListener('click', () => this.hooks.openDoc?.(args.path, { split: true }));
      hdrRow.append(openBtn);
    }
    bar.append(hdrRow);

    const pre = el('pre', 'mate-diff');
    for (const line of lineDiff(String(args.before || ''), String(args.after || ''))) {
      pre.append(
        el('span', line.op === '+' ? 'mate-add' : line.op === '-' ? 'mate-del' : '', `${line.op} ${line.text}\n`)
      );
    }
    bar.append(pre);

    const d = await this.decide(
      t,
      hostCell,
      'footer',
      bar,
      'Accept module edit',
      'Reject',
      `Waiting for you to review ${args.path}`
    );
    if (!d.ok) {
      return { status: 'declined', note: d.reason || 'they rejected the module edit' };
    }
    return { status: 'ok' };
  }

  private recordTurnModuleEvent(t: Turn, m: Msg): void {
    const existingIdx = t.modules.findIndex(x => x.path === m.path);
    if (existingIdx >= 0) {
      // Keep original `existed` and `before` from start of turn so Undo restores initial state
      t.modules[existingIdx] = {
        ...t.modules[existingIdx],
        after: String(m.after || ''),
        symbols: Array.isArray(m.symbols) ? m.symbols : t.modules[existingIdx].symbols,
        summary: m.summary || t.modules[existingIdx].summary
      };
    } else {
      t.modules.push({
        path: String(m.path || ''),
        module: String(m.module || ''),
        action: m.action === 'updated' ? 'updated' : 'created',
        existed: !!m.existed,
        before: String(m.before || ''),
        after: String(m.after || ''),
        symbols: Array.isArray(m.symbols) ? m.symbols : [],
        summary: m.summary ? String(m.summary) : undefined
      });
    }
    t.live = `${m.action === 'updated' ? 'Updated' : 'Created'} ${m.path}`;
    void this.hotReloadModule(String(m.module || ''), String(m.path || ''), Number(m.mtime || 0));
    this.renderLive();
  }

  private renderModuleCards(host: HTMLElement, mods: IModuleEditRecord[]): void {
    let box = host.querySelector(':scope > .mate-mod-cards') as HTMLDivElement | null;
    if (!mods || !mods.length) {
      box?.remove();
      return;
    }
    if (!box) {
      box = el('div', 'mate-mod-cards');
      const metaNode = host.querySelector(':scope > .mate-meta');
      if (metaNode && metaNode.nextSibling) {
        host.insertBefore(box, metaNode.nextSibling);
      } else {
        host.append(box);
      }
    }
    box.textContent = '';

    for (const rec of mods) {
      const card = el('div', 'mate-mod-card');
      const row = el('div', 'mate-mod-card-row');
      const badge = el(
        'span',
        'mate-ckpt-kind' + (rec.action === 'updated' ? ' mate-ckpt-auto' : ''),
        rec.action
      );
      const pathBtn = el('button', 'mate-mod-card-path', rec.path);
      pathBtn.type = 'button';
      pathBtn.title = `Open ${rec.path} side-by-side`;
      pathBtn.addEventListener('click', () => this.hooks.openDoc?.(rec.path, { split: true }));

      const lineCount = (rec.after || '').split('\n').filter(Boolean).length;
      const symText =
        rec.symbols && rec.symbols.length
          ? rec.symbols.slice(0, 3).join(' · ') + (rec.symbols.length > 3 ? ' …' : '')
          : rec.summary || `${lineCount} lines`;
      const detailSpan = el('span', 'mate-mod-card-det', symText);

      const diffDetails = document.createElement('details');
      diffDetails.className = 'mate-mod-card-diff-wrap';
      const diffToggle = el('button', 'mate-link', 'Diff');
      diffToggle.type = 'button';
      const splitBtn = el('button', 'mate-link mate-link-strong', 'Open split');
      splitBtn.type = 'button';
      splitBtn.addEventListener('click', () => this.hooks.openDoc?.(rec.path, { split: true }));

      const diffPre = el('pre', 'mate-diff mate-mod-diff');
      diffPre.hidden = true;
      diffToggle.addEventListener('click', () => {
        diffPre.hidden = !diffPre.hidden;
        if (!diffPre.hidden && !diffPre.childNodes.length) {
          for (const ln of lineDiff(rec.before || '', rec.after || '')) {
            diffPre.append(
              el('span', ln.op === '+' ? 'mate-add' : ln.op === '-' ? 'mate-del' : '', `${ln.op} ${ln.text}\n`)
            );
          }
        }
      });

      row.append(badge, pathBtn, detailSpan, diffToggle, splitBtn);
      card.append(row, diffPre);
      box.append(card);
    }
  }

  private syncCellImportDeps(): void {
    const codeCells = this.nb.widgets
      .filter(w => w.model.type === 'code' && (w as CodeCell).model.executionCount !== null)
      .map(w => ({ id: w.model.id, source: w.model.sharedModel.getSource() }));
    if (codeCells.length) {
      this.conn.send({ type: 'cell_imports', nb: this.nbid, cells: codeCells });
    }
  }

  private async hotReloadModule(modName: string, relPath?: string, mtime?: number): Promise<void> {
    if (!modName) {
      return;
    }
    const k = this.panel.sessionContext.session?.kernel ?? null;
    if (!k) {
      return;
    }
    const safeMod = JSON.stringify(modName);
    const code = `
def __cc_hot_reload(_m):
    import importlib, sys
    ip = get_ipython()
    if not getattr(ip, "_cellmate_autoreload", False):
        try:
            ip.run_line_magic("load_ext", "autoreload")
            ip.run_line_magic("autoreload", "2")
            ip._cellmate_autoreload = True
        except Exception:
            pass
    importlib.invalidate_caches()
    if _m in sys.modules:
        try:
            importlib.reload(sys.modules[_m])
        except Exception:
            pass
try:
    __cc_hot_reload(${safeMod})
finally:
    globals().pop("__cc_hot_reload", None)
`;
    await this.silentExecText(k, code, 2500);
    if (relPath && mtime) {
      this.flagStaleDependentCells(relPath, mtime);
    }
  }

  private async onExternalModuleChanged(modName: string, relPath: string, mtime: number): Promise<void> {
    await this.hotReloadModule(modName, relPath, mtime);
  }

  private flagStaleDependentCells(relPath: string, mtime: number): void {
    let changedAny = false;
    for (const [cid, deps] of this.cellModuleDeps.entries()) {
      if (!deps.includes(relPath)) {
        continue;
      }
      const ranAt = this.cellExecutedAt.get(cid) || 0;
      if (ranAt > 0 && mtime > ranAt + 0.05) {
        const cell = this.cellById(cid);
        if (cell && cell.model.type === 'code') {
          this.staleModuleCells.set(cid, relPath);
          this.updateOutputActions(cell as CodeCell);
          changedAny = true;
        }
      }
    }
    if (changedAny) {
      this.onChanged();
    }
  }

  private startModularizeDriver(targetPkg?: string): void {
    const pkg = (targetPkg || this.conn.defaultPkg || 'src').replace(/\/+$/, '');
    const base = (this.panel.context.path.split('/').pop() || 'notebook').replace(/\.ipynb$/i, '');
    this.pendingModularizePkg = pkg;
    const nbJson = (this.nb.model as any)?.toJSON?.();
    this.conn.send({
      type: 'fork',
      nb: this.nbid,
      name: `${base}-driver`,
      notebook: nbJson
    });
  }

  runModularizeTurn(pkgDir: string): void {
    void this.ask(
      `Modularize this branched driver notebook into \`${pkgDir}/\`: extract reusable data loaders, model/math ` +
        `components, metrics, and plotting utilities into clean \`${pkgDir}/*.py\` modules using \`write_module\`, ` +
        `replace the bulky cells in this driver notebook with concise imports + experiment driver steps (removing ` +
        `dead-end scratch cells via \`delete_cell\`), and execute the driver cells top to bottom to verify reproduction.`
    );
  }

  compareTwoPins(pinA: IPinnedItem, pinB: IPinnedItem, where: 'notebook' | 'chat'): void {
    const imgs: IImageAttachment[] = [];
    const refs: string[] = [];
    for (const [tag, pin] of [['A', pinA], ['B', pinB]] as const) {
      const cell = this.cellById(pin.cellId);
      if (cell) {
        const idx = this.nb.widgets.indexOf(cell);
        const num =
          cell.model.type === 'code' && (cell as CodeCell).model.executionCount
            ? (cell as CodeCell).model.executionCount
            : idx + 1;
        refs.push(`@[${num}]`);
      }
      if (
        pin.kind === 'image' &&
        (pin.mime === 'image/png' || pin.mime === 'image/jpeg' || pin.mime === 'image/webp')
      ) {
        imgs.push({
          name: `${tag}-${pin.label.replace(/[^a-zA-Z0-9._-]+/g, '_')}.png`,
          media_type: pin.mime,
          data: pin.content
        });
      }
    }
    const promptPrefix = `Compare Figure A (${pinA.label}) vs Figure B (${pinB.label}) ${refs.join(' ')}: `;
    if (where === 'chat') {
      this.hooks.prefillChat?.(promptPrefix, imgs);
    } else {
      imgs.forEach(img => this.askLine.addImageAttachment(img));
      this.askLine.setText(promptPrefix);
      this.focusEnd();
    }
  }

  private silentExecText(k: Kernel.IKernelConnection, code: string, timeoutMs = 3000): Promise<string | null> {
    return new Promise(resolve => {
      let text = '';
      const timer = window.setTimeout(() => resolve(null), timeoutMs);
      try {
        const f = k.requestExecute({ code, silent: false, store_history: false, allow_stdin: false });
        f.onIOPub = msg => {
          if (msg.header.msg_type === 'stream') {
            text += (msg.content as any).text;
          }
        };
        void f.done.then(
          () => {
            window.clearTimeout(timer);
            resolve(text);
          },
          () => {
            window.clearTimeout(timer);
            resolve(null);
          }
        );
      } catch {
        window.clearTimeout(timer);
        resolve(null);
      }
    });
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
      if (e.altKey && !e.ctrlKey && !e.metaKey && e.key === 'Enter') {
        e.preventDefault();
        e.stopPropagation();
        this.activeApproval.accept();
        return;
      }
      if (e.altKey && !e.ctrlKey && !e.metaKey && e.key === 'Backspace') {
        e.preventDefault();
        e.stopPropagation();
        this.activeApproval.reject();
        return;
      }
      if ((e.metaKey || e.ctrlKey) && !e.altKey && !e.shiftKey && e.key === 'Enter') {
        const waitingCell = this.cellById(this.activeApproval.cellId);
        if (waitingCell && e.target instanceof Node && waitingCell.node.contains(e.target)) {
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

  private startCellTiming(cellId: string): void {
    if (!this.execStarts.has(cellId)) {
      this.execStarts.set(cellId, {
        t0: performance.now(),
        baseVramGb: this.conn.hardware.gpus?.[0]?.vram_used_gb
      });
    }
    const thresh = this.settings().notifyLongRunsSeconds;
    if (
      thresh > 0 &&
      !this.notificationAsked &&
      typeof window.Notification !== 'undefined' &&
      window.Notification.permission === 'default'
    ) {
      this.notificationAsked = true;
      try {
        void window.Notification.requestPermission();
      } catch {
        // ignore headless / denied environments
      }
    }
  }

  private async finishCellTiming(cell: CodeCell, notifyIfLong: boolean): Promise<void> {
    const start = this.execStarts.get(cell.model.id);
    if (!start) {
      return;
    }
    this.execStarts.delete(cell.model.id);
    const duration_ms = Math.max(1, Math.round(performance.now() - start.t0));
    const telemetry: ICellTelemetry = { duration_ms };

    const k = this.panel.sessionContext.session?.kernel ?? null;
    if (k && k.status === 'idle') {
      const out = await this.silentExecText(k, CUDA_PEAK_CODE, 1500);
      if (out) {
        const m = /__CC_VRAM__:([\d.]+),([\d.]+)/.exec(out);
        if (m) {
          const curGb = Number(m[1]);
          const peakGb = Number(m[2]);
          if (peakGb > 0.01) {
            telemetry.peak_vram_gb = Math.round(peakGb * 10) / 10;
            if (typeof start.baseVramGb === 'number') {
              telemetry.delta_vram_gb = Math.round((curGb - start.baseVramGb) * 10) / 10;
            }
          }
        }
      }
    }
    if (telemetry.peak_vram_gb === undefined && this.conn.hardware.gpus?.length) {
      const nowVram = this.conn.hardware.gpus[0].vram_used_gb;
      if (typeof start.baseVramGb === 'number' && Math.abs(nowVram - start.baseVramGb) >= 0.1) {
        telemetry.peak_vram_gb = Math.max(nowVram, start.baseVramGb);
        telemetry.delta_vram_gb = Math.round((nowVram - start.baseVramGb) * 10) / 10;
      }
    }

    if (!cell.isDisposed) {
      setMeta(cell, { telemetry });
      this.updateOutputActions(cell);
    }

    if (notifyIfLong && (document.visibilityState !== 'visible' || !document.hasFocus())) {
      const num = cell.model.executionCount ?? '';
      this.maybeDesktopNotify(
        `Cell [${num}] finished (${formatDuration(duration_ms)})`,
        `${this.title}: ${cell.model.sharedModel.getSource().trim().split('\n')[0].slice(0, 80)}`,
        duration_ms,
        cell
      );
    }
  }

  private maybeDesktopNotify(title: string, body: string, durationMs: number, targetCell?: Cell): void {
    const thresh = this.settings().notifyLongRunsSeconds;
    if (!thresh || thresh <= 0 || durationMs < thresh * 1000) {
      return;
    }
    if (typeof window.Notification === 'undefined' || window.Notification.permission !== 'granted') {
      return;
    }
    try {
      const n = new window.Notification(title, { body, tag: `cellmate-${this.nbid}` });
      n.onclick = () => {
        window.focus();
        if (targetCell && !targetCell.isDisposed) {
          this.scrollTo(targetCell);
        }
        n.close();
      };
    } catch {
      // ignore environments blocking Notification constructor
    }
  }

  exportNotebook(fmt: 'md' | 'py'): void {
    const nbJson = (this.nb.model as any)?.toJSON?.();
    this.conn.send({ type: 'export', nb: this.nbid, format: fmt, notebook: nbJson });
  }

  forkHere(cellId?: string, name?: string): void {
    const anchor = cellId || this.nb.activeCell?.model.id;
    const base = (this.panel.context.path.split('/').pop() || 'notebook').replace(/\.ipynb$/, '');
    const sendFork = (chosenName: string) => {
      const nbJson = (this.nb.model as any)?.toJSON?.();
      this.conn.send({
        type: 'fork',
        nb: this.nbid,
        cell_id: anchor,
        name: chosenName,
        notebook: nbJson
      });
    };
    if (name) {
      sendFork(name);
      return;
    }
    void InputDialog.getText({
      title: 'Fork notebook up to current cell',
      label: 'Branch notebook name:',
      text: `${base}-branch`
    }).then(r => {
      if (r.button.accept && r.value?.trim()) {
        sendFork(r.value.trim());
      }
    });
  }

  // ---- folding & drawer integration --------------------------------------------

  private foldableCellsOf(promptCell: Cell): string[] {
    const m = meta(promptCell);
    const valid = (m.cells || []).filter(id => this.indexOf(id) >= 0);
    if (valid.length <= 1) {
      return valid.filter(id => this.cellById(id)?.model.type === 'code');
    }
    const last = this.cellById(valid[valid.length - 1]);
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
    this.onChanged();
  }

  hasFoldableTurns(): { any: boolean; allFolded: boolean } {
    const prompts = this.nb.widgets.filter(w => meta(w).role === 'prompt' && this.foldableCellsOf(w).length > 0);
    return {
      any: prompts.length > 0,
      allFolded: prompts.length > 0 && prompts.every(w => !!meta(w).folded)
    };
  }

  toggleFoldAll(): void {
    const info = this.hasFoldableTurns();
    const targetFold = !info.allFolded;
    for (const w of this.nb.widgets) {
      if (meta(w).role === 'prompt' && this.foldableCellsOf(w).length > 0) {
        setMeta(w, { folded: targetFold });
      }
    }
    this.decorateAll();
    this.onChanged();
  }

  outline(): IOutlineEntry[] {
    const entries: IOutlineEntry[] = [];
    for (const w of this.nb.widgets) {
      const m = meta(w);
      if (m.role === 'prompt') {
        const src = (m.sent || w.model.sharedModel.getSource()).trim().split('\n')[0] || 'Request';
        const who = agentLabel(this.conn.agents, m.agent || 'claude');
        const state = this.requestState(w);
        const sub =
          state === 'working' || state === 'waiting'
            ? `${who} · ${state}`
            : `${m.model || who}${m.elapsed !== undefined ? ` · ${secs(m.elapsed * 1000)}` : ''}`;
        const endIdx = this.endIndexOfTurn(w);
        entries.push({
          cellId: w.model.id,
          kind: 'turn',
          title: src.slice(0, 72),
          subtitle: sub,
          state,
          folded: !!m.folded,
          hasAfter: endIdx >= 0 && endIdx < this.nb.widgets.length - 1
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

  pins(): IPinnedItem[] {
    const list = this.nbMeta().pins;
    return Array.isArray(list) ? list : [];
  }

  private extractPinnable(cell: CodeCell): Omit<IPinnedItem, 'id' | 'created'> | null {
    const outputs = cell.model.outputs.toJSON() as any[];
    const idx = this.nb.widgets.indexOf(cell);
    const num = cell.model.executionCount ?? idx + 1;
    const firstLine = cell.model.sharedModel.getSource().trim().split('\n')[0] || 'output';
    const label = `[${num}] ${firstLine.slice(0, 36)}`;
    for (const o of outputs) {
      const data = o.data || {};
      for (const mime of ['image/png', 'image/jpeg', 'image/webp']) {
        if (data[mime]) {
          const raw = Array.isArray(data[mime]) ? data[mime].join('') : String(data[mime]);
          return { cellId: cell.model.id, label, kind: 'image', mime, content: raw.replace(/\s+/g, '') };
        }
      }
      if (data['image/svg+xml']) {
        const svg = Array.isArray(data['image/svg+xml']) ? data['image/svg+xml'].join('') : String(data['image/svg+xml']);
        return { cellId: cell.model.id, label, kind: 'svg', mime: 'image/svg+xml', content: svg };
      }
    }
    const text = outputsText(outputs);
    if (text && !outputs.some(o => o.output_type === 'error')) {
      return { cellId: cell.model.id, label, kind: 'text', mime: 'text/plain', content: text.slice(0, 1200) };
    }
    return null;
  }

  togglePin(cell: CodeCell): void {
    const cur = this.pins();
    const existing = cur.findIndex(p => p.cellId === cell.model.id);
    if (existing >= 0) {
      const next = cur.filter((_, i) => i !== existing);
      this.setNbMeta({ pins: next.length ? next : undefined });
      this.updateOutputActions(cell);
      this.onChanged();
      return;
    }
    const item = this.extractPinnable(cell);
    if (!item) {
      return;
    }
    const pin: IPinnedItem = { ...item, id: UUID.uuid4().slice(0, 8), created: Date.now() };
    this.setNbMeta({ pins: [...cur, pin] });
    this.updateOutputActions(cell);
    this.onChanged();
    Notification.info('Pinned to Research Drawer (Ctrl/Cmd+Shift+L).', { autoClose: 2500 });
  }

  unpin(pinId: string): void {
    const next = this.pins().filter(p => p.id !== pinId);
    this.setNbMeta({ pins: next.length ? next : undefined });
    this.decorateAll();
    this.onChanged();
  }

  comparePin(pin: IPinnedItem): void {
    const cell = this.cellById(pin.cellId);
    let ref = '';
    if (cell) {
      const idx = this.nb.widgets.indexOf(cell);
      const num = cell.model.type === 'code' && (cell as CodeCell).model.executionCount
        ? (cell as CodeCell).model.executionCount
        : idx + 1;
      ref = `@[${num}] `;
    }
    if (pin.kind === 'image' && (pin.mime === 'image/png' || pin.mime === 'image/jpeg' || pin.mime === 'image/webp')) {
      this.askLine.addImageAttachment({
        name: `${pin.label.replace(/[^a-zA-Z0-9._-]+/g, '_')}.png`,
        media_type: pin.mime,
        data: pin.content
      });
    }
    const cur = this.askLine.text;
    if (ref && !cur.includes(ref.trim())) {
      this.askLine.setText((cur ? `${cur} ` : '') + ref);
    }
    this.focusEnd();
  }

  // ---- how it looks ------------------------------------------------------------

  private scheduleDecorate(): void {
    if (this.decoratePending) {
      return;
    }
    this.decoratePending = true;
    requestAnimationFrame(() => {
      this.decoratePending = false;
      this.decorateAll();
      this.onChanged();
    });
  }

  private decorateAll(): void {
    const ws = this.nb.widgets;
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
    this.knownPromptTurns = nextPrompts;
    ws.forEach((c, i) => this.decorate(c, i, foldedIds));
  }

  private decorate(cell: Cell, i: number, foldedIds?: Set<string>): void {
    if (i < 0) {
      return;
    }
    const ws = this.nb.widgets;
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
    const live = !!turn && this.turn?.id === turn;
    cell.toggleClass('mate-request', m.role === 'prompt');
    cell.toggleClass('mate-verify-request', m.role === 'prompt' && m.kind === 'verify');
    cell.toggleClass('mate-agent', m.role === 'agent');
    cell.toggleClass('mate-thread', !!m.role);
    cell.toggleClass('mate-thread-end', !!m.role && !continues);
    cell.toggleClass('mate-thread-live', live);
    cell.toggleClass('mate-folded-cell', !!foldedIds?.has(cell.model.id));
    cell.toggleClass('mate-target-live', !!this.turn && this.turn.target === cell.model.id && !this.turn.promptId);
    if (m.role === 'prompt') {
      this.renderRequest(cell);
    } else {
      this.slot(cell, 'footer')?.querySelector(':scope > .mate-meta')?.remove();
      this.slot(cell, 'footer')?.querySelector(':scope > .mate-mod-cards')?.remove();
      this.slot(cell, 'footer')?.querySelector(':scope > .mate-steps')?.remove();
      for (const s of ['draft', 'working', 'waiting', 'stopping', 'ok', 'stopped', 'undone', 'error']) {
        cell.removeClass(`mate-state-${s}`);
      }
    }
    if (cell.model.type === 'code') {
      this.watchOutputs(cell as CodeCell);
      this.renderHelperStub(cell as CodeCell);
      this.updateFixBar(cell as CodeCell);
      this.updateOutputActions(cell as CodeCell);
    } else {
      cell.removeClass('mate-helper-folded');
      this.slot(cell, 'header')?.querySelector(':scope > .mate-helper-stub')?.remove();
    }
  }

  /** Status text for the running turn: [what, elapsed]. */
  private liveStatus(t: Turn): [string, string] {
    let what: string;
    if (t.stopping) {
      what = 'Stopping';
    } else if (t.waiting) {
      what = this.currentWait(t)?.what ?? 'Waiting for you';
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

  private renderLive(): void {
    const t = this.turn;
    if (!t) {
      this.askLine.setRunning(false);
      return;
    }
    const [what, time] = this.liveStatus(t);
    const who = agentLabel(this.conn.agents, t.agent);
    this.askLine.setRunning(
      true,
      `${who}: ${what}${time ? `  ${time}` : ''}`,
      t.waiting ? { label: 'Show', title: 'Scroll to what is waiting for you', run: () => this.showWaiting() } : null
    );
    if (t.promptId) {
      const p = this.cellById(t.promptId);
      if (p) {
        this.renderRequest(p);
      }
    } else if (t.target) {
      const tc = this.cellById(t.target);
      const host = tc && this.slot(tc, 'header');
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
        stop.addEventListener('click', () => this.stop());
        bar.append(stop);
      }
    }
  }

  private requestState(cell: Cell): string {
    const m = meta(cell);
    const t = this.turn && this.turn.promptId === cell.model.id ? this.turn : null;
    if (t) {
      return t.stopping ? 'stopping' : t.waiting ? 'waiting' : 'working';
    }
    if (m.sent === undefined) {
      return 'draft';
    }
    return m.status || 'ok';
  }

  private renderRequest(cell: Cell): void {
    const host = this.slot(cell, 'footer');
    if (!host) {
      return;
    }
    const m = meta(cell);
    const t = this.turn && this.turn.promptId === cell.model.id ? this.turn : null;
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
    const who = agentLabel(this.conn.agents, m.agent || 'claude');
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
        button('Show', 'Scroll to what is waiting for you', () => this.showWaiting(), 'mate-link mate-link-strong');
      }
      button('Stop', 'Stop the agent and interrupt its running cell', () => this.stop());
    } else if (state === 'draft') {
      line.append(el('span', 'mate-meta-text', `A request for ${who}, not sent yet.`));
      button('Send', 'Send it (or press Shift+Enter in the cell)', () => {
        const src = cell.model.sharedModel.getSource().trim();
        if (src) {
          void this.ask(src, { fromCell: cell, target: m.target });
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

      const activity = this.lastActivity.get(cell.model.id) ?? (m.warnings || []).map(w => ({ title: w, warn: true }));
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
      if (!this.turn) {
        if (state === 'ok' && m.kind !== 'verify' && (n > 0 || Object.keys(m.edits || {}).length > 0)) {
          const rev = this.reviewerFor(m.agent || 'claude');
          button(
            rev.cross ? `Verify with ${rev.label}` : 'Verify',
            `${rev.label} independently audits shapes, leakage, NaNs, and assumptions via peek()`,
            () => this.verifyTurn(cell)
          );
        }
        const createdIds = (m.cells || []).filter(id => this.indexOf(id) >= 0);
        const endId = createdIds.length ? createdIds[createdIds.length - 1] : cell.model.id;
        const endIdx = this.endIndexOfTurn(cell);
        if (endIdx >= 0 && endIdx < this.nb.widgets.length - 1) {
          button(
            'Rewind here',
            'Keep through this turn, delete all cells/turns below it, and reset agent context to this point',
            () => this.rewindAfter(cell.model.id)
          );
        }
        button('Fork', 'Branch a new notebook containing everything up to the end of this turn', () =>
          this.forkHere(endId)
        );
        button('Retry', 'Undo this answer and ask again', () => this.retry(cell));
        if (this.hasUndoableChanges(m)) {
          button(
            'Undo',
            'Remove cells it added and restore cells or .py modules it edited, moved, or deleted (keeps request)',
            () => this.undo(cell)
          );
        }
        button(
          'Delete',
          'Delete this request and all its LLM response cells, and purge it from agent context',
          () => this.deleteTurn(cell.model.id),
          'mate-link mate-link-danger'
        );
      }
    }
    const modList = t ? t.modules : m.modules || [];
    this.renderModuleCards(host, modList);
  }

  private toggleSteps(cell: Cell, activity: IActivity[], thought = ''): void {
    const host = this.slot(cell, 'footer');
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
        const ranSrc = this.executedSource.get(cell.model.id);
        if (ranSrc !== undefined) {
          const cur = cell.model.sharedModel.getSource().trim();
          if (cur !== ranSrc) {
            this.staleCells.add(cell.model.id);
          } else {
            this.staleCells.delete(cell.model.id);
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
    const busy = this.turn && (meta(cell).turn === this.turn.id || this.turn.target === cell.model.id);
    const host = this.slot(cell, 'footer');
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
    const who = agentLabel(this.conn.agents, this.choice().agent);
    const fix = el('button', 'mate-link mate-link-strong', `Fix with ${who}`);
    fix.type = 'button';
    fix.title = `${who} proposes a fix as a change to this cell, for you to accept`;
    fix.addEventListener('click', () => void this.ask('Fix the error in this cell.', { target: cell.model.id }));
    const ask = el('button', 'mate-link', 'Ask about it');
    ask.type = 'button';
    ask.title = 'Ctrl/Cmd+K';
    ask.addEventListener('click', () => this.openInline(cell));
    bar.append(fix, ask);
    host.append(bar);
  }

  private updateOutputActions(cell: CodeCell): void {
    if (cell.isDisposed) {
      return;
    }
    const host = this.slot(cell, 'footer');
    if (!host) {
      return;
    }
    const outputs = cell.model.outputs.toJSON() as any[];
    const hasErr = outputs.some(o => o.output_type === 'error');
    const pinnable = !hasErr && this.extractPinnable(cell) !== null;
    const hasImg = !hasErr && outputs.some(o => o.data?.['image/png'] || o.data?.['image/jpeg'] || o.data?.['image/webp']);
    const isStale = this.staleCells.has(cell.model.id) && cell.model.executionCount !== null;
    const staleMod = this.staleModuleCells.get(cell.model.id);
    const telemText = cell.model.executionCount !== null ? formatTelemetryPill(meta(cell).telemetry) : '';
    const src = cell.model.sharedModel.getSource();
    const sigInfo = extractPythonSignatures(src);
    const hasDefs = sigInfo.signatures.length > 0;
    const isHelper = !!meta(cell).helper;
    let bar = host.querySelector(':scope > .mate-out-actions') as HTMLElement | null;
    if (!pinnable && !isStale && !staleMod && !telemText && !hasDefs) {
      bar?.remove();
      return;
    }
    const isPinned = this.pins().some(p => p.cellId === cell.model.id);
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
      rerunBtn.addEventListener('click', () => {
        this.staleModuleCells.delete(cell.model.id);
        this.updateOutputActions(cell);
        void this.panel.sessionContext.ready.then(() => {
          this.startCellTiming(cell.model.id);
          void CodeCell.execute(cell, this.panel.sessionContext).then(() => {
            this.executedSource.set(cell.model.id, cell.model.sharedModel.getSource().trim());
            this.cellExecutedAt.set(cell.model.id, Date.now() / 1000);
            void this.finishCellTiming(cell, false);
            this.scheduleVarsRefresh();
          });
        });
      });
      modWrap.append(rerunBtn);
      bar.append(modWrap);
    }
    if (hasDefs && !isHelper) {
      const foldHelperBtn = el('button', 'mate-link', 'Fold as helper');
      foldHelperBtn.type = 'button';
      foldHelperBtn.title = 'Collapse this helper cell into a 1-line signature stub (tucked into Appendix on Report .md export)';
      foldHelperBtn.addEventListener('click', () => {
        setMeta(cell, { helper: true, helper_folded: true });
        this.renderHelperStub(cell);
        this.updateOutputActions(cell);
      });
      bar.append(foldHelperBtn);
    }
    if (hasDefs) {
      const extractBtn = el('button', 'mate-link', 'Extract to .py');
      extractBtn.type = 'button';
      extractBtn.title = 'Move definitions & required imports into a companion or src/ .py module and replace with import';
      extractBtn.addEventListener('click', () => this.openExtractForSelection(undefined, [cell.model.id]));
      bar.append(extractBtn);
    }
    if (pinnable) {
      const pinBtn = el('button', isPinned ? 'mate-link mate-link-strong' : 'mate-link', isPinned ? 'Pinned ✓' : 'Pin');
      pinBtn.type = 'button';
      pinBtn.title = isPinned
        ? 'Unpin from the Research Drawer'
        : 'Pin this plot or output into the Research Drawer (Ctrl/Cmd+Shift+L) to compare while scrolling';
      pinBtn.addEventListener('click', () => this.togglePin(cell));
      bar.append(pinBtn);
      if (hasImg) {
        const cropBtn = el('button', 'mate-link', 'Crop & Ask');
        cropBtn.type = 'button';
        cropBtn.title = 'Drag a rectangle on this figure (or Alt+drag directly on any plot) to ask about a specific region';
        cropBtn.addEventListener('click', () => {
          const img = cell.node.querySelector('.jp-OutputArea img') as HTMLImageElement | null;
          if (img) {
            const idx = this.nb.widgets.indexOf(cell);
            const num = cell.model.executionCount ?? idx + 1;
            this.selectionCtrl.startInteractiveCrop(img, cell.model.id, Number(num));
          }
        });
        bar.append(cropBtn);
      }
      const askBtn = el('button', 'mate-link', 'Ask about output');
      askBtn.type = 'button';
      askBtn.title = 'Open an inline prompt on this cell (Ctrl/Cmd+K)';
      askBtn.addEventListener('click', () => this.openInline(cell));
      bar.append(askBtn);
    }
  }

  // ---- naming ------------------------------------------------------------------

  private offerRename(text: string): void {
    if (!this.settings().suggestRename || this.renameOffered) {
      return;
    }
    const path = this.panel.context.path;
    const base = path.split('/').pop() || '';
    const m = /^(\d{4}-\d{2}-\d{2})(-\d+)?\.ipynb$/.exec(base);
    if (!m || this.nbMeta().rename_dismissed) {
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
        await this.panel.context.rename(file);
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
        { label: 'Keep the date', callback: () => this.setNbMeta({ rename_dismissed: true }) }
      ]
    });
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

  private turn: Turn | null = null;
  private queue: IQueuedPrompt[] = [];
  private queuePaused = false;
  private inline: { line: AskLine; cellId: string } | null = null;
  private timer: number | null = null;
  private contextReady = false;
  private completedBadge = false;
  private history: string[] = [];
  private cachedVars: IVarEntry[] = [];
  private varsCachedAt = 0;
  private executedSource = new Map<string, string>();
  private staleCells = new Set<string>();
  private latestAudit: IAuditReport | null = null;
  private ranSince = new Set<string>();
  private restarted = false;
  /** Why the agent's conversation was reset since its last turn, for the next turn's context. */
  private rewound: '' | 'rewound' | 'cleaned' = '';
  private suppressTurnCascade = false;
  private knownPromptTurns = new Map<string, { turn: string; modules?: IModuleEditRecord[] }>();
  private decoratePending = false;
  private renameOffered = false;
  private watched = new WeakSet<CodeCell>();
  private pendingReady = new WeakSet<Cell>();
  private batch: { count: number; prompts: { cell: Cell; active: boolean }[] } | null = null;
  private beforeEdit = new Map<string, { outputs: any[]; count: number | null }>();
  private changed = new Map<string, { before: string; snap?: { outputs: any[]; count: number | null } }>();
  private lastActivity = new Map<string, IActivity[]>();
  private checkpointList: ICheckpointSummary[] = [];
  private inspectCache = new Map<string, IVarInspection>();
  private cellExecutedAt = new Map<string, number>();
  private cellModuleDeps = new Map<string, string[]>();
  private staleModuleCells = new Map<string, string>();
  private pendingModularizePkg: string | null = null;
  private varsRefreshTimer: number | null = null;
  private execStarts = new Map<string, { t0: number; baseVramGb?: number }>();
  private notificationAsked = false;
  private activeApproval: { owner: HTMLElement; cellId: string; accept: () => void; reject: () => void } | null = null;
  private activeQuestion: { owner: HTMLElement; pick: (idx: number) => boolean } | null = null;
  private selectionCtrl: SelectionAskController;
  private hoverCtrl: VariableHoverController;
  private onPanelKeyDown: (e: KeyboardEvent) => void;
  private onWindowFocus: () => void;
  private unsubscribe: () => void;
}
