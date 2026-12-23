/**
 * Helper code and project .py modules: folded helpers, extraction, module review cards, hot reload, modularize.
 *
 * Part of one notebook's NotebookAgent (agent.ts), which owns the shared state.
 */
import { Notification } from '@jupyterlab/apputils';
import { Cell, CodeCell } from '@jupyterlab/cells';

import { agentLabel } from './catalog';
import { Msg } from './connection';
import { lineDiff } from './diff';
import { openExtractDialog } from './extract';
import { IModuleEditRecord, el, extractPythonSignatures, meta, setMeta } from './util';
import { IToolResult, Turn } from './turn';
import type { NotebookAgent } from './agent';

export class PyModules {
  constructor(private readonly agent: NotebookAgent) {}

  renderHelperStub(cell: CodeCell): void {
    const host = this.agent.slot(cell, 'header');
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
      this.agent.decor.updateOutputActions(cell);
    });
    acts.append(toggleBtn, extBtn, unmarkBtn);
    stub.append(badge, sigSpan, linesSpan, acts);
    host.append(stub);
  }

  openExtractForSelection(presetDest?: string, explicitIds?: string[]): void {
    const selected = explicitIds?.length
      ? explicitIds.map(id => this.agent.cellById(id)).filter((c): c is Cell => !!c && c.model.type === 'code')
      : this.agent.nb.widgets.filter(w => this.agent.nb.isSelectedOrActive(w) && w.model.type === 'code');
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
      const cells = this.agent.nb.widgets.map(w => this.agent.cellJSON(w.model.id, true)).filter(Boolean);
      this.agent.conn.send({
        type: 'extract_module',
        nb: this.agent.nbid,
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
      nbPath: this.agent.path || 'notebook.ipynb',
      defaultPkg: this.agent.conn.defaultPkg,
      existingModules: this.agent.conn.modules,
      signatures: allSigs,
      onConfirm: sendExtract
    });
  }

  async applyExtractedModule(m: Msg): Promise<void> {
    this.agent.snapshots.saveCheckpoint(`Before Extract to ${m.rel_path}`, 'auto');
    const primary = this.agent.cellById(String(m.primary_cell_id || ''));
    if (primary && primary.model.type === 'code') {
      setMeta(primary, { helper: undefined, helper_folded: undefined });
      primary.model.sharedModel.setSource(String(m.replacement_code || ''));
      this.renderHelperStub(primary as CodeCell);
    }
    for (const remId of (m.removed_cell_ids || []) as string[]) {
      const idx = this.agent.indexOf(remId);
      if (idx >= 0) {
        this.agent.nb.model?.sharedModel.deleteCell(idx);
      }
    }
    await this.hotReloadModule(String(m.module || ''));
    if (primary && primary.model.type === 'code') {
      await this.agent.panel.sessionContext.ready;
      if (this.agent.panel.sessionContext.session?.kernel) {
        this.agent.kernelState.startCellTiming(primary.model.id);
        await CodeCell.execute(primary as CodeCell, this.agent.panel.sessionContext);
        this.agent.executedSource.set(primary.model.id, primary.model.sharedModel.getSource().trim());
        this.agent.cellExecutedAt.set(primary.model.id, Date.now() / 1000);
        void this.agent.kernelState.finishCellTiming(primary as CodeCell, false);
      }
    }
    this.syncCellImportDeps();
    this.agent.decor.decorateAll();
    this.agent.onChanged();

    Notification.success(`Extracted ${(m.exported || []).join(', ')} → ${m.rel_path}`, {
      autoClose: 5500,
      actions: this.agent.hooks.openDoc
        ? [
            {
              label: 'Open split',
              displayType: 'accent',
              callback: () => this.agent.hooks.openDoc?.(m.rel_path, { split: true })
            }
          ]
        : []
    });

    if (m.generate_test) {
      const modStem = String(m.rel_path || 'module.py')
        .split('/')
        .pop()!
        .replace(/\.py$/i, '');
      void this.agent.ask(
        `Write a concise sanity pytest module in \`tests/test_${modStem}.py\` (via write_module) covering ` +
          `${(m.exported || []).map((x: string) => `\`${x}\``).join(', ')} in @${m.rel_path} (shapes, edge cases, NaNs), ` +
          `and verify the assertions via peek().`
      );
    }
  }

  async toolApproveModule(t: Turn, args: any): Promise<IToolResult> {
    if (this.agent.settings().askBefore.editProjectFiles === false) {
      return { status: 'ok' };
    }
    const hostCell = (t.promptId && this.agent.cellById(t.promptId)) || (t.target && this.agent.cellById(t.target)) || null;
    if (!hostCell) {
      // nowhere to show the review (the request cell was deleted): never change it unseen
      return { status: 'declined', note: `the review of ${args.path} couldn't be shown, so it wasn't changed` };
    }
    const who = agentLabel(this.agent.conn.agents, t.agent);
    const bar = el('div', 'mate-bar mate-bar-review mate-mod-review');
    const hdrRow = el('div', 'mate-mod-review-hdr');
    const desc = args.summary
      ? `${who} proposes updating ${args.path}: ${args.summary}`
      : `${who} proposes updating ${args.path}.`;
    hdrRow.append(el('span', 'mate-bar-text', desc));
    if (this.agent.hooks.openDoc) {
      const openBtn = el('button', 'mate-link', 'Open file');
      openBtn.type = 'button';
      openBtn.addEventListener('click', () => this.agent.hooks.openDoc?.(args.path, { split: true }));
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

    const d = await this.agent.tools.decide(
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

  recordTurnModuleEvent(t: Turn, m: Msg): void {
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
    this.agent.decor.renderLive();
  }

  renderModuleCards(host: HTMLElement, mods: IModuleEditRecord[]): void {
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
      pathBtn.addEventListener('click', () => this.agent.hooks.openDoc?.(rec.path, { split: true }));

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
      splitBtn.addEventListener('click', () => this.agent.hooks.openDoc?.(rec.path, { split: true }));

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

  syncCellImportDeps(): void {
    const codeCells = this.agent.nb.widgets
      .filter(w => w.model.type === 'code' && (w as CodeCell).model.executionCount !== null)
      .map(w => ({ id: w.model.id, source: w.model.sharedModel.getSource() }));
    if (codeCells.length) {
      this.agent.conn.send({ type: 'cell_imports', nb: this.agent.nbid, cells: codeCells });
    }
  }

  async hotReloadModule(modName: string, relPath?: string, mtime?: number): Promise<void> {
    if (!modName) {
      return;
    }
    const k = this.agent.panel.sessionContext.session?.kernel ?? null;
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
    await this.agent.kernelState.silentExecText(k, code, 2500);
    if (relPath && mtime) {
      this.flagStaleDependentCells(relPath, mtime);
    }
  }

  async onExternalModuleChanged(modName: string, relPath: string, mtime: number): Promise<void> {
    await this.hotReloadModule(modName, relPath, mtime);
  }

  private flagStaleDependentCells(relPath: string, mtime: number): void {
    let changedAny = false;
    for (const [cid, deps] of this.agent.cellModuleDeps.entries()) {
      if (!deps.includes(relPath)) {
        continue;
      }
      const ranAt = this.agent.cellExecutedAt.get(cid) || 0;
      if (ranAt > 0 && mtime > ranAt + 0.05) {
        const cell = this.agent.cellById(cid);
        if (cell && cell.model.type === 'code') {
          this.agent.staleModuleCells.set(cid, relPath);
          this.agent.decor.updateOutputActions(cell as CodeCell);
          changedAny = true;
        }
      }
    }
    if (changedAny) {
      this.agent.onChanged();
    }
  }

  startModularizeDriver(targetPkg?: string): void {
    const pkg = (targetPkg || this.agent.conn.defaultPkg || 'src').replace(/\/+$/, '');
    const base = (this.agent.panel.context.path.split('/').pop() || 'notebook').replace(/\.ipynb$/i, '');
    this.agent.pendingModularizePkg = pkg;
    const nbJson = (this.agent.nb.model as any)?.toJSON?.();
    this.agent.conn.send({
      type: 'fork',
      nb: this.agent.nbid,
      name: `${base}-driver`,
      notebook: nbJson
    });
  }

  runModularizeTurn(pkgDir: string): void {
    void this.agent.ask(
      `Modularize this branched driver notebook into \`${pkgDir}/\`: extract reusable data loaders, model/math ` +
        `components, metrics, and plotting utilities into clean \`${pkgDir}/*.py\` modules using \`write_module\`, ` +
        `replace the bulky cells in this driver notebook with concise imports + experiment driver steps (removing ` +
        `dead-end scratch cells via \`delete_cell\`), and execute the driver cells top to bottom to verify reproduction.`
    );
  }
}
