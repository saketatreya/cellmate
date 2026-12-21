/**
 * One notebook's agent.
 *
 * The researcher asks in the notebook itself: on the line at its end (the next
 * step), or with Ctrl/Cmd+K on a cell (this cell). The agent's work arrives as
 * ordinary cells, tied to the request by a thread in the margin; its changes to
 * existing cells show as diffs inside those cells, to accept or reject.
 *
 * The notebook tools the agent calls (run_cell, peek, edit_cell, read_notebook)
 * run here, on the live notebook, so cells and outputs behave exactly like the
 * researcher's own.
 */
import { InputDialog, Notification } from '@jupyterlab/apputils';
import { Cell, CodeCell, MarkdownCell } from '@jupyterlab/cells';
import { NotebookActions, NotebookPanel } from '@jupyterlab/notebook';
import { Kernel, KernelMessage } from '@jupyterlab/services';
import { UUID } from '@lumino/coreutils';
import { Widget } from '@lumino/widgets';

import { AskLine } from './askline';
import { agentLabel, IChoice, modelName, modelOf } from './catalog';
import { Connection, Msg } from './connection';
import { lineDiff } from './diff';
import { hideDiff, showDiff } from './mergediff';
import { openModelMenu } from './modelmenu';
import { ICCMeta, KEY, VARS_CODE, el, meta, outputsText, setMeta, slugify } from './util';

export interface ISettings {
  agent: string;
  claudeModel: string;
  claudeEffort: string;
  agyModel: string;
  agyEffort: string;
  askBefore: Record<string, boolean>;
  suggestRename: boolean;
}

export const DEFAULT_SETTINGS: ISettings = {
  agent: 'claude',
  claudeModel: '',
  claudeEffort: '',
  agyModel: '',
  agyEffort: '',
  askBefore: { shell: true, delete: true, install: true, overwrite: true, editMyCells: true },
  suggestRename: true
};

const RISK: Record<string, string> = {
  shell: 'runs a shell command',
  delete: 'deletes or moves files',
  install: 'installs packages',
  overwrite: 'overwrites a file'
};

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

class Turn {
  constructor(
    readonly id: string,
    readonly agent: string,
    readonly text: string,
    /** Asked from this cell (Ctrl/Cmd+K). */
    readonly target: string | null,
    /** The request cell; for a cell's request, made only once the agent adds cells. */
    public promptId: string | null
  ) {
    this.cursorId = promptId ?? target ?? '';
  }
  cursorId: string;
  created: string[] = [];
  edits: Record<string, string> = {};
  noteId: string | null = null;
  noteText = '';
  noteTimer: number | null = null;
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
  approvals = new Set<() => void>();
  tools: Promise<void> = Promise.resolve();
}

function secs(ms: number): string {
  const s = Math.round(ms / 1000);
  return s < 60 ? `${s} s` : `${Math.floor(s / 60)} min ${s % 60} s`;
}

export class NotebookAgent {
  readonly nbid = UUID.uuid4();
  readonly askLine: AskLine;

  constructor(
    readonly panel: NotebookPanel,
    private conn: Connection,
    private settings: () => ISettings
  ) {
    this.askLine = new AskLine(
      {
        submit: text => {
          void this.ask(text).then(ok => ok && this.askLine.setText(''));
        },
        stop: () => this.stop(),
        openMenu: anchor => this.openMenu(anchor),
        leave: () => this.toNotebook()
      },
      'end'
    );
    // The line at the end of the notebook replaces "Click to add a cell".
    (panel.content.layout as any).footer = this.askLine;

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
    panel.context.pathChanged.connect(() =>
      this.conn.send({ type: 'path', nb: this.nbid, path: panel.context.path })
    );
    panel.disposed.connect(() => this.dispose());
    void panel.context.ready.then(() => {
      this.nb.model?.cells.changed.connect(() => this.scheduleDecorate());
      this.decorateAll();
      this.showChoice();
      if (this.conn.connected) {
        this.attachToServer();
      }
    });
  }

  // ---- notebook helpers --------------------------------------------------------

  private get nb() {
    return this.panel.content;
  }

  private nbMeta(): any {
    return (this.nb.model?.getMetadata(KEY) as any) || {};
  }

  private setNbMeta(patch: any): void {
    this.nb.model?.setMetadata(KEY, { ...this.nbMeta(), ...patch });
  }

  private indexOf(id: string): number {
    return this.nb.widgets.findIndex(w => w.model.id === id);
  }

  private cellById(id: string): Cell | null {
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

  private insertCell(index: number, type: 'code' | 'markdown', source: string, m: ICCMeta): Cell {
    const sm = this.nb.model!.sharedModel;
    sm.insertCell(index, { cell_type: type, source, metadata: { [KEY]: m } as any });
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

  /** Back to the notebook in command mode (Escape, or ArrowUp from an empty line). */
  private toNotebook(index?: number): void {
    if (index !== undefined) {
      this.nb.activeCellIndex = index;
    }
    this.nb.mode = 'command';
    this.nb.activeCell?.node.focus();
  }

  // ---- agent and model -----------------------------------------------------------

  private choice(): IChoice {
    const m = this.nbMeta();
    const s = this.settings();
    const agent = m.agent || s.agent || 'claude';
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
      }
    });
  }

  // ---- server --------------------------------------------------------------------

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
        this.attachToServer();
        return;
      case 'agents':
        this.showChoice();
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
        this.setNbMeta({ sessions });
        return;
      }
      case 'notice':
        Notification.warning(m.text, { autoClose: 8000 });
        if (t) {
          t.activity.push({ title: m.text, warn: true });
        }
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
      case 'done':
        void t.tools.then(() => this.finish(m));
        break;
    }
  }

  // ---- asking --------------------------------------------------------------------

  /**
   * Start a turn. With `target`, the request is about that cell; with `fromCell`,
   * that (request) cell is the request.
   */
  async ask(text: string, opts: { target?: string; fromCell?: Cell } = {}): Promise<boolean> {
    if (this.turn) {
      Notification.info('The agent is still working on the last request. Stop it first.', { autoClose: 4000 });
      return false;
    }
    if (!this.conn.connected) {
      Notification.error(
        "Not connected to the notebook server. If it stopped, run `cm` in a terminal again.",
        { autoClose: 8000 }
      );
      return false;
    }
    if (!this.nb.model) {
      return false;
    }
    const c = this.choice();
    const tid = UUID.uuid4().slice(0, 8);
    let target = opts.target ?? null;
    const request = (extra: ICCMeta = {}): ICCMeta => ({
      role: 'prompt',
      agent: c.agent,
      turn: tid,
      sent: text,
      model: undefined,
      status: undefined,
      elapsed: undefined,
      cells: [],
      edits: {},
      warnings: [],
      error: undefined,
      ...extra
    });
    let prompt: Cell | null = null;
    if (opts.fromCell) {
      prompt = opts.fromCell;
      setMeta(prompt, request({ target: target ?? undefined }));
      (prompt as MarkdownCell).rendered = true;
    } else if (target) {
      const tc = this.cellById(target);
      if (tc && this.isBlank(tc)) {
        // asked from an empty cell: the request takes its place
        const i = this.indexOf(tc.model.id);
        prompt = this.insertCell(i, 'markdown', text, request());
        this.nb.model.sharedModel.deleteCell(i + 1);
        target = null;
      }
    } else {
      prompt = this.insertCell(this.nb.widgets.length, 'markdown', text, request());
      this.removeEmptyCellsBefore(prompt);
    }
    const t = new Turn(tid, c.agent, text, target, prompt ? prompt.model.id : null);
    this.turn = t;
    this.closeInline(false);
    this.timer = window.setInterval(() => this.renderLive(), 1000);
    this.decorateAll();
    this.renderLive();
    if (prompt) {
      this.scrollTo(prompt);
    }
    let context: any = {};
    try {
      context = await this.gatherContext(target ? [target] : []);
    } catch (e) {
      console.warn('cellmate: context', e);
    }
    this.ranSince.clear();
    this.restarted = false;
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
      context,
      target: target ?? undefined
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
    const ctx: any = { kernel: sc.kernelDisplayName, restarted: this.restarted };
    if (k && k.status === 'idle') {
      const v = await this.variables(k);
      if (v !== null) {
        ctx.variables = v;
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

  /** Ctrl/Cmd+K: ask about the active cell, on a line opened in that cell. */
  openInline(cell?: Cell | null): void {
    const c = cell ?? this.nb.activeCell;
    if (!c) {
      return this.focusEnd();
    }
    if (this.turn) {
      Notification.info('The agent is still working on the last request. Stop it first.', { autoClose: 4000 });
      return;
    }
    if (meta(c).role === 'prompt') {
      return this.focusEnd();
    }
    const host = this.slot(c, 'header');
    if (!host) {
      void c.ready.then(() => this.openInline(c));
      return;
    }
    this.closeInline(false);
    const id = c.model.id;
    const line = new AskLine(
      {
        submit: text => void this.ask(text, { target: id }),
        stop: () => this.stop(),
        openMenu: anchor => this.openMenu(anchor),
        leave: () => this.closeInline(true)
      },
      'cell'
    );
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

  // ---- runs of request cells (Shift+Enter) ---------------------------------------

  /**
   * Cells run in one go (Run All, a multi-cell selection) are scheduled or, for
   * markdown, executed synchronously in one tick. Count them, so a request cell
   * is sent only when it was run on its own (Shift+Enter on it), never by Run All.
   */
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
    this.changed.delete(cell.model.id);
    this.slot(cell, 'footer')?.querySelector(':scope > .mate-changed')?.remove();
    this.ranSince.add(cell.model.id);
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
    if ((m.cells || []).length || Object.keys(m.edits || {}).length) {
      this.undo(cell, true);
    }
    void this.ask(cell.model.sharedModel.getSource().trim(), { fromCell: cell, target: m.target });
  }

  // ---- the agent's words ---------------------------------------------------------

  /** A cell's request gets a request cell once the agent adds something below it. */
  private ensureRequest(t: Turn): void {
    if (t.promptId) {
      return;
    }
    const tc = t.target ? this.cellById(t.target) : null;
    const i = tc ? this.indexOf(tc.model.id) + 1 : this.nb.widgets.length;
    const p = this.insertCell(i, 'markdown', t.text, {
      role: 'prompt',
      agent: t.agent,
      turn: t.id,
      sent: t.text,
      target: t.target ?? undefined,
      cells: [],
      edits: {}
    });
    t.promptId = p.model.id;
    t.cursorId = p.model.id;
    const words = t.pending;
    t.pending = '';
    if (words.trim()) {
      this.addText(t, words);
      this.closeNote(t);
    }
    this.decorateAll();
  }

  private addText(t: Turn, text: string): void {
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
      c.model.sharedModel.setSource(t.noteText.trim());
      (c as MarkdownCell).rendered = true;
    }
  }

  private closeNote(t: Turn): void {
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

  // ---- tools ---------------------------------------------------------------------

  private async runTool(t: Turn, m: Msg): Promise<void> {
    let res: IToolResult;
    try {
      if (t.stopping) {
        res = { status: 'failed', note: 'Not run: the researcher stopped this turn.' };
      } else if (m.name === 'run_cell') {
        this.ensureRequest(t);
        res = await this.toolRunCell(t, m.args.code, m.risk || []);
      } else if (m.name === 'peek') {
        res = await this.toolPeek(t, m.args.code);
      } else if (m.name === 'edit_cell') {
        res = await this.toolEditCell(t, m.args.cell_id, m.args.code, m.args.run !== false, m.risk || []);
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

  private async toolRunCell(t: Turn, code: string, risks: any[]): Promise<IToolResult> {
    const cell = this.insertForTurn(t, 'code', code);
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
    t.executing = true;
    this.renderLive();
    let reply: KernelMessage.IExecuteReplyMsg | void = undefined;
    try {
      reply = await CodeCell.execute(cell, sc);
    } catch (e) {
      return { status: 'failed', note: `The run was cut off: ${e}`, outputs: cell.model.outputs.toJSON() };
    } finally {
      t.executing = false;
    }
    const outputs = cell.model.outputs.toJSON() as any[];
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
    if (cid === t.target && t.pending.trim()) {
      t.explanation = (t.explanation + ' ' + t.pending.trim()).trim();
      t.pending = '';
    }
    const before = cell.model.sharedModel.getSource();
    const mine = t.created.includes(cid);
    const needs = this.needsOk(risks);
    const review = (!mine && this.settings().askBefore.editMyCells !== false) || needs.length > 0;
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
      await cell.ready;
      if (cell.model.type === 'markdown') {
        (cell as MarkdownCell).rendered = false;
      }
      const inEditor = showDiff(cell, before);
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

  // ---- asking the researcher -----------------------------------------------------

  /** A one-line bar in the cell's header with a question and buttons. */
  private async decide(
    t: Turn,
    cell: Cell,
    where: 'header' | 'footer',
    bar: HTMLElement,
    yes: string,
    no: string
  ): Promise<IDecision> {
    await cell.ready;
    return new Promise(resolve => {
      const row = el('div', 'mate-bar-actions');
      const ok = el('button', 'mate-btn mate-btn-primary', yes);
      const skip = el('button', 'mate-btn', no);
      const reason = el('input', 'mate-reason');
      reason.placeholder = 'Why not? (optional, goes to the agent)';
      row.append(ok, skip, reason);
      bar.append(row);
      bar.setAttribute('data-lm-suppress-shortcuts', '');
      for (const ev of ['keydown', 'focusin', 'mousedown']) {
        bar.addEventListener(ev, e => e.stopPropagation());
      }
      const done = (d: IDecision) => {
        bar.remove();
        cell.removeClass('mate-waiting');
        t.approvals.delete(cancel);
        t.waiting = t.approvals.size > 0;
        this.renderLive();
        resolve(d);
      };
      const cancel = () => done({ ok: false, reason: 'the researcher stopped the turn' });
      t.approvals.add(cancel);
      t.waiting = true;
      cell.addClass('mate-waiting');
      ok.addEventListener('click', () => done({ ok: true, reason: '' }));
      skip.addEventListener('click', () => done({ ok: false, reason: reason.value.trim() }));
      reason.addEventListener('keydown', e => {
        if (e.key === 'Enter') {
          e.preventDefault();
          done({ ok: false, reason: reason.value.trim() });
        }
      });
      const host = this.slot(cell, where) ?? cell.node;
      if (where === 'header') {
        host.prepend(bar);
      } else {
        host.append(bar);
      }
      this.renderLive();
      this.scrollTo(cell);
    });
  }

  private approveRun(t: Turn, cell: Cell, risks: any[]): Promise<IDecision> {
    const bar = el('div', 'mate-bar mate-bar-wait');
    const why = risks.map(r => `${RISK[r.kind] || r.kind} (${r.detail})`).join('; ');
    bar.append(el('span', 'mate-bar-text', `Runs only with your OK: it ${why}. You can edit the code first.`));
    return this.decide(t, cell, 'footer', bar, 'Run', 'Skip');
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
    return this.decide(t, cell, 'header', bar, runs ? 'Accept and run' : 'Accept', 'Reject');
  }

  // ---- stop, finish, undo ------------------------------------------------------------

  stop(): void {
    const t = this.turn;
    if (!t || t.stopping) {
      return;
    }
    t.stopping = true;
    for (const cancel of [...t.approvals]) {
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
    for (const cancel of [...t.approvals]) {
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
    const refocus = !document.activeElement || document.activeElement === document.body;
    this.askLine.setRunning(false);
    const who = agentLabel(this.conn.agents, t.agent);
    if (m.status === 'error') {
      Notification.error(`${who} stopped: ${m.error}`, { autoClose: 12000 });
    } else if (m.note) {
      Notification.warning(`${who}: ${m.note}`, { autoClose: 8000 });
    } else if (m.status === 'ok' && !prompt && !t.changedTarget) {
      Notification.info(`${who} finished without changing anything.`, { autoClose: 4000 });
    }
    this.decorateAll();
    if (refocus && !t.target) {
      this.askLine.focusInput();
    }
    if (prompt && m.status === 'ok') {
      this.offerRename(meta(prompt).sent || '');
    }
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
    sm.transact(() => {
      for (const id of m.cells || []) {
        const i = this.indexOf(id);
        if (i >= 0) {
          sm.deleteCell(i);
        }
      }
    });
    for (const [id, before] of Object.entries(m.edits || {})) {
      const c = this.cellById(id);
      if (!c) {
        continue;
      }
      c.model.sharedModel.setSource(before);
      if (c.model.type === 'code') {
        // Its outputs came from the agent's version; put back the researcher's,
        // or clear them if this page no longer remembers what they were.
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
    setMeta(prompt, { cells: [], edits: {}, status: quiet ? m.status : 'undone' });
    this.decorateAll();
  }

  retry(prompt: Cell): void {
    if (this.turn) {
      return;
    }
    const m = meta(prompt);
    const text = m.sent || prompt.model.sharedModel.getSource().trim();
    this.undo(prompt, true);
    void this.ask(text, { fromCell: prompt, target: m.target });
  }

  // ---- how it looks --------------------------------------------------------------

  private scheduleDecorate(): void {
    if (this.decoratePending) {
      return;
    }
    this.decoratePending = true;
    requestAnimationFrame(() => {
      this.decoratePending = false;
      this.decorateAll();
    });
  }

  /**
   * The thread: a request and the cells its turn produced share a line in the
   * margin, which starts at the request's bead and ends at its last cell.
   */
  private decorateAll(): void {
    const ws = this.nb.widgets;
    ws.forEach((c, i) => this.decorate(c, i));
  }

  private decorate(cell: Cell, i: number): void {
    if (i < 0) {
      return;
    }
    const ws = this.nb.widgets;
    const m = meta(cell);
    const turn = m.role ? m.turn : undefined;
    const next = ws[i + 1] ? meta(ws[i + 1]) : null;
    const continues = !!turn && next?.role === 'agent' && next.turn === turn;
    const live = !!turn && this.turn?.id === turn;
    cell.toggleClass('mate-request', m.role === 'prompt');
    cell.toggleClass('mate-agent', m.role === 'agent');
    cell.toggleClass('mate-thread', !!m.role);
    cell.toggleClass('mate-thread-end', !!m.role && !continues);
    cell.toggleClass('mate-thread-live', live);
    cell.toggleClass('mate-target-live', !!this.turn && this.turn.target === cell.model.id && !this.turn.promptId);
    if (m.role === 'prompt') {
      this.renderRequest(cell);
    } else {
      this.slot(cell, 'footer')?.querySelector(':scope > .mate-meta')?.remove();
      this.slot(cell, 'footer')?.querySelector(':scope > .mate-steps')?.remove();
      for (const s of ['draft', 'working', 'waiting', 'stopping', 'ok', 'stopped', 'undone', 'error']) {
        cell.removeClass(`mate-state-${s}`);
      }
    }
    if (cell.model.type === 'code') {
      this.watchErrors(cell as CodeCell);
      this.updateFixBar(cell as CodeCell);
    }
  }

  /** Status text for the running turn: [what, elapsed]. */
  private liveStatus(t: Turn): [string, string] {
    const what = t.stopping
      ? 'Stopping'
      : t.waiting
        ? 'Waiting for your OK'
        : t.executing
          ? t.live.startsWith('Looking at') ? t.live : 'Running a cell'
          : t.live || 'Thinking';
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
    // The details show where the work is (the request, or the cell asked about).
    this.askLine.setRunning(
      true,
      t.promptId || !t.target ? `${who} is working on your request` : `${who} is working on the cell you asked about`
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
          bar?.remove(); // the question it's waiting on says enough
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
      const desc =
        state === 'error'
          ? `${who} stopped: ${m.error || 'an error'}`
          : state === 'stopped'
            ? 'Stopped.'
            : state === 'undone'
              ? 'Undone.'
              : `${m.model || who}, ${m.elapsed !== undefined ? secs(m.elapsed * 1000) : ''}${n ? `, ${n} cell${n > 1 ? 's' : ''}` : ''}`;
      line.append(el('span', 'mate-meta-text', desc));
      const activity = this.lastActivity.get(cell.model.id) ?? (m.warnings || []).map(w => ({ title: w, warn: true }));
      if (activity.length) {
        const warns = activity.filter(a => a.warn).length;
        button(
          `${activity.length} step${activity.length > 1 ? 's' : ''}${warns ? `, ${warns} to check` : ''}`,
          'What it looked at along the way',
          () => this.toggleSteps(cell, activity),
          warns ? 'mate-link mate-warn' : 'mate-link'
        );
      }
      if (!this.turn) {
        button('Retry', 'Undo this answer and ask again', () => this.retry(cell));
        if (n || Object.keys(m.edits || {}).length) {
          button('Undo', 'Remove the cells it added and restore cells it changed (variables it set stay in the kernel)', () =>
            this.undo(cell)
          );
        }
      }
    }
  }

  private toggleSteps(cell: Cell, activity: IActivity[]): void {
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

  private watchErrors(cell: CodeCell): void {
    if (this.watched.has(cell)) {
      return;
    }
    this.watched.add(cell);
    cell.model.outputs.changed.connect(() => this.updateFixBar(cell));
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
    fix.title = `${who} proposes a fix as a change to this cell, for you to accept`;
    fix.addEventListener('click', () => void this.ask('Fix the error in this cell.', { target: cell.model.id }));
    const ask = el('button', 'mate-link', 'Ask about it');
    ask.title = 'Ctrl/Cmd+K';
    ask.addEventListener('click', () => this.openInline(cell));
    bar.append(fix, ask);
    host.append(bar);
  }

  // ---- naming --------------------------------------------------------------------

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
  private inline: { line: AskLine; cellId: string } | null = null;
  private timer: number | null = null;
  private ranSince = new Set<string>();
  private restarted = false;
  private decoratePending = false;
  private renameOffered = false;
  private watched = new WeakSet<CodeCell>();
  private pendingReady = new WeakSet<Cell>();
  private batch: { count: number; prompts: { cell: Cell; active: boolean }[] } | null = null;
  private beforeEdit = new Map<string, { outputs: any[]; count: number | null }>();
  private changed = new Map<string, { before: string; snap?: { outputs: any[]; count: number | null } }>();
  private lastActivity = new Map<string, IActivity[]>();
  private unsubscribe: () => void;
}
