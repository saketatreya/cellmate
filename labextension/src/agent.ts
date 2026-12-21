/**
 * One notebook's agent: the composer, turns, and the notebook tools the agent
 * calls (run_cell, peek, edit_cell, read_notebook), executed on the live notebook
 * so cells and outputs behave exactly like the researcher's own.
 */
import { Cell, CodeCell, ICellModel, MarkdownCell } from '@jupyterlab/cells';
import { NotebookActions, NotebookPanel } from '@jupyterlab/notebook';
import { Kernel, KernelMessage } from '@jupyterlab/services';
import { UUID } from '@lumino/coreutils';
import { BoxLayout } from '@lumino/widgets';

import { Composer } from './composer';
import { Connection, Msg } from './connection';
import { lineDiff } from './diff';

export interface ISettings {
  agent: string;
  claudeModel: string;
  claudeEffort: string;
  agyModel: string;
  askBefore: Record<string, boolean>;
  suggestRename: boolean;
}

export const DEFAULT_SETTINGS: ISettings = {
  agent: 'claude',
  claudeModel: '',
  claudeEffort: '',
  agyModel: '',
  askBefore: { shell: true, delete: true, install: true, overwrite: true, editMyCells: true },
  suggestRename: true
};

const KEY = 'claude_cell';
const LABEL: Record<string, string> = { claude: 'Claude', agy: 'Antigravity' };
const RISK_LABEL: Record<string, string> = {
  shell: 'runs a shell command',
  delete: 'deletes or moves files',
  install: 'installs packages',
  overwrite: 'overwrites a file'
};

interface ICCMeta {
  role?: 'prompt' | 'agent';
  agent?: string;
  model?: string;
  turn?: string;
  sent?: string;
  status?: string;
  elapsed?: number;
  cells?: string[];
  edits?: Record<string, string>;
  note?: boolean;
  warnings?: string[];
  error?: string;
}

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

/** Python run silently (no history, no cell) to list the kernel's variables. */
const VARS_CODE = `
def __cc_vars():
    import types
    ns = get_ipython().user_ns
    hidden = {"In", "Out", "exit", "quit", "get_ipython", "open"}
    out = []
    for name, val in list(ns.items()):
        if name.startswith("_") or name in hidden or isinstance(val, (types.ModuleType, type)):
            continue
        if type(val).__name__ == "builtin_function_or_method":
            continue
        try:
            d = type(val).__name__
            shape = getattr(val, "shape", None)
            if shape is not None and not callable(shape):
                d += f" shape={tuple(shape)}"
            elif isinstance(val, (list, tuple, dict, set, str)):
                d += f" len={len(val)}"
            cols = getattr(val, "columns", None)
            if cols is not None and not callable(cols):
                names = [str(c) for c in list(cols)[:15]]
                d += f" columns={names}" + ("..." if len(cols) > 15 else "")
        except Exception:
            d = type(val).__name__
        out.append(f"- {name}: {d}")
        if len(out) >= 60:
            out.append("- ... (more not shown)")
            break
    print("\\n".join(out))
__cc_vars()
del __cc_vars
`;

const STOPWORDS = new Set(
  ('a an the of in on for to and or with me my show load please can you i this that is it ' +
    'from by at as be what how do does per vs into using use make let lets s our we some ' +
    'about all any just also then them its are was were will would could should ' +
    'plot plots chart graph read compute calculate get find which who why when where whether ' +
    'there here look check tell give help need want like sure ok analyze analyse explore quick ' +
    'quickly now again data file files csv tsv json parquet xlsx txt fastest most more best ' +
    'grows grow growing compare see figure out run fix error cell notebook new first').split(' ')
);

function meta(c: Cell | ICellModel): ICCMeta {
  const model = (c as Cell).model ?? (c as ICellModel);
  return (model.getMetadata(KEY) as ICCMeta) || {};
}

function setMeta(c: Cell, patch: Partial<ICCMeta>): void {
  const next: any = { ...meta(c), ...patch };
  for (const k of Object.keys(next)) {
    if (next[k] === undefined) {
      delete next[k];
    }
  }
  c.model.setMetadata(KEY, next);
}

function el<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  cls = '',
  text = ''
): HTMLElementTagNameMap[K] {
  const e = document.createElement(tag);
  if (cls) {
    e.className = cls;
  }
  if (text) {
    e.textContent = text;
  }
  return e;
}

function outputsText(outputs: any[]): string {
  const parts: string[] = [];
  for (const o of outputs) {
    if (o.output_type === 'stream') {
      parts.push(Array.isArray(o.text) ? o.text.join('') : o.text);
    } else if (o.output_type === 'error') {
      parts.push(`${o.ename}: ${o.evalue}`);
    } else if (o.data?.['image/png']) {
      parts.push('[figure]');
    } else if (o.data?.['text/plain']) {
      const t = o.data['text/plain'];
      parts.push(Array.isArray(t) ? t.join('') : t);
    }
  }
  const s = parts.join('\n').trim();
  return s.length > 3000 ? s.slice(0, 3000) + '\n…' : s;
}

function slugify(text: string): string {
  // data/sales_2025.csv -> sales 2025
  const plain = text
    .toLowerCase()
    .replace(/[\w./~-]*\/([\w-]+)\.\w+/g, ' $1 ')
    .replace(/([\w-]+)\.(csv|tsv|json|parquet|xlsx?|txt|pkl|npy|npz|h5|nc|zarr)\b/g, ' $1 ')
    .replace(/_/g, ' ');
  const words = (plain.match(/[a-z0-9]+/g) || []).filter(
    w => !STOPWORDS.has(w) && w.length > 1
  );
  return words.slice(0, 4).join('-');
}

class Turn {
  constructor(
    readonly id: string,
    readonly agent: string,
    readonly model: string,
    readonly promptId: string
  ) {
    this.cursorId = promptId;
  }
  cursorId: string;
  created: string[] = [];
  edits: Record<string, string> = {};
  noteId: string | null = null;
  noteText = '';
  noteTimer: number | null = null;
  activity: IActivity[] = [];
  started = Date.now();
  stopping = false;
  executing = false;
  waiting = false;
  approvals = new Set<() => void>();
  tools: Promise<void> = Promise.resolve();
}

export class NotebookAgent {
  readonly nbid = UUID.uuid4();
  readonly composer: Composer;

  constructor(
    readonly panel: NotebookPanel,
    private conn: Connection,
    private settings: () => ISettings
  ) {
    this.composer = new Composer({
      send: (text, attached) => void this.ask(text, attached),
      stop: () => this.stop(),
      agentChanged: (agent, model) => this.agentChanged(agent, model),
      focusNotebook: () => this.panel.content.activate()
    });
    const layout = panel.layout as BoxLayout;
    layout.addWidget(this.composer);
    BoxLayout.setStretch(this.composer, 0);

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
      this.panel.content.model?.cells.changed.connect(() => this.scheduleDecorate());
      this.decorateAll();
      this.setupComposer();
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

  private insertCell(index: number, type: 'code' | 'markdown', source: string, m: ICCMeta): Cell {
    const sm = this.nb.model!.sharedModel;
    sm.insertCell(index, { cell_type: type, source, metadata: { [KEY]: m } as any });
    const cell = this.nb.widgets[index];
    if (type === 'markdown') {
      (cell as MarkdownCell).rendered = true;
    }
    this.decorate(cell);
    return cell;
  }

  /** Insert below the turn's last cell, and make it the turn's last cell. */
  private insertForTurn(t: Turn, type: 'code' | 'markdown', source: string, extra: ICCMeta = {}): Cell {
    let i = this.indexOf(t.cursorId);
    i = i < 0 ? this.nb.widgets.length : i + 1;
    const cell = this.insertCell(i, type, source, {
      role: 'agent',
      agent: t.agent,
      turn: t.id,
      ...extra
    });
    t.cursorId = cell.model.id;
    t.created.push(cell.model.id);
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

  /** The cell's (empty by default) header or footer widget node, once the cell is rendered. */
  private slot(cell: Cell, which: 'header' | 'footer'): HTMLElement | null {
    const host = cell.node.querySelector(
      `:scope > ${which === 'header' ? '.jp-CellHeader' : '.jp-CellFooter'}`
    ) as HTMLElement | null;
    if (!host && !cell.isDisposed && !this.pendingReady.has(cell)) {
      this.pendingReady.add(cell);
      void cell.ready.then(() => {
        this.pendingReady.delete(cell);
        if (!cell.isDisposed) {
          this.decorate(cell);
        }
      });
    }
    return host;
  }

  private scrollTo(cell: Cell): void {
    requestAnimationFrame(() => cell.node.scrollIntoView({ block: 'nearest', behavior: 'smooth' }));
  }

  // ---- server ------------------------------------------------------------------

  private attachToServer(): void {
    this.conn.send({
      type: 'attach',
      nb: this.nbid,
      path: this.panel.context.path,
      sessions: this.nbMeta().sessions || {}
    });
    if (this.composer.agent === 'agy') {
      this.conn.send({ type: 'warm', nb: this.nbid, agent: 'agy' });
    }
  }

  private setupComposer(): void {
    const s = this.settings();
    const m = this.nbMeta();
    const agent = m.agent || s.agent;
    const model = (m.models || {})[agent] ?? (agent === 'agy' ? s.agyModel : s.claudeModel);
    this.composer.setAgents(this.conn.agents, agent, model || '');
  }

  private agentChanged(agent: string, model: string): void {
    const models = { ...(this.nbMeta().models || {}), [agent]: model };
    this.setNbMeta({ agent, models });
    if (agent === 'agy') {
      this.conn.send({ type: 'warm', nb: this.nbid, agent });
    }
  }

  private onMessage(m: Msg): void {
    const t = this.turn;
    switch (m.type) {
      case 'hello':
        this.composer.setStatus('');
        this.setupComposer();
        this.attachToServer();
        return;
      case 'agents':
        this.composer.setAgents(this.conn.agents, this.composer.agent, this.composer.model);
        return;
      case 'disconnected':
        if (t) {
          this.finish({ type: 'done', turn: t.id, status: 'error', error: 'lost the connection to the notebook server' });
        }
        this.composer.setStatus('Reconnecting to the notebook server…', 'warn');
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
        this.composer.setStatus(m.text, 'warn');
        if (t) {
          t.activity.push({ title: m.text, warn: true });
          this.renderHeaderFor(t);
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
        this.renderHeaderFor(t);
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

  /** Start a turn. With fromCell, that (prompt) cell is the request. */
  async ask(text: string, attached: string[] = [], opts: { fromCell?: Cell; after?: string } = {}): Promise<boolean> {
    if (this.turn) {
      this.composer.setStatus('Still working on the last request. Stop it first.', 'warn');
      return false;
    }
    if (!this.conn.connected) {
      this.composer.setStatus('Not connected to the notebook server; retrying…', 'error');
      return false;
    }
    if (!this.nb.model) {
      return false;
    }
    const agent = this.composer.agent;
    const model = this.composer.model;
    const tid = UUID.uuid4().slice(0, 8);
    const base: ICCMeta = {
      role: 'prompt',
      agent,
      model: model || undefined,
      turn: tid,
      sent: text,
      status: undefined,
      elapsed: undefined,
      cells: [],
      edits: {},
      warnings: [],
      error: undefined
    };
    let prompt: Cell;
    if (opts.fromCell) {
      prompt = opts.fromCell;
      setMeta(prompt, base);
      (prompt as MarkdownCell).rendered = true;
    } else {
      const after = opts.after ?? (attached.length === 1 ? attached[0] : undefined);
      let i = after !== undefined ? this.indexOf(after) : -1;
      i = i >= 0 ? i + 1 : this.nb.widgets.length;
      prompt = this.insertCell(i, 'markdown', text, base);
      this.removeEmptyCellsBefore(prompt);
    }
    const t = new Turn(tid, agent, model, prompt.model.id);
    this.turn = t;
    this.composer.setRunning(true);
    this.composer.sent();
    this.composer.setStatus('');
    this.decorate(prompt);
    this.timer = window.setInterval(() => this.renderHeaderFor(t), 1000);
    this.scrollTo(prompt);
    let context: any = {};
    try {
      context = await this.gatherContext(attached);
    } catch (e) {
      console.warn('claude-cell: context', e);
    }
    this.ranSince.clear();
    this.restarted = false;
    const effort = agent === 'claude' ? this.settings().claudeEffort : '';
    const ok = this.conn.send({ type: 'prompt', nb: this.nbid, turn: tid, agent, model, effort, text, context });
    if (!ok) {
      this.finish({ type: 'done', turn: tid, status: 'error', error: 'not connected to the notebook server' });
    }
    return ok;
  }

  /** The empty code cells a new notebook (or Shift+Enter) leaves just above the request. */
  private removeEmptyCellsBefore(prompt: Cell): void {
    const sm = this.nb.model!.sharedModel;
    let i = this.indexOf(prompt.model.id) - 1;
    while (i >= 0) {
      const c = this.nb.widgets[i];
      const empty =
        c.model.type === 'code' &&
        !c.model.sharedModel.getSource().trim() &&
        (c as CodeCell).model.outputs.length === 0 &&
        !meta(c).role;
      if (!empty) {
        break;
      }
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

  /**
   * Cells run in one go (Run All, a multi-cell selection) are scheduled or, for
   * markdown, executed synchronously in one tick. Count them, so a request cell
   * is sent only when it was run on its own (Shift+Enter on it), and never by
   * Run All.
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
    this.ranSince.add(cell.model.id);
  }

  private flushBatch(b: { count: number; prompts: { cell: Cell; active: boolean }[] }): void {
    if (!b.prompts.length) {
      return;
    }
    const only = b.prompts[0];
    if (b.count > 1 || b.prompts.length > 1 || !only.active || only.cell.isDisposed) {
      this.composer.setStatus(
        'Requests are only sent one at a time: press Shift+Enter on the request cell itself.',
        'warn'
      );
      return;
    }
    const cell = only.cell;
    const m = meta(cell);
    if (this.turn) {
      this.composer.setStatus('Still working on the last request. Stop it first.', 'warn');
      return;
    }
    if ((m.cells || []).length || Object.keys(m.edits || {}).length) {
      this.undo(cell, true);
    }
    void this.ask(cell.model.sharedModel.getSource().trim(), [], { fromCell: cell });
  }

  /** Ctrl+K: ask about the active cell. */
  askAboutActiveCell(): void {
    const c = this.nb.activeCell;
    if (c) {
      this.composer.attach(c.model.id, this.cellLabel(c));
    }
    this.composer.focusInput();
  }

  /** P: turn the active cell into a request. */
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
    setMeta(c, { role: 'prompt', agent: this.composer.agent, model: this.composer.model || undefined });
    (c as MarkdownCell).rendered = false;
    this.decorate(c);
    this.nb.mode = 'edit';
  }

  private cellLabel(c: Cell): string {
    const n = c.model.type === 'code' ? (c as CodeCell).model.executionCount : null;
    return n ? `cell [${n}]` : `cell ${this.indexOf(c.model.id) + 1}`;
  }

  focusComposer(): void {
    this.composer.focusInput();
  }

  // ---- streaming notes -------------------------------------------------------------

  private addText(t: Turn, text: string): void {
    t.noteText += text;
    if (!t.noteId && !t.noteText.trim()) {
      return;
    }
    if (!t.noteId) {
      const cell = this.insertForTurn(t, 'markdown', t.noteText.trimStart(), { note: true });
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
          t.cursorId = t.created.length ? t.created[t.created.length - 1] : t.promptId;
        }
      }
    }
    t.noteId = null;
    t.noteText = '';
  }

  // ---- tools -------------------------------------------------------------------------

  private async runTool(t: Turn, m: Msg): Promise<void> {
    let res: IToolResult;
    try {
      if (t.stopping) {
        res = { status: 'failed', note: 'Not run: the researcher stopped this turn.' };
      } else if (m.name === 'run_cell') {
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
      console.error('claude-cell tool', e);
      res = { status: 'failed', note: `The notebook couldn't do that: ${e}` };
    }
    this.conn.send({ type: 'tool_result', nb: this.nbid, call: m.call, ...res });
    this.renderHeaderFor(t);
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
      const d = await this.approve(t, cell, needs);
      if (!d.ok) {
        const i = this.indexOf(cid);
        if (i >= 0) {
          this.nb.model!.sharedModel.deleteCell(i);
        }
        t.created = t.created.filter(id => id !== cid);
        t.cursorId = t.created.length ? t.created[t.created.length - 1] : t.promptId;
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
    this.renderHeaderFor(t);
    let reply: KernelMessage.IExecuteReplyMsg | void = undefined;
    try {
      reply = await CodeCell.execute(cell, sc);
    } catch (e) {
      // e.g. the kernel restarted mid-run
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
      return { status: 'failed', note: `The peek was cut off: ${e}`, outputs };
    } finally {
      t.executing = false;
    }
    const first = code.trim().split('\n')[0];
    t.activity.push({ title: `looked at ${first.length > 60 ? first.slice(0, 59) + '…' : first}`, code, output: outputsText(outputs) });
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
    const before = cell.model.sharedModel.getSource();
    const mine = t.created.includes(cid);
    const needs = this.needsOk(risks);
    if ((!mine && this.settings().askBefore.editMyCells !== false) || needs.length) {
      const d = await this.approveEdit(t, cell, before, code, needs, mine);
      if (!d.ok) {
        return { status: 'declined', note: d.reason || 'they rejected the edit' };
      }
    }
    if (!mine && !(cid in t.edits)) {
      t.edits[cid] = before;
      if (cell.model.type === 'code') {
        const cm = (cell as CodeCell).model;
        this.beforeEdit.set(`${t.id}:${cid}`, { outputs: cm.outputs.toJSON(), count: cm.executionCount });
      }
    }
    cell.model.sharedModel.setSource(code);
    if (cell.model.type === 'markdown') {
      (cell as MarkdownCell).rendered = true;
    }
    if (!run || cell.model.type !== 'code') {
      return { status: 'ok', cell_id: cid, not_run: true };
    }
    this.scrollTo(cell);
    const r = await this.execute(t, cell as CodeCell);
    return { ...r, cell_id: cid };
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

  // ---- approvals ---------------------------------------------------------------------

  private waitFor(t: Turn, cell: Cell, banner: HTMLElement, onDecide: (ok: boolean, reason: string) => void): Promise<{ ok: boolean; reason: string }> {
    return new Promise(resolve => {
      const done = (ok: boolean, reason: string) => {
        banner.remove();
        t.approvals.delete(cancel);
        t.waiting = t.approvals.size > 0;
        this.renderHeaderFor(t);
        this.composer.setStatus('');
        onDecide(ok, reason);
        resolve({ ok, reason });
      };
      const cancel = () => done(false, 'the researcher stopped the turn');
      t.approvals.add(cancel);
      t.waiting = true;
      this.renderHeaderFor(t);
      this.composer.setStatus(`${LABEL[t.agent] || 'The agent'} is waiting for your OK on a cell.`, 'warn');
      (this.slot(cell, 'footer') ?? cell.node).appendChild(banner);
      this.scrollTo(cell);
      const reason = banner.querySelector('input') as HTMLInputElement;
      banner.querySelector('.cc-yes')!.addEventListener('click', () => done(true, ''));
      banner.querySelector('.cc-no')!.addEventListener('click', () => done(false, reason.value.trim()));
      reason.addEventListener('keydown', e => {
        if (e.key === 'Enter') {
          e.preventDefault();
          done(false, reason.value.trim());
        }
        e.stopPropagation();
      });
    });
  }

  private banner(why: string, yes: string, no: string): HTMLElement {
    const b = el('div', 'cc-approval');
    b.append(el('div', 'cc-approval-why', why));
    const row = el('div', 'cc-approval-row');
    const ok = el('button', 'cc-yes', yes);
    const skip = el('button', 'cc-no', no);
    const reason = el('input', 'cc-reason');
    reason.placeholder = 'optional: tell it why not, or what to do instead';
    row.append(ok, skip, reason);
    b.append(row);
    return b;
  }

  private approve(t: Turn, cell: Cell, risks: any[]) {
    const why = risks.map(r => `${RISK_LABEL[r.kind] || r.kind}: ${r.detail}`).join('\n');
    const b = this.banner(`Needs your OK before it runs — ${why}\nYou can edit the code above first.`, 'Run', 'Skip');
    return this.waitFor(t, cell, b, () => undefined);
  }

  private approveEdit(t: Turn, cell: Cell, before: string, after: string, risks: any[], mine: boolean) {
    const who = LABEL[t.agent] || 'The agent';
    let why = mine ? `${who} wants to change this cell` : `${who} wants to change your cell`;
    if (risks.length) {
      why += ' — ' + risks.map(r => `${RISK_LABEL[r.kind] || r.kind}: ${r.detail}`).join('; ');
    }
    const b = this.banner(why, 'Accept', 'Reject');
    const pre = el('pre', 'cc-diff');
    for (const line of lineDiff(before, after)) {
      const span = el('span', line.op === '+' ? 'cc-add' : line.op === '-' ? 'cc-del' : 'cc-same', `${line.op} ${line.text}\n`);
      pre.append(span);
    }
    b.insertBefore(pre, b.lastChild);
    return this.waitFor(t, cell, b, () => undefined);
  }

  // ---- stop / finish / undo ----------------------------------------------------------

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
    this.renderHeaderFor(t);
    window.setTimeout(() => {
      if (this.turn === t) {
        this.finish({ type: 'done', turn: t.id, status: 'stopped' });
      }
    }, 20000);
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
    this.turn = null;
    if (this.timer !== null) {
      window.clearInterval(this.timer);
      this.timer = null;
    }
    const prompt = this.cellById(t.promptId);
    const elapsed = m.elapsed ?? Math.round((Date.now() - t.started) / 100) / 10;
    if (prompt) {
      setMeta(prompt, {
        status: m.status,
        elapsed,
        model: m.model || t.model || undefined,
        cells: t.created.filter(id => this.indexOf(id) >= 0),
        edits: t.edits,
        warnings: t.activity.filter(a => a.warn).map(a => a.title),
        error: m.status === 'error' ? String(m.error || 'unknown error') : undefined
      });
      this.lastActivity.set(t.promptId, t.activity);
    }
    this.composer.setRunning(false);
    const who = LABEL[t.agent] || 'The agent';
    if (m.status === 'error') {
      this.composer.setStatus(`${who} stopped with an error: ${m.error}`, 'error');
    } else if (m.note) {
      this.composer.setStatus(`${who}: ${m.note}`, 'warn');
    } else if (m.status !== 'stopped') {
      this.composer.setStatus('');
    }
    this.decorateAll();
    if (prompt && m.status === 'ok') {
      this.offerRename(meta(prompt).sent || '');
    }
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
    this.decorate(prompt);
  }

  retry(prompt: Cell): void {
    if (this.turn) {
      return;
    }
    const text = meta(prompt).sent || prompt.model.sharedModel.getSource().trim();
    this.undo(prompt, true);
    void this.ask(text, [], { fromCell: prompt });
  }

  // ---- decoration --------------------------------------------------------------------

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

  private decorateAll(): void {
    for (const c of this.nb.widgets) {
      this.decorate(c);
    }
  }

  private decorate(cell: Cell): void {
    const m = meta(cell);
    cell.toggleClass('cc-prompt', m.role === 'prompt');
    cell.toggleClass('cc-agent', m.role === 'agent');
    cell.toggleClass('cc-note', m.role === 'agent' && !!m.note);
    for (const a of Object.keys(LABEL)) {
      cell.toggleClass(`cc-by-${a}`, !!m.role && (m.agent || 'claude') === a);
    }
    if (m.role === 'prompt') {
      this.renderHeader(cell);
    } else {
      const header = this.slot(cell, 'header');
      header?.querySelector(':scope > .cc-head')?.remove();
      header?.querySelector(':scope > .cc-activity')?.remove();
    }
    let label = cell.node.querySelector(':scope > .cc-label');
    if (m.role === 'agent') {
      if (!label) {
        label = el('div', 'cc-label');
        cell.node.appendChild(label);
      }
      label.textContent = LABEL[m.agent || 'claude'] || m.agent || '';
    } else {
      label?.remove();
    }
    if (cell.model.type === 'code' && m.role !== 'prompt') {
      this.watchErrors(cell as CodeCell);
      this.updateFixBar(cell as CodeCell);
    }
  }

  private renderHeaderFor(t: Turn): void {
    const c = this.cellById(t.promptId);
    if (c) {
      this.renderHeader(c);
    }
  }

  private renderHeader(cell: Cell): void {
    const host = this.slot(cell, 'header');
    if (!host) {
      return;
    }
    let head = host.querySelector(':scope > .cc-head') as HTMLDivElement | null;
    let list = host.querySelector(':scope > .cc-activity') as HTMLDivElement | null;
    if (!head) {
      head = el('div', 'cc-head');
      list = el('div', 'cc-activity cc-hidden');
      host.append(head, list);
    }
    const m = meta(cell);
    const t = this.turn && this.turn.promptId === cell.model.id ? this.turn : null;
    head.textContent = '';
    const who = el('span', 'cc-who', `→ ${LABEL[m.agent || 'claude'] || m.agent}`);
    head.append(who);
    if (m.model) {
      head.append(el('span', 'cc-model', m.model));
    }
    let state = '';
    let cls = '';
    if (t) {
      const secs = Math.round((Date.now() - t.started) / 1000);
      state = t.stopping ? 'stopping…' : t.waiting ? 'waiting for your OK' : t.executing ? `running a cell… ${secs}s` : `working… ${secs}s`;
      cls = t.waiting ? 'cc-warn' : 'cc-busy';
    } else if (m.sent === undefined) {
      state = 'not sent — Shift+Enter to send';
    } else if (m.status === 'ok') {
      const n = (m.cells || []).length;
      state = `${m.elapsed ?? '?'}s${n ? ` · ${n} cell${n > 1 ? 's' : ''}` : ''}`;
    } else if (m.status === 'stopped') {
      state = 'stopped';
    } else if (m.status === 'undone') {
      state = 'undone';
    } else if (m.status === 'error') {
      state = `error: ${m.error || ''}`;
      cls = 'cc-error';
    }
    head.append(el('span', `cc-state ${cls}`, state));
    head.append(el('span', 'cc-spacer'));

    const activity: IActivity[] = t ? t.activity : this.lastActivity.get(cell.model.id) || (m.warnings || []).map(w => ({ title: w, warn: true }));
    if (activity.length && list) {
      const warns = activity.filter(a => a.warn).length;
      const btn = el('button', `cc-btn cc-toggle${warns ? ' cc-warn' : ''}`, `${warns ? '⚠ ' : ''}${activity.length} step${activity.length > 1 ? 's' : ''}`);
      btn.title = 'What it looked at along the way';
      const l = list;
      btn.addEventListener('click', () => l.classList.toggle('cc-hidden'));
      head.append(btn);
      this.renderActivity(list, activity);
    } else if (list) {
      list.classList.add('cc-hidden');
      list.textContent = '';
    }

    const button = (text: string, title: string, fn: () => void) => {
      const b = el('button', 'cc-btn', text);
      b.title = title;
      b.addEventListener('click', e => {
        e.stopPropagation();
        fn();
      });
      head!.append(b);
    };
    if (t) {
      button('Stop', 'Stop the agent (and interrupt its running cell)', () => this.stop());
    } else if (m.sent === undefined) {
      button('Send', 'Send this request', () => {
        const src = cell.model.sharedModel.getSource().trim();
        if (src) {
          void this.ask(src, [], { fromCell: cell });
        }
      });
    } else if (!this.turn) {
      button('Retry', 'Undo this answer and ask again', () => this.retry(cell));
      if ((m.cells || []).length || Object.keys(m.edits || {}).length) {
        button('Undo', "Remove the cells it added and restore cells it edited (variables it set stay in the kernel)", () => this.undo(cell));
      }
    }
  }

  private renderActivity(list: HTMLElement, activity: IActivity[]): void {
    list.textContent = '';
    for (const a of activity) {
      if (a.code !== undefined) {
        const d = el('details', 'cc-peek');
        d.append(el('summary', '', a.title));
        d.append(el('pre', 'cc-peek-code', a.code));
        if (a.output) {
          d.append(el('pre', 'cc-peek-out', a.output));
        }
        list.append(d);
      } else {
        list.append(el('div', a.warn ? 'cc-step cc-warn' : 'cc-step', `${a.warn ? '⚠ ' : ''}${a.title}`));
      }
    }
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
    const inTurn = this.turn && meta(cell).turn === this.turn.id;
    const footer = this.slot(cell, 'footer');
    if (!footer) {
      return;
    }
    let bar = footer.querySelector(':scope > .cc-fixbar');
    if (!err || inTurn) {
      bar?.remove();
      return;
    }
    if (bar) {
      return;
    }
    bar = el('div', 'cc-fixbar');
    const fix = el('button', 'cc-btn cc-fix', `Fix with ${this.composer.agentLabel}`);
    fix.title = 'Ask the agent to fix this error (it shows you its edit first)';
    fix.addEventListener('click', () => {
      void this.ask('Fix the error in this cell.', [cell.model.id], { after: cell.model.id });
    });
    const askBtn = el('button', 'cc-btn', 'Ask about it…');
    askBtn.addEventListener('click', () => {
      this.composer.attach(cell.model.id, this.cellLabel(cell));
      this.composer.focusInput();
    });
    bar.append(fix, askBtn);
    footer.appendChild(bar);
  }

  // ---- naming ------------------------------------------------------------------------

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
    const wrap = el('div', 'cc-rename');
    wrap.append(el('span', '', 'Name this notebook:'));
    const input = el('input', 'cc-rename-input');
    input.value = `${m[1]}-${slug}`;
    const go = el('button', 'cc-btn cc-primary', 'Rename');
    const no = el('button', 'cc-btn', '×');
    no.title = "Keep the date as its name";
    const rename = async () => {
      const name = input.value.trim().replace(/\.ipynb$/, '');
      if (!name) {
        return;
      }
      try {
        await this.panel.context.rename(`${name}.ipynb`);
        this.composer.showBar(null);
      } catch (e) {
        this.composer.setStatus(`Couldn't rename: ${e}`, 'error');
      }
    };
    go.addEventListener('click', () => void rename());
    input.addEventListener('keydown', e => {
      e.stopPropagation();
      if (e.key === 'Enter') {
        void rename();
      }
    });
    no.addEventListener('click', () => {
      this.setNbMeta({ rename_dismissed: true });
      this.composer.showBar(null);
    });
    wrap.append(input, el('span', 'cc-dim', '.ipynb'), go, no);
    this.composer.showBar(wrap);
  }

  private dispose(): void {
    if (this.turn) {
      this.stop();
    }
    this.conn.send({ type: 'detach', nb: this.nbid });
    this.unsubscribe();
    NotebookActions.executed.disconnect(this.onExecuted, this);
    NotebookActions.executionScheduled.disconnect(this.onScheduled, this);
    if (this.timer !== null) {
      window.clearInterval(this.timer);
    }
  }

  private turn: Turn | null = null;
  private timer: number | null = null;
  private ranSince = new Set<string>();
  private restarted = false;
  private decoratePending = false;
  private renameOffered = false;
  private watched = new WeakSet<CodeCell>();
  private pendingReady = new WeakSet<Cell>();
  private batch: { count: number; prompts: { cell: Cell; active: boolean }[] } | null = null;
  private beforeEdit = new Map<string, { outputs: any[]; count: number | null }>();
  private lastActivity = new Map<string, IActivity[]>();
  private unsubscribe: () => void;
}
