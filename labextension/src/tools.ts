/**
 * Runs the agent's notebook tools against the live notebook and kernel, with approvals.
 *
 * Part of one notebook's NotebookAgent (agent.ts), which owns the shared state.
 */
import { Cell, CodeCell, MarkdownCell } from '@jupyterlab/cells';
import { Kernel, KernelMessage } from '@jupyterlab/services';

import { agentLabel } from './catalog';
import { Msg } from './connection';
import { lineDiff } from './diff';
import { hideDiff, showDiff } from './mergediff';
import {
  ICCMeta,
  IDeletedCell,
  defangRemoteImages,
  el,
  extractPythonSignatures,
  meta,
  outputsText,
  parseVarsOutput,
  setMeta
} from './util';
import { RISK, IToolResult, IDecision, Turn } from './turn';
import { IPlan, planBody } from './plan';
import type { NotebookAgent } from './agent';

export class ToolRunner {
  constructor(private readonly agent: NotebookAgent) {}

  async runReadOnlyChatTool(m: Msg): Promise<void> {
    let res: IToolResult;
    try {
      if (m.name === 'read_notebook') {
        res = this.toolRead(m.args?.cell_ids, m.args?.include_outputs !== false);
      } else if (m.name === 'peek') {
        const sc = this.agent.panel.sessionContext;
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
    this.agent.conn.send({ type: 'tool_result', nb: this.agent.nbid, call: m.call, ...res });
  }

  async runTool(t: Turn, m: Msg): Promise<void> {
    let res: IToolResult;
    try {
      if (t.stopping) {
        res = { status: 'failed', note: 'Not run: the researcher stopped this turn.' };
      } else if (m.name === 'run_cell') {
        this.agent.ensureRequest(t);
        res = await this.toolRunCell(t, m.args.code, m.risk || [], !!m.args.helper);
      } else if (m.name === 'approve_module') {
        this.agent.ensureRequest(t);
        res = await this.agent.pyModules.toolApproveModule(t, m.args);
      } else if (m.name === 'peek') {
        res = await this.toolPeek(t, m.args.code);
      } else if (m.name === 'edit_cell') {
        res = await this.toolEditCell(t, m.args.cell_id, m.args.code, m.args.run !== false, m.risk || []);
      } else if (m.name === 'insert_markdown') {
        this.agent.ensureRequest(t);
        res = this.toolInsertMarkdown(t, m.args.markdown, m.args.after_cell_id);
      } else if (m.name === 'delete_cell') {
        res = await this.toolDeleteCell(t, m.args.cell_id);
      } else if (m.name === 'move_cell') {
        this.agent.ensureRequest(t);
        res = this.toolMoveCell(t, m.args.cell_id, m.args.after_cell_id);
      } else if (m.name === 'finding_evidence') {
        res = { status: 'ok', ...this.agent.projectMemory.evidenceFor((m.args.cell_ids || []).map(String)) };
      } else if (m.name === 'propose_plan') {
        res = await this.toolProposePlan(t, m.args);
      } else if (m.name === 'resolve_prediction') {
        res = this.toolResolvePrediction(t, m.args);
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
    this.agent.conn.send({ type: 'tool_result', nb: this.agent.nbid, call: m.call, ...res });
    this.agent.decor.renderLive();
  }

  private async toolProposePlan(t: Turn, args: any): Promise<IToolResult> {
    this.agent.ensureRequest(t);
    const host = t.promptId ? this.agent.cellById(t.promptId) : null;
    if (!host) {
      return { status: 'failed', note: 'There is no request cell to show the plan on.' };
    }
    const opt = (v: any) => (typeof v === 'string' && v.trim() ? v.trim() : undefined);
    const plan: IPlan = {
      goal: opt(args.goal),
      steps: (args.steps || []).map((s: any) => String(s).trim()).filter(Boolean),
      estimate: opt(args.estimate),
      prediction: String(args.prediction || '').trim(),
      status: 'approved'
    };
    const who = agentLabel(this.agent.conn.agents, t.agent);
    const bar = el('div', 'mate-bar mate-bar-plan');
    bar.append(planBody(plan, `${who} proposes a plan`));
    const d = await this.decide(
      t,
      host,
      'footer',
      bar,
      'Go',
      'Change',
      'Waiting for you to approve the plan',
      'Notes, or what should change (goes to the agent)'
    );
    setMeta(host, { plan: d.ok ? plan : { ...plan, status: 'changed', feedback: d.reason || undefined } });
    this.agent.decor.scheduleDecorate();
    return d.ok ? { status: 'ok', note: d.reason } : { status: 'declined', note: d.reason };
  }

  private toolResolvePrediction(t: Turn, args: any): IToolResult {
    const host = t.promptId ? this.agent.cellById(t.promptId) : null;
    const plan = host ? meta(host).plan : undefined;
    if (!host || !plan || plan.status !== 'approved') {
      return { status: 'failed', note: 'There is no approved plan in this turn to resolve; call propose_plan first.' };
    }
    setMeta(host, { plan: { ...plan, verdict: { outcome: args.outcome, evidence: String(args.evidence || '').trim() } } });
    this.agent.decor.scheduleDecorate();
    return { status: 'ok' };
  }

  private needsOk(risks: any[]): any[] {
    const ask = this.agent.settings().askBefore || {};
    return risks.filter(r => ask[r.kind] !== false);
  }

  private async toolRunCell(t: Turn, code: string, risks: any[], helperFlag = false): Promise<IToolResult> {
    const sigInfo = extractPythonSignatures(code);
    const isHelper = helperFlag || (sigInfo.isPureDefinitions && sigInfo.lines >= 22);
    const extraMeta: ICCMeta = isHelper ? { helper: true, helper_folded: true } : {};
    const cell = this.agent.insertForTurn(t, 'code', code, extraMeta);
    const cid = cell.model.id;
    this.agent.scrollTo(cell);
    const needs = this.needsOk(risks);
    if (needs.length) {
      const d = await this.approveRun(t, cell, needs);
      if (!d.ok) {
        const i = this.agent.indexOf(cid);
        if (i >= 0) {
          this.agent.nb.model!.sharedModel.deleteCell(i);
        }
        t.created = t.created.filter(id => id !== cid);
        t.cursorId = t.created.length ? t.created[t.created.length - 1] : t.promptId ?? t.target ?? '';
        return { status: 'declined', note: d.reason };
      }
    }
    const live = this.agent.cellById(cid);
    if (!live) {
      t.created = t.created.filter(id => id !== cid);
      return { status: 'declined', note: 'the researcher deleted the cell' };
    }
    const now = live.model.sharedModel.getSource();
    const r = await this.execute(t, live as CodeCell);
    return { ...r, cell_id: cid, edited: now !== code ? now : undefined };
  }

  private async execute(t: Turn, cell: CodeCell): Promise<IToolResult> {
    const sc = this.agent.panel.sessionContext;
    await sc.ready;
    if (!sc.session?.kernel) {
      return { status: 'failed', note: 'This notebook has no kernel running, so nothing can run. Ask the researcher to start one.' };
    }
    this.agent.kernelState.startCellTiming(cell.model.id);
    this.agent.decor.renderLive();
    const unwatch = this.watchStart(t, sc.session.kernel, () => cell.outputArea.future?.msg.header.msg_id);
    let reply: KernelMessage.IExecuteReplyMsg | void = undefined;
    try {
      reply = await CodeCell.execute(cell, sc);
    } catch (e) {
      return { status: 'failed', note: `The run was cut off: ${e}`, outputs: cell.model.outputs.toJSON() };
    } finally {
      unwatch();
      this.agent.varsCachedAt = 0;
      this.agent.inspectCache.clear();
      void this.agent.kernelState.finishCellTiming(cell, false);
      this.agent.kernelState.scheduleVarsRefresh();
    }
    const outputs = cell.model.outputs.toJSON() as any[];
    if (cell.model.id) {
      this.agent.executedSource.set(cell.model.id, cell.model.sharedModel.getSource().trim());
      this.agent.cellExecutedAt.set(cell.model.id, Date.now() / 1000);
      this.agent.staleModuleCells.delete(cell.model.id);
    }
    this.agent.staleCells.delete(cell.model.id);
    this.agent.pyModules.syncCellImportDeps();
    this.agent.flow.ran(cell);
    this.agent.projectMemory.check();
    const interrupted = outputs.some(o => o.output_type === 'error' && o.ename === 'KeyboardInterrupt');
    const ok = reply && (reply.content as any).status === 'ok';
    return { status: interrupted ? 'interrupted' : ok ? 'ok' : 'error', outputs };
  }

  /**
   * `t.executing` goes true only once the kernel actually starts the agent's request, not
   * while it is queued behind the researcher's own running cell: Stop interrupts the kernel
   * when it is set, and must never cut off their work. Stopped while queued, the agent's
   * code is interrupted the moment it starts. Returns the clean-up.
   */
  private watchStart(t: Turn, kernel: Kernel.IKernelConnection, msgId: () => string | undefined): () => void {
    const onMsg = (_: unknown, msg: KernelMessage.IIOPubMessage) => {
      const id = msgId();
      if (msg.header.msg_type !== 'execute_input' || !id || (msg.parent_header as any)?.msg_id !== id) {
        return;
      }
      t.executing = true;
      if (t.stopping) {
        void kernel.interrupt();
      }
    };
    kernel.iopubMessage.connect(onMsg);
    return () => {
      kernel.iopubMessage.disconnect(onMsg);
      t.executing = false;
    };
  }

  private async toolPeek(t: Turn, code: string): Promise<IToolResult> {
    const sc = this.agent.panel.sessionContext;
    await sc.ready;
    const k = sc.session?.kernel;
    if (!k) {
      return { status: 'failed', note: 'This notebook has no kernel running.' };
    }
    const first = code.trim().split('\n')[0];
    const short = first.length > 60 ? first.slice(0, 59) + '…' : first;
    t.live = `Looking at ${short}`;
    this.agent.decor.renderLive();
    const outputs: any[] = [];
    let reply: any;
    let msgId: string | undefined;
    const unwatch = this.watchStart(t, k, () => msgId);
    try {
      const f = k.requestExecute({ code, silent: false, store_history: false, allow_stdin: false, stop_on_error: false });
      msgId = f.msg.header.msg_id;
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
      unwatch();
    }
    t.activity.push({ title: `Looked at ${short}`, code, output: outputsText(outputs) });
    const interrupted = outputs.some(o => o.output_type === 'error' && o.ename === 'KeyboardInterrupt');
    return { status: interrupted ? 'interrupted' : reply?.content?.status === 'ok' ? 'ok' : 'error', outputs };
  }

  private async toolEditCell(t: Turn, id: string, code: string, run: boolean, risks: any[]): Promise<IToolResult> {
    let cell = this.agent.cellById(String(id));
    if (!cell) {
      return { status: 'missing' };
    }
    const cid = cell.model.id;
    if (meta(cell).role === 'prompt') {
      return { status: 'failed', note: "That cell is the researcher's request; it can't be edited." };
    }
    if (cell.model.type === 'markdown') {
      code = defangRemoteImages(String(code ?? ''));
    }
    if (!t.promptId && cid !== t.target) {
      this.agent.ensureRequest(t);
    }
    if (cid === t.target && t.pending.trim()) {
      t.explanation = (t.explanation + ' ' + t.pending.trim()).trim();
      t.pending = '';
    }
    const before = cell.model.sharedModel.getSource();
    const mine = t.created.includes(cid);
    if (!mine && !t.autoCheckpointed) {
      t.autoCheckpointed = true;
      this.agent.snapshots.saveCheckpoint(`Before: ${t.text.slice(0, 36)}`, 'auto');
    }
    const needs = this.needsOk(risks);
    const review = (!mine && !t.cleanup && this.agent.settings().askBefore.editMyCells !== false) || needs.length > 0;
    const firstEdit = !mine && !(cid in t.edits);
    if (firstEdit) {
      t.edits[cid] = before;
      if (cell.model.type === 'code') {
        const cm = (cell as CodeCell).model;
        this.agent.beforeEdit.set(`${t.id}:${cid}`, { outputs: cm.outputs.toJSON(), count: cm.executionCount });
      }
    }
    if (review) {
      setMeta(cell, { pending_review: before });
    }
    cell.model.sharedModel.setSource(code);
    if (review) {
      // the diff must be visible: open a collapsed turn or folded helper that hides this cell
      this.agent.revealCell(cell);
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
      const live = this.agent.cellById(cid);
      if (!live) {
        if (firstEdit) {
          delete t.edits[cid];
          this.agent.beforeEdit.delete(`${t.id}:${cid}`);
        }
        return { status: 'declined', note: d.reason || 'the researcher deleted the cell' };
      }
      cell = live;
      setMeta(cell, { pending_review: undefined });
      if (!d.ok) {
        cell.model.sharedModel.setSource(before);
        if (cell.model.type === 'markdown') {
          (cell as MarkdownCell).rendered = true;
        }
        if (firstEdit) {
          delete t.edits[cid];
          this.agent.beforeEdit.delete(`${t.id}:${cid}`);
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
    this.agent.scrollTo(cell);
    const r = await this.execute(t, cell as CodeCell);
    return { ...r, cell_id: cid, edited: now !== code ? now : undefined };
  }

  private toolInsertMarkdown(t: Turn, markdown: string, afterCellId?: string): IToolResult {
    markdown = defangRemoteImages(String(markdown ?? ''));
    if (afterCellId === undefined) {
      const cell = this.agent.insertForTurn(t, 'markdown', markdown);
      this.agent.scrollTo(cell);
      return { status: 'ok', cell_id: cell.model.id };
    }
    let idx = this.agent.nb.widgets.length;
    if (afterCellId === '') {
      idx = 0;
    } else {
      const target = this.agent.cellById(String(afterCellId));
      if (!target) {
        return { status: 'missing' };
      }
      idx = this.agent.indexOf(target.model.id) + 1;
    }
    const cell = this.agent.insertCell(idx, 'markdown', markdown, { role: 'agent', agent: t.agent, turn: t.id });
    t.created.push(cell.model.id);
    t.cursorId = cell.model.id;
    this.agent.decor.scheduleDecorate();
    this.agent.scrollTo(cell);
    return { status: 'ok', cell_id: cell.model.id };
  }

  private async toolDeleteCell(t: Turn, id: string): Promise<IToolResult> {
    let cell = this.agent.cellById(String(id));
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
        this.agent.snapshots.saveCheckpoint(`Before: ${t.text.slice(0, 36)}`, 'auto');
      }
      this.agent.ensureRequest(t);
      if (!t.cleanup && this.agent.settings().askBefore.editMyCells !== false) {
        const who = agentLabel(this.agent.conn.agents, t.agent);
        const bar = el('div', 'mate-bar mate-bar-review');
        bar.append(el('span', 'mate-bar-text', `${who} wants to delete this cell.`));
        const d = await this.decide(t, cell, 'header', bar, 'Delete cell', 'Keep', 'Waiting for your OK to delete a cell');
        if (!d.ok) {
          return { status: 'declined', note: d.reason || 'they kept the cell' };
        }
        cell = this.agent.cellById(cid) ?? cell;
        if (cell.isDisposed) {
          return { status: 'ok', cell_id: cid, note: 'the researcher had already deleted it' };
        }
      }
      const idx = this.agent.indexOf(cid);
      const snap: IDeletedCell = {
        id: cid,
        index: idx,
        type: cell.model.type === 'markdown' ? 'markdown' : 'code',
        source: cell.model.sharedModel.getSource(),
        cell: cell.model.sharedModel.toJSON(),
        after: this.anchorAbove(t, idx),
        seq: t.deleted.length + t.moved.length
      };
      if (cell.model.type === 'code') {
        const cm = (cell as CodeCell).model;
        snap.outputs = cm.outputs.toJSON();
        snap.count = cm.executionCount;
      }
      t.deleted.push(snap);
    }
    const idx = this.agent.indexOf(cid);
    if (idx >= 0) {
      this.agent.nb.model!.sharedModel.deleteCell(idx);
    }
    t.created = t.created.filter(x => x !== cid);
    if (t.cursorId === cid) {
      t.cursorId = t.created.length ? t.created[t.created.length - 1] : t.promptId ?? t.target ?? '';
    }
    this.agent.decor.scheduleDecorate();
    return { status: 'ok', cell_id: cid };
  }

  /** The id of the nearest cell above `index` that this turn didn't add (undo removes those). */
  private anchorAbove(t: Turn, index: number): string | null {
    for (let i = index - 1; i >= 0; i--) {
      const id = this.agent.nb.widgets[i]?.model.id;
      if (id && !t.created.includes(id)) {
        return id;
      }
    }
    return null;
  }

  private toolMoveCell(t: Turn, id: string, afterCellId: string): IToolResult {
    const cell = this.agent.cellById(String(id));
    if (!cell) {
      return { status: 'missing' };
    }
    const cid = cell.model.id;
    const fromIndex = this.agent.indexOf(cid);
    let afterIdx = -1;
    if (afterCellId !== '') {
      const after = this.agent.cellById(String(afterCellId));
      if (!after) {
        return { status: 'failed', note: `No cell with id ${afterCellId}; call read_notebook for ids.` };
      }
      afterIdx = this.agent.indexOf(after.model.id);
    }
    if (fromIndex === afterIdx || (fromIndex === afterIdx + 1)) {
      return { status: 'ok', cell_id: cid };
    }
    if (!t.created.includes(cid) && !t.moved.some(m => m.id === cid)) {
      if (!t.autoCheckpointed) {
        t.autoCheckpointed = true;
        this.agent.snapshots.saveCheckpoint(`Before: ${t.text.slice(0, 36)}`, 'auto');
      }
      t.moved.push({ id: cid, fromIndex, after: this.anchorAbove(t, fromIndex), seq: t.deleted.length + t.moved.length });
    }
    const toIndex = afterIdx < 0 ? 0 : fromIndex > afterIdx ? afterIdx + 1 : afterIdx;
    this.agent.nb.model!.sharedModel.moveCell(fromIndex, toIndex);
    this.agent.decor.scheduleDecorate();
    return { status: 'ok', cell_id: cid };
  }

  private async toolAskResearcher(
    t: Turn,
    question: string,
    options: string[],
    allowMultiple: boolean
  ): Promise<IToolResult> {
    if (!t.promptId && !t.target) {
      this.agent.ensureRequest(t);
    }
    const hostCell = (t.promptId && this.agent.cellById(t.promptId)) || (t.target && this.agent.cellById(t.target)) || null;
    if (!hostCell) {
      return { status: 'failed', note: 'No cell available to display the question.' };
    }
    await hostCell.ready;
    return new Promise(resolve => {
      const who = agentLabel(this.agent.conn.agents, t.agent);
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
        if (this.agent.activeQuestion?.owner === bar) {
          this.agent.activeQuestion = null;
        }
        bar.remove();
        hostCell.removeClass('mate-waiting');
        t.approvals.delete(cancel);
        t.waiting = t.approvals.size > 0;
        this.agent.setTabBadge(this.agent.turn ? (t.waiting ? 'waiting' : 'working') : null);
        this.agent.decor.renderLive();
        resolve(res);
      };
      const cancel = () => done({ status: 'failed', note: 'Not answered: the researcher stopped the turn.' });
      t.approvals.set(cancel, { what: 'Waiting for your answer', cellId: hostCell.model.id, bar });
      t.waiting = true;
      hostCell.addClass('mate-waiting');
      this.agent.setTabBadge('waiting');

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
      this.agent.activeQuestion = {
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
      const host = this.agent.slot(hostCell, where) ?? hostCell.node;
      if (where === 'header') {
        host.prepend(bar);
      } else {
        host.append(bar);
      }
      this.agent.decor.renderLive();
      this.agent.revealWait(hostCell, bar);
    });
  }

  private toolRead(ids: string[] | undefined, outputs: boolean): IToolResult {
    let widgets = this.agent.nb.widgets;
    if (Array.isArray(ids) && ids.length) {
      widgets = widgets.filter(w => ids.some(id => w.model.id.startsWith(String(id))));
    }
    const cells = widgets.map(w => {
      const j = this.agent.cellJSON(w.model.id, true);
      if (!outputs) {
        j.outputs = [];
      }
      return j;
    });
    return { status: 'ok', cells };
  }

  async collectAuditPayload(): Promise<{ cells: any[]; kernel_vars: string[]; stale_ids: string[] }> {
    const sc = this.agent.panel.sessionContext;
    const k = sc.session?.kernel ?? null;
    if (k && k.status === 'idle' && Date.now() - this.agent.varsCachedAt > 3000) {
      const raw = await this.agent.kernelState.variables(k);
      if (raw !== null) {
        this.agent.cachedVars = parseVarsOutput(raw).vars;
        this.agent.varsCachedAt = Date.now();
      }
    }
    const cells = this.agent.nb.widgets.map(w => this.agent.cellJSON(w.model.id, true)).filter(Boolean);
    return {
      cells,
      kernel_vars: this.agent.cachedVars.map(v => v.name),
      stale_ids: [...this.agent.staleCells]
    };
  }

  private async toolCheckReproducibility(): Promise<IToolResult> {
    const payload = await this.collectAuditPayload();
    return { status: 'ok', ...payload };
  }

  // ---- asking the researcher (approvals) ---------------------------------------

  async decide(
    t: Turn,
    cell: Cell,
    where: 'header' | 'footer',
    bar: HTMLElement,
    yes: string,
    no: string,
    what: string,
    reasonPlaceholder = 'Why not? (optional, goes to the agent)'
  ): Promise<IDecision> {
    await cell.ready;
    return new Promise(resolve => {
      const row = el('div', 'mate-bar-actions');
      const ok = el('button', 'mate-btn mate-btn-primary');
      ok.type = 'button';
      ok.title = 'Shortcut: Alt+Enter or Ctrl/Cmd+Enter, in this cell';
      ok.append(el('span', '', yes), el('span', 'mate-btn-kbd', 'Alt+↵'));
      const skip = el('button', 'mate-btn');
      skip.type = 'button';
      skip.title = 'Shortcut: Alt+Backspace, in this cell';
      skip.append(el('span', '', no), el('span', 'mate-btn-kbd', 'Alt+⌫'));
      const reason = el('input', 'mate-reason');
      reason.placeholder = reasonPlaceholder;
      row.append(ok, skip, reason);
      bar.append(row);
      bar.setAttribute('data-lm-suppress-shortcuts', '');
      for (const ev of ['keydown', 'focusin', 'mousedown']) {
        bar.addEventListener(ev, e => e.stopPropagation());
      }
      let host = cell;
      let settled = false;
      // a move disposes the cell widget and inserts a copy with the same id: follow it there;
      // if the cell is gone for good, the researcher deleted it
      const onGone = () => {
        requestAnimationFrame(() => {
          if (settled) {
            return;
          }
          const again = this.agent.cellById(cellId);
          if (!again || again.isDisposed) {
            done({ ok: false, reason: 'the researcher deleted the cell' });
            return;
          }
          host = again;
          again.addClass('mate-waiting');
          again.disposed.connect(onGone);
          const slot = this.agent.slot(again, where) ?? again.node;
          if (where === 'header') {
            slot.prepend(bar);
          } else {
            slot.append(bar);
          }
        });
      };
      const cellId = cell.model.id;
      cell.disposed.connect(onGone);
      const done = (d: IDecision) => {
        settled = true;
        host.disposed.disconnect(onGone);
        if (this.agent.activeApproval?.owner === bar) {
          this.agent.activeApproval = null;
        }
        bar.remove();
        host.removeClass('mate-waiting');
        t.approvals.delete(cancel);
        t.waiting = t.approvals.size > 0;
        this.agent.setTabBadge(this.agent.turn ? (t.waiting ? 'waiting' : 'working') : null);
        this.agent.decor.renderLive();
        resolve(d);
      };
      const cancel = () => done({ ok: false, reason: 'the researcher stopped the turn' });
      t.approvals.set(cancel, { what, cellId: cell.model.id, bar });
      t.waiting = true;
      cell.addClass('mate-waiting');
      this.agent.setTabBadge('waiting');
      const acceptFn = () => done({ ok: true, reason: reason.value.trim() });
      const rejectFn = () => done({ ok: false, reason: reason.value.trim() });
      this.agent.activeApproval = { owner: bar, cellId: cell.model.id, accept: acceptFn, reject: rejectFn };
      ok.addEventListener('click', acceptFn);
      skip.addEventListener('click', rejectFn);
      reason.addEventListener('keydown', e => {
        if (e.key === 'Enter' && !e.altKey) {
          e.preventDefault();
          rejectFn();
        }
      });
      const into = this.agent.slot(cell, where) ?? cell.node;
      if (where === 'header') {
        into.prepend(bar);
      } else {
        into.append(bar);
      }
      this.agent.decor.renderLive();
      this.agent.revealWait(cell, bar);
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
    const who = agentLabel(this.agent.conn.agents, t.agent);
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
}
