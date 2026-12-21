/**
 * Minimal toggleable right-side Research Drawer (Ctrl/Cmd+Shift+L).
 *
 * Sections:
 *  1. Hygiene & Actions — Reproducibility check, Fork branch, Export .md / .py
 *  2. Turns & Outline — jump to headings or requests, fold/expand turns
 *  3. Pinned Results — keep baseline plots/tables visible while scrolling down
 *  4. Project Lab Notes & Notebooks — persistent RESEARCH.md / .cellmate/notes.md
 */
import { LabIcon } from '@jupyterlab/ui-components';
import { Widget } from '@lumino/widgets';

import { Connection } from './connection';
import { IPinnedItem, el } from './util';

export interface IOutlineEntry {
  cellId: string;
  kind: 'heading' | 'turn';
  level?: number;
  title: string;
  subtitle?: string;
  state?: string;
  folded?: boolean;
}

export interface IAuditIssue {
  kind: string;
  severity: 'error' | 'warn';
  cell_id: string;
  cell_num: number;
  message: string;
}

export interface IAuditReport {
  clean: boolean;
  issues: IAuditIssue[];
  summary: string;
}

export interface IDrawerNotebook {
  readonly path: string;
  readonly forkedFrom: string | null;
  outline(): IOutlineEntry[];
  pins(): IPinnedItem[];
  auditReport(): IAuditReport | null;
  runAudit(): void;
  fixReproducibility(): void;
  exportNotebook(fmt: 'md' | 'py'): void;
  forkHere(cellId?: string, name?: string): void;
  hasFoldableTurns(): { any: boolean; allFolded: boolean };
  toggleFoldAll(): void;
  jumpToCell(cellId: string): void;
  unpin(pinId: string): void;
  comparePin(pin: IPinnedItem): void;
}

export const drawerIcon = new LabIcon({
  name: 'cellmate:drawer',
  svgstr:
    '<svg xmlns="http://www.w3.org/2000/svg" width="16" height="16" viewBox="0 0 16 16">' +
    '<circle cx="4" cy="3.5" r="2" class="jp-icon3" fill="#616161"/>' +
    '<path d="M4 5.5v7.5" class="jp-icon-selectable-stroke" stroke="#616161" stroke-width="1.4" stroke-linecap="round"/>' +
    '<rect x="7.5" y="2.5" width="6.5" height="3" rx="0.8" class="jp-icon3" fill="#616161" opacity="0.85"/>' +
    '<rect x="7.5" y="7" width="6.5" height="3" rx="0.8" class="jp-icon3" fill="#616161" opacity="0.6"/>' +
    '<rect x="7.5" y="11.5" width="4.5" height="2" rx="0.8" class="jp-icon3" fill="#616161" opacity="0.45"/>' +
    '</svg>'
});

export class ResearchDrawer extends Widget {
  private active: IDrawerNotebook | null = null;
  private lineageBox: HTMLDivElement;
  private actionsRow: HTMLDivElement;
  private auditBody: HTMLDivElement;
  private outlineBody: HTMLDivElement;
  private foldAllBtn: HTMLButtonElement;
  private pinsBody: HTMLDivElement;
  private pinsCount: HTMLSpanElement;
  private notesPathBadge: HTMLSpanElement;
  private notesStatus: HTMLSpanElement;
  private notesEditor: HTMLTextAreaElement;
  private notebooksBody: HTMLDivElement;
  private saveTimer: number | null = null;
  private editingNotes = false;

  constructor(private conn: Connection, private openNotebook: (path: string) => void) {
    super();
    this.id = 'cellmate-research-drawer';
    this.title.icon = drawerIcon;
    this.title.caption = 'Cellmate Research Drawer (Ctrl/Cmd+Shift+L)';
    this.addClass('mate-drawer');
    this.node.setAttribute('data-lm-suppress-shortcuts', '');
    for (const ev of ['keydown', 'keyup', 'keypress', 'paste', 'copy', 'cut']) {
      this.node.addEventListener(ev, e => e.stopPropagation());
    }

    const head = el('div', 'mate-drawer-top', 'Research Workbench');
    this.node.append(head);

    // 1. Reproducibility, Branching & Distillation tools
    const secTools = el('section', 'mate-drawer-sec');
    this.lineageBox = el('div', 'mate-drawer-lineage');
    this.lineageBox.hidden = true;
    this.actionsRow = el('div', 'mate-drawer-actions');
    const mkBtn = (label: string, title: string, fn: () => void) => {
      const b = el('button', 'mate-btn', label);
      b.type = 'button';
      b.title = title;
      b.addEventListener('click', fn);
      return b;
    };
    this.actionsRow.append(
      mkBtn('Check', 'Audit top-to-bottom reproducibility, ghost variables, and stale cells', () => this.active?.runAudit()),
      mkBtn('Fork', 'Branch this notebook from the active cell into a new tab', () => this.active?.forkHere()),
      mkBtn('Report .md', 'Export a clean Markdown research report with extracted figures', () => this.active?.exportNotebook('md')),
      mkBtn('Script .py', 'Export a runnable # %% Python script', () => this.active?.exportNotebook('py'))
    );
    this.auditBody = el('div', 'mate-audit-box');
    this.auditBody.hidden = true;
    secTools.append(this.lineageBox, this.actionsRow, this.auditBody);

    // 2. Turns & Outline
    const secOutline = el('section', 'mate-drawer-sec');
    const outHdr = el('div', 'mate-drawer-hdr');
    outHdr.append(el('span', 'mate-drawer-title', 'Turns & Outline'));
    this.foldAllBtn = el('button', 'mate-link', 'Fold turns');
    this.foldAllBtn.type = 'button';
    this.foldAllBtn.hidden = true;
    this.foldAllBtn.addEventListener('click', () => this.active?.toggleFoldAll());
    outHdr.append(this.foldAllBtn);
    this.outlineBody = el('div', 'mate-drawer-list');
    secOutline.append(outHdr, this.outlineBody);

    // 3. Pinned Plots & Results
    const secPins = el('section', 'mate-drawer-sec');
    const pinHdr = el('div', 'mate-drawer-hdr');
    pinHdr.append(el('span', 'mate-drawer-title', 'Pinned Results'));
    this.pinsCount = el('span', 'mate-drawer-badge', '');
    pinHdr.append(this.pinsCount);
    this.pinsBody = el('div', 'mate-drawer-pins');
    secPins.append(pinHdr, this.pinsBody);

    // 4. Project Lab Notes & Recent Notebooks
    const secNotes = el('section', 'mate-drawer-sec');
    const notesHdr = el('div', 'mate-drawer-hdr');
    notesHdr.append(el('span', 'mate-drawer-title', 'Project Lab Notes'));
    this.notesPathBadge = el('span', 'mate-drawer-badge', this.conn.notes.path);
    this.notesStatus = el('span', 'mate-drawer-saved', '');
    notesHdr.append(this.notesPathBadge, this.notesStatus);
    this.notesEditor = el('textarea', 'mate-notes-editor');
    this.notesEditor.rows = 7;
    this.notesEditor.placeholder =
      'Shared hypotheses, validated hyperparameters, and ruled-out ideas (included in new notebooks)…';
    this.notesEditor.addEventListener('focus', () => {
      this.editingNotes = true;
    });
    this.notesEditor.addEventListener('blur', () => {
      this.editingNotes = false;
      this.flushNotesSave();
    });
    this.notesEditor.addEventListener('input', () => this.scheduleNotesSave());
    secNotes.append(notesHdr, this.notesEditor);

    const secNbs = el('section', 'mate-drawer-sec');
    const nbsHdr = el('div', 'mate-drawer-hdr');
    nbsHdr.append(el('span', 'mate-drawer-title', 'Project Notebooks'));
    const refreshBtn = el('button', 'mate-link', 'Refresh');
    refreshBtn.type = 'button';
    refreshBtn.addEventListener('click', () => {
      this.conn.send({ type: 'notebooks' });
      this.conn.send({ type: 'notes_get' });
    });
    nbsHdr.append(refreshBtn);
    this.notebooksBody = el('div', 'mate-drawer-list');
    secNbs.append(nbsHdr, this.notebooksBody);

    this.node.append(secTools, secOutline, secPins, secNotes, secNbs);
    this.refresh();
  }

  setNotebook(nb: IDrawerNotebook | null): void {
    this.active = nb;
    this.refreshNotebook();
    this.refreshNotebooksList();
  }

  refresh(): void {
    this.refreshNotebook();
    this.refreshNotes();
    this.refreshNotebooksList();
  }

  refreshNotebook(): void {
    this.outlineBody.textContent = '';
    this.pinsBody.textContent = '';
    this.auditBody.textContent = '';
    if (!this.active) {
      this.lineageBox.hidden = true;
      this.auditBody.hidden = true;
      this.foldAllBtn.hidden = true;
      this.pinsCount.textContent = '';
      this.outlineBody.append(el('div', 'mate-drawer-empty', 'Open a notebook to view its turns and outline.'));
      this.pinsBody.append(el('div', 'mate-drawer-empty', 'No active notebook.'));
      return;
    }

    const parentPath = this.active.forkedFrom;
    if (parentPath) {
      this.lineageBox.hidden = false;
      this.lineageBox.textContent = '';
      this.lineageBox.append(el('span', '', 'Branched from '));
      const parentBtn = el('button', 'mate-link mate-link-strong', parentPath);
      parentBtn.type = 'button';
      parentBtn.addEventListener('click', () => this.openNotebook(parentPath));
      this.lineageBox.append(parentBtn);
    } else {
      this.lineageBox.hidden = true;
    }

    const rep = this.active.auditReport();
    if (!rep) {
      this.auditBody.hidden = true;
    } else {
      this.auditBody.hidden = false;
      const hdr = el('div', 'mate-audit-summary ' + (rep.clean ? 'mate-audit-ok' : 'mate-audit-warn'));
      hdr.append(el('span', '', (rep.clean ? '✓ ' : '! ') + rep.summary));
      if (!rep.clean) {
        const fix = el('button', 'mate-link mate-link-strong', 'Fix with agent');
        fix.type = 'button';
        fix.addEventListener('click', () => this.active?.fixReproducibility());
        hdr.append(fix);
      }
      this.auditBody.append(hdr);
      for (const issue of rep.issues) {
        const row = el('button', `mate-audit-issue mate-sev-${issue.severity}`);
        row.type = 'button';
        row.textContent = issue.message;
        row.addEventListener('click', () => {
          if (issue.cell_id) {
            this.active?.jumpToCell(issue.cell_id);
          }
        });
        this.auditBody.append(row);
      }
    }

    const foldInfo = this.active.hasFoldableTurns();
    this.foldAllBtn.hidden = !foldInfo.any;
    this.foldAllBtn.textContent = foldInfo.allFolded ? 'Expand turns' : 'Fold turns';

    const entries = this.active.outline();
    if (!entries.length) {
      this.outlineBody.append(el('div', 'mate-drawer-empty', 'Requests and markdown headings appear here.'));
    } else {
      for (const item of entries) {
        const row = el('button', `mate-outline-row mate-outline-${item.kind}`);
        row.type = 'button';
        if (item.kind === 'heading') {
          row.style.paddingLeft = `${Math.min(24, ((item.level || 1) - 1) * 10 + 6)}px`;
          row.append(el('span', 'mate-outline-title', item.title));
        } else {
          const bead = el('span', `mate-outline-bead mate-state-${item.state || 'ok'}`);
          const col = el('span', 'mate-outline-col');
          col.append(el('span', 'mate-outline-title', item.title + (item.folded ? ' (folded)' : '')));
          if (item.subtitle) {
            col.append(el('span', 'mate-outline-sub', item.subtitle));
          }
          row.append(bead, col);
        }
        row.addEventListener('click', () => this.active?.jumpToCell(item.cellId));
        this.outlineBody.append(row);
      }
    }

    const pins = this.active.pins();
    this.pinsCount.textContent = pins.length ? String(pins.length) : '';
    if (!pins.length) {
      this.pinsBody.append(
        el('div', 'mate-drawer-empty', 'Click Pin under any figure or output to keep it visible while scrolling.')
      );
    } else {
      for (const pin of pins) {
        const card = el('div', 'mate-pin-card');
        const bar = el('div', 'mate-pin-bar');
        bar.append(el('span', 'mate-pin-label', pin.label));
        const jump = el('button', 'mate-link', 'Jump');
        jump.type = 'button';
        jump.addEventListener('click', () => this.active?.jumpToCell(pin.cellId));
        const cmp = el('button', 'mate-link mate-link-strong', 'Compare');
        cmp.type = 'button';
        cmp.title = 'Attach to the ask line to compare or ask about it';
        cmp.addEventListener('click', () => this.active?.comparePin(pin));
        const rm = el('button', 'mate-link', '×');
        rm.type = 'button';
        rm.title = 'Unpin';
        rm.addEventListener('click', () => this.active?.unpin(pin.id));
        bar.append(jump, cmp, rm);
        card.append(bar);

        if (pin.kind === 'image') {
          const img = document.createElement('img');
          img.className = 'mate-pin-img';
          img.src = `data:${pin.mime};base64,${pin.content}`;
          img.alt = pin.label;
          card.append(img);
        } else if (pin.kind === 'svg') {
          const img = document.createElement('img');
          img.className = 'mate-pin-img';
          img.src = `data:image/svg+xml;utf8,${encodeURIComponent(pin.content)}`;
          img.alt = pin.label;
          card.append(img);
        } else {
          card.append(el('pre', 'mate-pin-text', pin.content));
        }
        this.pinsBody.append(card);
      }
    }
  }

  refreshNotes(): void {
    this.notesPathBadge.textContent = this.conn.notes.path;
    if (!this.editingNotes && this.notesEditor.value !== this.conn.notes.text) {
      this.notesEditor.value = this.conn.notes.text;
    }
  }

  refreshNotebooksList(): void {
    this.notebooksBody.textContent = '';
    const list = this.conn.notebooks.slice(0, 10);
    if (!list.length) {
      this.notebooksBody.append(el('div', 'mate-drawer-empty', 'No saved notebooks yet.'));
      return;
    }
    const curPath = this.active?.path || '';
    for (const nb of list) {
      const row = el('button', 'mate-outline-row' + (nb.path === curPath ? ' mate-current-nb' : ''));
      row.type = 'button';
      const dot = el('span', 'mate-nb-dot' + (nb.open || nb.path === curPath ? ' mate-open' : ''));
      const col = el('span', 'mate-outline-col');
      col.append(el('span', 'mate-outline-title', nb.path));
      if (nb.summary) {
        col.append(el('span', 'mate-outline-sub', nb.summary));
      }
      row.append(dot, col);
      row.addEventListener('click', () => this.openNotebook(nb.path));
      this.notebooksBody.append(row);
    }
  }

  private scheduleNotesSave(): void {
    this.notesStatus.textContent = 'Saving…';
    if (this.saveTimer !== null) {
      window.clearTimeout(this.saveTimer);
    }
    this.saveTimer = window.setTimeout(() => this.flushNotesSave(), 500);
  }

  private flushNotesSave(): void {
    if (this.saveTimer !== null) {
      window.clearTimeout(this.saveTimer);
      this.saveTimer = null;
    }
    if (this.notesEditor.value === this.conn.notes.text) {
      this.notesStatus.textContent = '';
      return;
    }
    this.conn.notes = { ...this.conn.notes, text: this.notesEditor.value };
    if (this.conn.send({ type: 'notes_save', text: this.notesEditor.value })) {
      this.notesStatus.textContent = 'Saved';
      window.setTimeout(() => {
        if (this.notesStatus.textContent === 'Saved') {
          this.notesStatus.textContent = '';
        }
      }, 1800);
    }
  }
}
