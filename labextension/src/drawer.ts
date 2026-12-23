/**
 * Toggleable right-side Research Drawer (Ctrl/Cmd+Shift+Y) organized into 3
 * focused tabs so it never feels crowded:
 *  - Fixed Top Bar: Quick Hygiene Actions (Check, Fork, + Checkpoint, Report .md, Script .py) + Audit banner
 *  - Tab 1 ("Notebook"): Turns & Outline + Checkpoints Timeline (Restore & Fork)
 *  - Tab 2 ("Inspect"): Live Kernel Variables (expandable stats/sparklines/3-row DF preview) + Pinned Figures & A/B Comparator
 *  - Tab 3 ("Project"): Project Lab Notes (RESEARCH.md / .cellmate/notes.md) + Project Notebooks
 */
import { Dialog, showDialog } from '@jupyterlab/apputils';
import { LabIcon } from '@jupyterlab/ui-components';
import { Widget } from '@lumino/widgets';

import { openComparatorLightbox, renderFigureComparator, visualPins } from './comparator';
import { Connection } from './connection';
import { IVarInspection, renderVarDetailCard } from './inspector';
import { IFinding, IRun, IRunsView, renderFindings, renderRuns } from './memory';
import { VERDICT_LABEL } from './plan';
import { IPinnedItem, IVarEntry, el } from './util';

export type DrawerTab = 'notebook' | 'inspect' | 'project';

export interface IOutlineEntry {
  cellId: string;
  kind: 'heading' | 'turn';
  level?: number;
  title: string;
  subtitle?: string;
  state?: string;
  folded?: boolean;
  hasAfter?: boolean;
  /** A turn's plan: open (no verdict yet), held, failed or inconclusive. */
  prediction?: string;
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

export interface ICheckpointSummary {
  id: string;
  label: string;
  kind: string;
  at: string;
  ts: number;
  cell_count: number;
}

export interface IDrawerNotebook {
  readonly path: string;
  readonly forkedFrom: string | null;
  outline(): IOutlineEntry[];
  pins(): IPinnedItem[];
  auditReport(): IAuditReport | null;
  runAudit(): void;
  fixReproducibility(): void;
  cleanUp(): void;
  exportNotebook(fmt: 'md' | 'py'): void;
  forkHere(cellId?: string, name?: string): void;
  hasFoldableTurns(): { any: boolean; allFolded: boolean };
  toggleFoldAll(): void;
  jumpToCell(cellId: string): void;
  unpin(pinId: string): void;
  comparePin(pin: IPinnedItem): void;
  compareTwoPins(pinA: IPinnedItem, pinB: IPinnedItem, where: 'notebook' | 'chat'): void;
  checkpoints(): ICheckpointSummary[];
  saveCheckpoint(label?: string): void;
  restoreCheckpoint(id: string): void;
  fetchArxiv(text: string): Promise<{ path: string; title?: string } | null>;
  mentionPaper(path: string): void;
  forkCheckpoint(id: string): void;
  deleteCheckpoint(id: string): void;
  liveVars(): IVarEntry[];
  refreshVars(): void;
  inspectVar(name: string): Promise<IVarInspection | null>;
  mentionVar(name: string, where: 'notebook' | 'chat'): void;
  mentionSymbol(path: string, symbol: string): void;
  rewindAfter(cellId: string): void;
  deleteTurn(promptCellId: string): void;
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

const TAB_STORAGE_KEY = 'cellmate:drawer-tab';

export class ResearchDrawer extends Widget {
  private active: IDrawerNotebook | null = null;
  private currentTab: DrawerTab = 'notebook';
  private tabBtns: Record<DrawerTab, HTMLButtonElement>;
  private tabBadges: Record<DrawerTab, HTMLSpanElement>;
  private tabPanels: Record<DrawerTab, HTMLDivElement>;

  private lineageBox: HTMLDivElement;
  private actionsRow: HTMLDivElement;
  private auditBody: HTMLDivElement;

  // Notebook tab
  private outlineBody: HTMLDivElement;
  private foldAllBtn: HTMLButtonElement;
  private ckptsBody: HTMLDivElement;
  private ckptsCount: HTMLSpanElement;

  // Inspect tab
  private varsFilterInput: HTMLInputElement;
  private varsFilter = '';
  private varsBody: HTMLDivElement;
  private varsCount: HTMLSpanElement;
  private expandedVars = new Set<string>();
  private comparatorHost: HTMLDivElement;
  private pinsBody: HTMLDivElement;
  private pinsCount: HTMLSpanElement;

  // Project tab
  private notesPathBadge: HTMLSpanElement;
  private notesStatus: HTMLSpanElement;
  private notesEditor: HTMLTextAreaElement;
  private modulesBody: HTMLDivElement;
  private modulesCount: HTMLSpanElement;
  private expandedModules = new Set<string>();
  private notebooksBody: HTMLDivElement;
  private saveTimer: number | null = null;
  private editingNotes = false;
  /** The server's text that the notes box's content is based on (see flushNotesSave). */
  private notesBase: string | null = null;

  private findingsBody!: HTMLDivElement;
  private findingsCount!: HTMLSpanElement;
  private runsBody!: HTMLDivElement;
  private runsCount!: HTMLSpanElement;
  private runsView: IRunsView = { selected: new Set(), metric: '', showAll: false };
  private papersBody!: HTMLDivElement;
  private papersCount!: HTMLSpanElement;

  constructor(
    private conn: Connection,
    private openNotebook: (path: string, opts?: { split?: boolean; line?: number }) => void,
    private jumpTo: (path: string, cellId?: string) => void = path => openNotebook(path)
  ) {
    super();
    this.id = 'cellmate-research-drawer';
    this.title.icon = drawerIcon;
    this.title.caption = 'Cellmate Research Drawer (Ctrl/Cmd+Shift+Y)';
    this.addClass('mate-drawer');
    this.node.setAttribute('data-lm-suppress-shortcuts', '');
    for (const ev of ['keydown', 'keyup', 'keypress', 'paste', 'copy', 'cut']) {
      this.node.addEventListener(ev, e => e.stopPropagation());
    }
    this.loadStoredTab();

    const head = el('div', 'mate-drawer-top', 'Research Workbench');
    this.node.append(head);

    // Fixed Quick Hygiene & Distillation bar
    const secTools = el('section', 'mate-drawer-sec mate-drawer-quick');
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
      mkBtn(
        'Clean up',
        'Have the agent remove dead ends and scratch, add headings, and order cells to run top to bottom; request cells are removed (one-click Undo)',
        () => this.active?.cleanUp()
      ),
      mkBtn('Fork', 'Branch this notebook from the active cell into a new tab', () => this.active?.forkHere()),
      mkBtn('+ Snapshot', 'Save a restorable checkpoint snapshot of this notebook', () => {
        this.activateTab('notebook');
        this.active?.saveCheckpoint();
      }),
      mkBtn('Report .md', 'Export a clean Markdown research report with extracted figures', () => this.active?.exportNotebook('md')),
      mkBtn('Script .py', 'Export a runnable # %% Python script', () => this.active?.exportNotebook('py'))
    );
    this.auditBody = el('div', 'mate-audit-box');
    this.auditBody.hidden = true;
    secTools.append(this.lineageBox, this.actionsRow, this.auditBody);

    // 3-tab switcher
    const tabBar = el('div', 'mate-drawer-tabs');
    this.tabBtns = {
      notebook: el('button', 'mate-drawer-tab'),
      inspect: el('button', 'mate-drawer-tab'),
      project: el('button', 'mate-drawer-tab')
    };
    this.tabBadges = {
      notebook: el('span', 'mate-drawer-tab-badge'),
      inspect: el('span', 'mate-drawer-tab-badge'),
      project: el('span', 'mate-drawer-tab-badge')
    };
    const labels: Record<DrawerTab, string> = {
      notebook: 'Notebook',
      inspect: 'Inspect',
      project: 'Project'
    };
    (['notebook', 'inspect', 'project'] as DrawerTab[]).forEach(t => {
      const btn = this.tabBtns[t];
      btn.type = 'button';
      btn.append(el('span', '', labels[t]), this.tabBadges[t]);
      this.tabBadges[t].hidden = true;
      btn.addEventListener('click', () => this.activateTab(t));
      tabBar.append(btn);
    });

    this.tabPanels = {
      notebook: el('div', 'mate-drawer-panel'),
      inspect: el('div', 'mate-drawer-panel'),
      project: el('div', 'mate-drawer-panel')
    };

    // ---- Panel 1: Notebook (Turns & Outline + Checkpoints) -------------------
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

    const secCkpts = el('section', 'mate-drawer-sec');
    const ckptHdr = el('div', 'mate-drawer-hdr');
    ckptHdr.append(el('span', 'mate-drawer-title', 'Checkpoints'));
    this.ckptsCount = el('span', 'mate-drawer-badge', '');
    this.ckptsCount.hidden = true;
    const saveCkptBtn = el('button', 'mate-link mate-link-strong', '+ Checkpoint');
    saveCkptBtn.type = 'button';
    saveCkptBtn.title = 'Save a named checkpoint snapshot (/checkpoint)';
    saveCkptBtn.addEventListener('click', () => this.active?.saveCheckpoint());
    ckptHdr.append(this.ckptsCount, saveCkptBtn);
    this.ckptsBody = el('div', 'mate-drawer-list');
    secCkpts.append(ckptHdr, this.ckptsBody);
    this.tabPanels.notebook.append(secOutline, secCkpts);

    // ---- Panel 2: Inspect (Live Variables + Pinned Figures & A/B Comparator) -
    const secVars = el('section', 'mate-drawer-sec');
    const varsHdr = el('div', 'mate-drawer-hdr');
    varsHdr.append(el('span', 'mate-drawer-title', 'Live Variables'));
    this.varsCount = el('span', 'mate-drawer-badge', '');
    this.varsCount.hidden = true;
    const refreshVarsBtn = el('button', 'mate-link', 'Refresh');
    refreshVarsBtn.type = 'button';
    refreshVarsBtn.addEventListener('click', () => this.active?.refreshVars());
    varsHdr.append(this.varsCount, refreshVarsBtn);

    this.varsFilterInput = el('input', 'mate-vars-filter');
    this.varsFilterInput.type = 'search';
    this.varsFilterInput.placeholder = 'Filter variables (name, shape, NaN)…';
    this.varsFilterInput.addEventListener('input', () => {
      this.varsFilter = this.varsFilterInput.value.trim().toLowerCase();
      this.renderVariables();
    });
    this.varsBody = el('div', 'mate-drawer-list');
    secVars.append(varsHdr, this.varsFilterInput, this.varsBody);

    const secPins = el('section', 'mate-drawer-sec');
    const pinHdr = el('div', 'mate-drawer-hdr');
    pinHdr.append(el('span', 'mate-drawer-title', 'Pinned Results'));
    this.pinsCount = el('span', 'mate-drawer-badge', '');
    this.pinsCount.hidden = true;
    pinHdr.append(this.pinsCount);
    this.comparatorHost = el('div', 'mate-ab-host');
    this.pinsBody = el('div', 'mate-drawer-pins');
    secPins.append(pinHdr, this.comparatorHost, this.pinsBody);
    this.tabPanels.inspect.append(secVars, secPins);

    // ---- Panel 3: Project (Lab Notes + Project Notebooks) --------------------
    const secNotes = el('section', 'mate-drawer-sec');
    const notesHdr = el('div', 'mate-drawer-hdr');
    notesHdr.append(el('span', 'mate-drawer-title', 'Project Lab Notes'));
    this.notesPathBadge = el('span', 'mate-drawer-badge', this.conn.notes.path);
    this.notesStatus = el('span', 'mate-drawer-saved', '');
    notesHdr.append(this.notesPathBadge, this.notesStatus);
    this.notesEditor = el('textarea', 'mate-notes-editor');
    this.notesEditor.rows = 8;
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

    const secMods = el('section', 'mate-drawer-sec');
    const modsHdr = el('div', 'mate-drawer-hdr');
    modsHdr.append(el('span', 'mate-drawer-title', 'Project Modules'));
    this.modulesCount = el('span', 'mate-drawer-badge', '');
    this.modulesCount.hidden = true;
    const refreshModsBtn = el('button', 'mate-link', 'Refresh');
    refreshModsBtn.type = 'button';
    refreshModsBtn.addEventListener('click', () => this.conn.send({ type: 'modules' }));
    modsHdr.append(this.modulesCount, refreshModsBtn);
    this.modulesBody = el('div', 'mate-drawer-list');
    secMods.append(modsHdr, this.modulesBody);

    const secNbs = el('section', 'mate-drawer-sec');
    const nbsHdr = el('div', 'mate-drawer-hdr');
    nbsHdr.append(el('span', 'mate-drawer-title', 'Project Notebooks'));
    const refreshBtn = el('button', 'mate-link', 'Refresh');
    refreshBtn.type = 'button';
    refreshBtn.addEventListener('click', () => {
      this.conn.send({ type: 'notebooks' });
      this.conn.send({ type: 'notes_get' });
      this.conn.send({ type: 'modules' });
    });
    nbsHdr.append(refreshBtn);
    this.notebooksBody = el('div', 'mate-drawer-list');
    secNbs.append(nbsHdr, this.notebooksBody);
    const secFindings = el('section', 'mate-drawer-sec');
    const findingsHdr = el('div', 'mate-drawer-hdr');
    findingsHdr.append(el('span', 'mate-drawer-title', 'Findings'));
    this.findingsCount = el('span', 'mate-drawer-badge', '');
    this.findingsCount.hidden = true;
    findingsHdr.append(this.findingsCount);
    this.findingsBody = el('div', 'mate-drawer-list');
    secFindings.append(findingsHdr, this.findingsBody);

    const secRuns = el('section', 'mate-drawer-sec');
    const runsHdr = el('div', 'mate-drawer-hdr');
    runsHdr.append(el('span', 'mate-drawer-title', 'Runs'));
    this.runsCount = el('span', 'mate-drawer-badge', '');
    this.runsCount.hidden = true;
    runsHdr.append(this.runsCount);
    this.runsBody = el('div', 'mate-drawer-list');
    secRuns.append(runsHdr, this.runsBody);

    const secPapers = el('section', 'mate-drawer-sec');
    const papersHdr = el('div', 'mate-drawer-hdr');
    papersHdr.append(el('span', 'mate-drawer-title', 'Papers'));
    this.papersCount = el('span', 'mate-drawer-badge', '');
    this.papersCount.hidden = true;
    papersHdr.append(this.papersCount);
    const addRow = el('div', 'mate-papers-add');
    const arxivInput = el('input', 'mate-papers-input');
    arxivInput.placeholder = 'arXiv id or URL';
    const addBtn = el('button', 'mate-link mate-link-strong', 'Add');
    addBtn.type = 'button';
    const add = () => {
      const v = arxivInput.value.trim();
      if (!v || !this.active) {
        return;
      }
      addBtn.disabled = true;
      void this.active.fetchArxiv(v).then(p => {
        addBtn.disabled = false;
        if (p) {
          arxivInput.value = '';
        }
      });
    };
    addBtn.addEventListener('click', add);
    arxivInput.addEventListener('keydown', e => {
      if (e.key === 'Enter') {
        e.preventDefault();
        add();
      }
    });
    addRow.append(arxivInput, addBtn);
    this.papersBody = el('div', 'mate-drawer-list');
    secPapers.append(papersHdr, addRow, this.papersBody);

    this.tabPanels.project.append(secFindings, secRuns, secPapers, secNotes, secMods, secNbs);

    const scrollHost = el('div', 'mate-drawer-body');
    scrollHost.append(this.tabPanels.notebook, this.tabPanels.inspect, this.tabPanels.project);

    this.node.append(secTools, tabBar, scrollHost);
    this.syncTabsUI();
    this.refresh();
  }

  activateTab(tab: DrawerTab): void {
    this.currentTab = tab;
    try {
      window.localStorage.setItem(TAB_STORAGE_KEY, tab);
    } catch {
      // ignore
    }
    this.syncTabsUI();
    if (tab === 'inspect' && !this.active?.liveVars().length) {
      this.active?.refreshVars();
    }
  }

  private loadStoredTab(): void {
    try {
      const saved = window.localStorage.getItem(TAB_STORAGE_KEY);
      if (saved === 'notebook' || saved === 'inspect' || saved === 'project') {
        this.currentTab = saved;
      }
    } catch {
      // ignore
    }
  }

  private syncTabsUI(): void {
    (['notebook', 'inspect', 'project'] as DrawerTab[]).forEach(t => {
      this.tabBtns[t].classList.toggle('mate-active', t === this.currentTab);
      this.tabPanels[t].hidden = t !== this.currentTab;
    });
  }

  setNotebook(nb: IDrawerNotebook | null): void {
    this.active = nb;
    this.expandedVars.clear();
    this.refreshNotebook();
    this.refreshNotebooksList();
  }

  refresh(): void {
    this.refreshNotebook();
    this.refreshMemory();
    this.refreshPapers();
    this.refreshNotes();
    this.refreshModulesList();
    this.refreshNotebooksList();
  }

  refreshPapers(): void {
    const list = this.conn.papers;
    this.papersCount.hidden = !list.length;
    this.papersCount.textContent = String(list.length);
    this.papersBody.textContent = '';
    if (!list.length) {
      this.papersBody.append(
        el('div', 'mate-drawer-empty', 'Add one from arXiv here, drop a PDF on the ask line, or use /paper <arXiv id>. Mention it as @papers/name.pdf (#p5 for a page).')
      );
      return;
    }
    for (const p of list) {
      const row = el('div', 'mate-paper');
      row.title = [p.title, p.authors, p.path].filter(Boolean).join('\n');
      const col = el('div', 'mate-outline-col');
      col.append(el('span', 'mate-outline-title', p.title || p.path));
      const sub = [p.authors, p.year, p.pages ? `${p.pages} pages` : ''].filter(Boolean).join(' · ');
      col.append(el('span', 'mate-outline-sub', sub || p.path));
      const acts = el('div', 'mate-paper-actions');
      const mention = el('button', 'mate-link mate-link-strong', 'Mention');
      mention.type = 'button';
      mention.title = `Add @${p.path} to the ask line (add #p5 for a page)`;
      mention.addEventListener('click', () => this.active?.mentionPaper(p.path));
      const open = el('button', 'mate-link', 'Open');
      open.type = 'button';
      open.title = 'Open the PDF in a tab';
      open.addEventListener('click', () => this.openNotebook(p.path));
      acts.append(mention, open);
      row.append(col, acts);
      this.papersBody.append(row);
    }
  }

  /** Findings and Runs, from the project's memory. */
  refreshMemory(): void {
    const { runs, findings } = this.conn.memory;
    const actions = {
      jumpTo: (path: string, cellId?: string) => {
        if (this.active && this.active.path === path && cellId) {
          this.active.jumpToCell(cellId);
        } else {
          this.jumpTo(path, cellId);
        }
      },
      deleteRun: (r: IRun) => this.confirmDelete(`Delete run “${r.name}” from the registry?`, () => this.conn.send({ type: 'run_delete', id: r.id })),
      deleteFinding: (f: IFinding) =>
        this.confirmDelete('Delete this finding? Its line in the lab notes stays.', () => this.conn.send({ type: 'finding_delete', id: f.id }))
    };
    renderFindings(this.findingsBody, findings, actions);
    const flagged = findings.filter(f => f.status !== 'current').length;
    this.findingsCount.hidden = !findings.length;
    this.findingsCount.textContent = flagged ? `${findings.length} · ${flagged} to re-check` : String(findings.length);
    this.findingsCount.classList.toggle('mate-warn', flagged > 0);
    for (const id of [...this.runsView.selected]) {
      if (!runs.some(r => r.id === id)) {
        this.runsView.selected.delete(id);
      }
    }
    renderRuns(this.runsBody, runs, this.runsView, actions, () => this.refreshMemory());
    this.runsCount.hidden = !runs.length;
    this.runsCount.textContent = String(runs.length);
  }

  private confirmDelete(message: string, go: () => void): void {
    void showDialog({
      title: 'Delete',
      body: message,
      buttons: [Dialog.cancelButton(), Dialog.warnButton({ label: 'Delete' })]
    }).then(r => {
      if (r.button.accept) {
        go();
      }
    });
  }

  refreshNotebook(): void {
    this.outlineBody.textContent = '';
    this.ckptsBody.textContent = '';
    this.comparatorHost.textContent = '';
    this.pinsBody.textContent = '';
    this.auditBody.textContent = '';

    if (!this.active) {
      this.lineageBox.hidden = true;
      this.auditBody.hidden = true;
      this.foldAllBtn.hidden = true;
      this.pinsCount.hidden = true;
      this.ckptsCount.hidden = true;
      this.varsCount.hidden = true;
      this.tabBadges.notebook.hidden = true;
      this.tabBadges.inspect.hidden = true;
      this.outlineBody.append(el('div', 'mate-drawer-empty', 'Open a notebook to view its turns and outline.'));
      this.ckptsBody.append(el('div', 'mate-drawer-empty', 'No active notebook.'));
      this.varsBody.textContent = '';
      this.varsBody.append(el('div', 'mate-drawer-empty', 'No active notebook.'));
      this.pinsBody.append(el('div', 'mate-drawer-empty', 'No active notebook.'));
      return;
    }

    // Lineage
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

    // Reproducibility Audit Banner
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

    // Turns & Outline
    const foldInfo = this.active.hasFoldableTurns();
    this.foldAllBtn.hidden = !foldInfo.any;
    this.foldAllBtn.textContent = foldInfo.allFolded ? 'Expand turns' : 'Fold turns';

    const entries = this.active.outline();
    if (!entries.length) {
      this.outlineBody.append(el('div', 'mate-drawer-empty', 'Requests and markdown headings appear here.'));
    } else {
      for (const item of entries) {
        const rowWrap = el('div', `mate-outline-item mate-outline-${item.kind}`);
        const row = el('button', `mate-outline-row mate-outline-${item.kind}`);
        row.type = 'button';
        if (item.kind === 'heading') {
          row.style.paddingLeft = `${Math.min(24, ((item.level || 1) - 1) * 10 + 6)}px`;
          row.append(el('span', 'mate-outline-title', item.title));
          row.addEventListener('click', () => this.active?.jumpToCell(item.cellId));
          rowWrap.append(row);
        } else {
          const bead = el('span', `mate-outline-bead mate-state-${item.state || 'ok'}`);
          const col = el('span', 'mate-outline-col');
          col.append(el('span', 'mate-outline-title', item.title + (item.folded ? ' (folded)' : '')));
          if (item.subtitle) {
            const sub = el('span', 'mate-outline-sub', item.subtitle);
            if (item.prediction) {
              const label = item.prediction === 'open' ? 'prediction open' : VERDICT_LABEL[item.prediction] || item.prediction;
              sub.append(' · ', el('span', `mate-verdict mate-verdict-${item.prediction}`, label));
            }
            col.append(sub);
          }
          row.append(bead, col);
          row.addEventListener('click', () => this.active?.jumpToCell(item.cellId));
          rowWrap.append(row);

          if (item.state !== 'working' && item.state !== 'waiting' && item.state !== 'stopping') {
            const acts = el('div', 'mate-outline-actions');
            if (item.hasAfter) {
              const rw = el('button', 'mate-link', 'Rewind');
              rw.type = 'button';
              rw.title = 'Keep through this turn, delete all later cells/turns, and reset agent context';
              rw.addEventListener('click', e => {
                e.stopPropagation();
                this.active?.rewindAfter(item.cellId);
              });
              acts.append(rw);
            }
            const del = el('button', 'mate-link mate-link-danger', '×');
            del.type = 'button';
            del.title = 'Delete this turn (request + all LLM output cells) and clear polluted agent context';
            del.addEventListener('click', e => {
              e.stopPropagation();
              this.active?.deleteTurn(item.cellId);
            });
            acts.append(del);
            rowWrap.append(acts);
          }
        }
        this.outlineBody.append(rowWrap);
      }
    }

    // Checkpoints Timeline
    const ckpts = this.active.checkpoints();
    this.ckptsCount.hidden = ckpts.length === 0;
    this.ckptsCount.textContent = String(ckpts.length);
    this.tabBadges.notebook.hidden = ckpts.length === 0;
    this.tabBadges.notebook.textContent = String(ckpts.length);

    if (!ckpts.length) {
      this.ckptsBody.append(
        el(
          'div',
          'mate-drawer-empty',
          'Auto-saved before /clean and multi-cell edits, or save manually with + Checkpoint (/checkpoint).'
        )
      );
    } else {
      for (const ck of ckpts) {
        const row = el('div', 'mate-ckpt-card');
        const top = el('div', 'mate-ckpt-top');
        const tag = el(
          'span',
          'mate-ckpt-kind' + (ck.kind === 'auto' ? ' mate-ckpt-auto' : ''),
          ck.kind === 'before_restore' ? 'safety' : ck.kind
        );
        top.append(tag, el('span', 'mate-ckpt-label', ck.label));
        const del = el('button', 'mate-link', '×');
        del.type = 'button';
        del.title = 'Delete checkpoint';
        del.addEventListener('click', () =>
          this.confirmDelete(`Delete checkpoint “${ck.label}”?`, () => this.active?.deleteCheckpoint(ck.id))
        );
        top.append(del);

        const bottom = el('div', 'mate-ckpt-foot');
        bottom.append(el('span', 'mate-ckpt-meta', `${ck.at} · ${ck.cell_count} cells`));
        const acts = el('div', 'mate-ckpt-actions');
        const restoreBtn = el('button', 'mate-link mate-link-strong', 'Restore');
        restoreBtn.type = 'button';
        restoreBtn.title = 'Restore cells & outputs in-place (auto-saves current state first)';
        restoreBtn.addEventListener('click', () => this.active?.restoreCheckpoint(ck.id));
        const forkBtn = el('button', 'mate-link', 'Fork');
        forkBtn.type = 'button';
        forkBtn.title = 'Open this snapshot as a new branched .ipynb tab';
        forkBtn.addEventListener('click', () => this.active?.forkCheckpoint(ck.id));
        acts.append(restoreBtn, forkBtn);
        bottom.append(acts);

        row.append(top, bottom);
        this.ckptsBody.append(row);
      }
    }

    // Live Variables
    this.renderVariables();

    // Pinned Results & A/B Figure Comparator
    const pins = this.active.pins();
    this.pinsCount.hidden = pins.length === 0;
    this.pinsCount.textContent = String(pins.length);

    if (visualPins(pins).length >= 2) {
      const comp = renderFigureComparator(pins, {
        onExpand: (aId, bId, mode) =>
          openComparatorLightbox(pins, {
            initialA: aId,
            initialB: bId,
            initialMode: mode,
            onAskCompare: (a, b, where) => this.active?.compareTwoPins(a, b, where)
          }),
        onAskCompare: (a, b, where) => this.active?.compareTwoPins(a, b, where)
      });
      if (comp) {
        this.comparatorHost.append(comp);
      }
    }

    if (!pins.length) {
      this.pinsBody.append(
        el('div', 'mate-drawer-empty', 'Click Pin under any figure or output to keep it visible and compare A/B.')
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

    // Update Inspect tab badge (! if NaN/Inf present, else pin count or var count)
    const vars = this.active.liveVars();
    const hasNan = vars.some(v => v.detail.includes('[HAS NaN!]') || v.detail.includes('[HAS Inf!]'));
    if (hasNan) {
      this.tabBadges.inspect.hidden = false;
      this.tabBadges.inspect.textContent = '!';
      this.tabBadges.inspect.classList.add('mate-warn');
    } else if (pins.length > 0) {
      this.tabBadges.inspect.hidden = false;
      this.tabBadges.inspect.textContent = String(pins.length);
      this.tabBadges.inspect.classList.remove('mate-warn');
    } else {
      this.tabBadges.inspect.hidden = true;
      this.tabBadges.inspect.classList.remove('mate-warn');
    }
  }

  private renderVariables(): void {
    this.varsBody.textContent = '';
    if (!this.active) {
      return;
    }
    const all = this.active.liveVars();
    this.varsCount.hidden = all.length === 0;
    this.varsCount.textContent = String(all.length);
    this.varsFilterInput.hidden = all.length < 3 && !this.varsFilter;

    if (!all.length) {
      this.varsBody.append(
        el('div', 'mate-drawer-empty', 'Run a code cell to inspect live tensors, arrays, and DataFrames.')
      );
      return;
    }
    const filtered = this.varsFilter
      ? all.filter(
          v =>
            v.name.toLowerCase().includes(this.varsFilter) ||
            v.detail.toLowerCase().includes(this.varsFilter)
        )
      : all;

    if (!filtered.length) {
      this.varsBody.append(el('div', 'mate-drawer-empty', 'No matching variables.'));
      return;
    }

    for (const v of filtered) {
      const wrap = el('div', 'mate-var-row-wrap');
      const row = el('div', 'mate-var-row');
      const hasAlert = v.detail.includes('[HAS NaN!]') || v.detail.includes('[HAS Inf!]');
      const toggleBtn = el('button', 'mate-var-toggle', this.expandedVars.has(v.name) ? '▾' : '▸');
      toggleBtn.type = 'button';
      const nameSpan = el('span', 'mate-var-row-name' + (hasAlert ? ' mate-warn' : ''), v.name);
      const detSpan = el('span', 'mate-var-row-det', v.detail);
      const mentionBtn = el('button', 'mate-link', '@');
      mentionBtn.type = 'button';
      mentionBtn.title = `Insert @${v.name} into the ask line`;
      mentionBtn.addEventListener('click', e => {
        e.stopPropagation();
        this.active?.mentionVar(v.name, 'notebook');
      });
      row.append(toggleBtn, nameSpan, detSpan, mentionBtn);

      const detailBox = el('div', 'mate-var-expanded');
      detailBox.hidden = !this.expandedVars.has(v.name);

      const loadExpanded = () => {
        detailBox.textContent = 'Inspecting…';
        void this.active?.inspectVar(v.name).then(info => {
          detailBox.textContent = '';
          if (!info) {
            detailBox.append(el('div', 'mate-drawer-empty', v.detail));
            return;
          }
          detailBox.append(
            renderVarDetailCard(info, {
              onMention: () => this.active?.mentionVar(v.name, 'notebook'),
              onChat: () => this.active?.mentionVar(v.name, 'chat')
            })
          );
        });
      };

      if (this.expandedVars.has(v.name)) {
        loadExpanded();
      }

      row.addEventListener('click', () => {
        if (this.expandedVars.has(v.name)) {
          this.expandedVars.delete(v.name);
          toggleBtn.textContent = '▸';
          detailBox.hidden = true;
        } else {
          this.expandedVars.add(v.name);
          toggleBtn.textContent = '▾';
          detailBox.hidden = false;
          loadExpanded();
        }
      });

      wrap.append(row, detailBox);
      this.varsBody.append(wrap);
    }
  }

  refreshNotes(): void {
    this.notesPathBadge.textContent = this.conn.notes.path;
    const incoming = this.conn.notes.text;
    const box = this.notesEditor;
    const dirty = this.notesBase !== null && box.value !== this.notesBase;
    if (!this.editingNotes && !dirty) {
      box.value = incoming;
    } else if (this.notesBase !== null && incoming !== this.notesBase) {
      // edited here while the file changed (the agent logged a finding): keep both
      const known = new Set([...this.notesBase.split('\n'), ...box.value.split('\n')]);
      const extra = incoming.split('\n').filter(l => l.trim() && !known.has(l));
      if (extra.length) {
        const [a, b] = [box.selectionStart, box.selectionEnd];
        box.value = box.value.replace(/\n*$/, '\n') + extra.join('\n') + '\n';
        box.setSelectionRange(a, b);
      }
    }
    this.notesBase = incoming;
  }

  refreshModulesList(): void {
    this.modulesBody.textContent = '';
    const mods = this.conn.modules.filter(m => !m.path.endsWith('__init__.py') || m.symbols.length > 0);
    this.modulesCount.hidden = mods.length === 0;
    this.modulesCount.textContent = String(mods.length);
    this.tabBadges.project.hidden = mods.length === 0;
    this.tabBadges.project.textContent = String(mods.length);

    if (!mods.length) {
      this.modulesBody.append(
        el('div', 'mate-drawer-empty', 'Click "Extract to .py" on any cell to create companion or src/ modules.')
      );
      return;
    }

    for (const mod of mods.slice(0, 24)) {
      const wrap = el('div', 'mate-mod-tree-item');
      const row = el('div', 'mate-var-row');
      const hasSyms = mod.symbols.length > 0;
      const isOpen = this.expandedModules.has(mod.path);
      const tog = el('button', 'mate-var-toggle', hasSyms ? (isOpen ? '▾' : '▸') : '·');
      tog.type = 'button';
      const pathSpan = el('span', 'mate-var-row-name', mod.path);
      const metaSpan = el(
        'span',
        'mate-var-row-det',
        hasSyms ? `${mod.symbols.length} sym` : `${mod.lines}L`
      );
      const splitBtn = el('button', 'mate-link', 'Split');
      splitBtn.type = 'button';
      splitBtn.title = `Open ${mod.path} side-by-side next to the active notebook`;
      splitBtn.addEventListener('click', e => {
        e.stopPropagation();
        this.openNotebook(mod.path, { split: true });
      });
      row.append(tog, pathSpan, metaSpan, splitBtn);

      const symBox = el('div', 'mate-mod-syms');
      symBox.hidden = !isOpen;
      for (const s of mod.symbols) {
        const sRow = el('div', 'mate-mod-sym-row');
        const jumpBtn = el('button', 'mate-mod-sym-jump', `${s.signature}`);
        jumpBtn.type = 'button';
        jumpBtn.title = `Open ${mod.path} at line ${s.line} (split-screen)`;
        jumpBtn.addEventListener('click', () => {
          this.openNotebook(mod.path, { split: true, line: s.line });
        });
        const atBtn = el('button', 'mate-link', '@');
        atBtn.type = 'button';
        atBtn.title = `Insert @${mod.path}:${s.name} into the ask line`;
        atBtn.addEventListener('click', () => {
          this.active?.mentionSymbol(mod.path, s.name);
        });
        sRow.append(jumpBtn, atBtn);
        symBox.append(sRow);
      }

      row.addEventListener('click', () => {
        if (!hasSyms) {
          this.openNotebook(mod.path, { split: true });
          return;
        }
        if (this.expandedModules.has(mod.path)) {
          this.expandedModules.delete(mod.path);
          tog.textContent = '▸';
          symBox.hidden = true;
        } else {
          this.expandedModules.add(mod.path);
          tog.textContent = '▾';
          symBox.hidden = false;
        }
      });

      wrap.append(row, symBox);
      this.modulesBody.append(wrap);
    }
  }

  refreshNotebooksList(): void {
    this.notebooksBody.textContent = '';
    const list = this.conn.notebooks.slice(0, 12);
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
    const base = this.notesBase ?? this.conn.notes.text;
    this.conn.notes = { ...this.conn.notes, text: this.notesEditor.value };
    this.notesBase = this.notesEditor.value;
    if (this.conn.send({ type: 'notes_save', text: this.notesEditor.value, base })) {
      this.notesStatus.textContent = 'Saved';
      window.setTimeout(() => {
        if (this.notesStatus.textContent === 'Saved') {
          this.notesStatus.textContent = '';
        }
      }, 1800);
    }
  }
}
