/**
 * @-mention and /-slash-command parsing, filtering, and keyboard-navigable
 * autocomplete popover for AskLine.
 *
 * Supports:
 *  - @variable (kernel state), @[N] (notebook cells), @*.ipynb (prior notebooks), @file
 *  - /verify, /paper, /ablate, /clean, /distill, /fork, /export, /drawer, /reset
 */

export interface IMentionCandidate {
  kind: 'var' | 'cell' | 'symbol' | 'notebook' | 'file' | 'cmd';
  /** Token inserted after `@` or `/` (e.g. `train_df`, `[3]`, `src/model.py:RotaryAttention`, `verify`). */
  token: string;
  label: string;
  detail: string;
  cellId?: string;
  /**
   * Run as soon as it is picked from the menu. Only for commands without arguments: one that
   * takes arguments goes into the line for you to finish, and Enter runs it.
   */
  immediate?: boolean;
}

export interface IMentionQuery {
  mode: 'mention' | 'slash';
  /** Index of `@` or `/` in text. */
  start: number;
  /** Cursor index in text. */
  end: number;
  /** Text typed after `@` or `/`. */
  query: string;
}

export interface ISlashCommand {
  name: string;
  args?: string;
  summary: string;
  immediate?: boolean;
}

export const SLASH_COMMANDS: ISlashCommand[] = [
  {
    name: 'verify',
    args: '[focus]',
    summary: 'Cross-agent peer review of shapes, leakage, NaNs, and assumptions via peek()'
  },
  {
    name: 'plan',
    args: '<request>',
    summary: 'Have the agent propose a plan with a prediction and wait for your Go before running anything'
  },
  {
    name: 'paper',
    args: '[arXiv id] <equation or section>',
    summary: 'Reproduce a paper spec/equation step by step (an arXiv id or URL fetches the PDF into papers/)'
  },
  {
    name: 'ablate',
    args: '<factor>',
    summary: 'Run a controlled ablation against baseline, plot/table comparison, and log finding'
  },
  {
    name: 'clean',
    args: '[instructions]',
    summary: 'Tidy the notebook: drop dead ends, scratch and requests, add headings, run top to bottom (one Undo)'
  },
  {
    name: 'distill',
    summary: 'Synthesize experiments and results so far into a concise markdown summary cell',
    immediate: true
  },
  {
    name: 'extract',
    args: '[module.py]',
    summary: 'Extract functions/classes from active cell(s) to a companion or src/ .py module'
  },
  {
    name: 'modularize',
    args: '[pkg-dir]',
    summary: 'Extract reusable code into src/*.py and open a clean <name>-driver.ipynb (keeps original intact)'
  },
  {
    name: 'fork',
    args: '[branch-name]',
    summary: 'Branch this notebook up to the current cell into a new tab'
  },
  {
    name: 'checkpoint',
    args: '[label]',
    summary: 'Save a restorable notebook snapshot to the Checkpoint Timeline'
  },
  {
    name: 'export',
    args: '[md|py]',
    summary: 'Export a clean Markdown research report (with figures) or runnable .py script'
  },
  {
    name: 'chat',
    args: '[question]',
    summary: 'Open the General Research Chat panel (or send a question there without adding cells)'
  },
  {
    name: 'drawer',
    summary: 'Toggle the right-side Research Drawer (Ctrl/Cmd+Shift+L)',
    immediate: true
  },
  {
    name: 'rewind',
    args: '[N|here]',
    summary: 'Delete the last turn (or last N turns / below active cell) and purge polluted agent context'
  },
  {
    name: 'reset',
    summary: 'Start a fresh agent conversation (keeps cells and kernel state)',
    immediate: true
  }
];

export function slashCandidates(): IMentionCandidate[] {
  return SLASH_COMMANDS.map(c => ({
    kind: 'cmd',
    token: c.name,
    label: c.args ? `/${c.name} ${c.args}` : `/${c.name}`,
    detail: c.summary,
    immediate: c.immediate
  }));
}

/** Detect an active `/command` at the very start of text. */
export function activeSlashQuery(text: string, cursor: number): IMentionQuery | null {
  if (cursor !== text.length) {
    return null;
  }
  const m = /^\/([a-zA-Z]*)$/.exec(text);
  if (!m) {
    return null;
  }
  return { mode: 'slash', start: 0, end: cursor, query: m[1].toLowerCase() };
}

/** Parse a submitted `/cmd [rest]` string if `cmd` is a known slash command. */
export function parseSlashSubmission(text: string): { cmd: string; rest: string } | null {
  const m = /^\/([a-zA-Z]+)(?:\s+([\s\S]*))?$/.exec(text.trim());
  if (!m) {
    return null;
  }
  const cmd = m[1].toLowerCase();
  if (!SLASH_COMMANDS.some(c => c.name === cmd)) {
    return null;
  }
  return { cmd, rest: (m[2] || '').trim() };
}

/** Detect an active `@...` mention right before `cursor`. */
export function activeMentionQuery(text: string, cursor: number): IMentionQuery | null {
  const before = text.slice(0, cursor);
  const m = /(?:^|(?<=[\s([{"']))@([\w./:[\]-]*)$/.exec(before);
  if (!m) {
    return null;
  }
  return {
    mode: 'mention',
    start: cursor - m[0].length,
    end: cursor,
    query: m[1]
  };
}

/** Score and filter mention or slash candidates against `query`. */
export function filterMentions(candidates: IMentionCandidate[], query: string, limit = 10): IMentionCandidate[] {
  const q = query.toLowerCase();
  if (!q) {
    return candidates.slice(0, limit);
  }
  const scored: { score: number; item: IMentionCandidate }[] = [];
  for (const item of candidates) {
    const tok = item.token.toLowerCase();
    const base = tok.split('/').pop() || tok;
    const lbl = item.label.toLowerCase();
    const det = item.detail.toLowerCase();
    let score = -1;
    if (tok === q) {
      score = 100;
    } else if (tok.startsWith(q)) {
      score = 85 - Math.min(20, tok.length - q.length);
    } else if (base.startsWith(q)) {
      score = 75;
    } else if (lbl.startsWith(q)) {
      score = 65;
    } else if (tok.includes(q) || lbl.includes(q)) {
      score = 50;
    } else if (det.includes(q)) {
      score = 30;
    }
    if (score >= 0) {
      scored.push({ score, item });
    }
  }
  scored.sort((a, b) => b.score - a.score);
  return scored.slice(0, limit).map(s => s.item);
}

/** Extract referenced cell markers like `@[3]` or `@cell[deadbeef]` from prompt text. */
export function extractCellReferences(text: string): { numbers: number[]; ids: string[] } {
  const numbers: number[] = [];
  const ids: string[] = [];
  const numRe = /(?:^|(?<=[\s([{"']))@\[(\d+)\]/g;
  let m: RegExpExecArray | null;
  while ((m = numRe.exec(text)) !== null) {
    numbers.push(Number(m[1]));
  }
  const idRe = /(?:^|(?<=[\s([{"']))@cell\[([0-9a-fA-F-]{4,})\]/g;
  while ((m = idRe.exec(text)) !== null) {
    ids.push(m[1]);
  }
  return { numbers, ids };
}

const KIND_TAG: Record<IMentionCandidate['kind'], string> = {
  var: 'var',
  cell: 'cell',
  symbol: 'sym',
  notebook: 'nb',
  file: 'file',
  cmd: 'cmd'
};

export class MentionPopup {
  readonly node: HTMLDivElement;
  private items: IMentionCandidate[] = [];
  private activeIndex = 0;
  private openState = false;

  constructor(private onPick: (item: IMentionCandidate) => void) {
    this.node = document.createElement('div');
    this.node.className = 'mate-mentions';
    this.node.hidden = true;
    this.node.addEventListener('mousedown', e => {
      e.preventDefault();
      e.stopPropagation();
    });
  }

  get isOpen(): boolean {
    return this.openState && this.items.length > 0;
  }

  show(items: IMentionCandidate[]): void {
    this.items = items;
    if (!items.length) {
      this.hide();
      return;
    }
    if (this.activeIndex >= items.length) {
      this.activeIndex = 0;
    }
    this.openState = true;
    this.node.hidden = false;
    this.render();
  }

  hide(): void {
    this.openState = false;
    this.items = [];
    this.activeIndex = 0;
    this.node.hidden = true;
    this.node.textContent = '';
  }

  handleKey(e: KeyboardEvent): boolean {
    if (!this.isOpen) {
      return false;
    }
    if (e.key === 'ArrowDown') {
      e.preventDefault();
      this.activeIndex = (this.activeIndex + 1) % this.items.length;
      this.render();
      return true;
    }
    if (e.key === 'ArrowUp') {
      e.preventDefault();
      this.activeIndex = (this.activeIndex - 1 + this.items.length) % this.items.length;
      this.render();
      return true;
    }
    if (e.key === 'Enter' || e.key === 'Tab') {
      e.preventDefault();
      const chosen = this.items[this.activeIndex];
      if (chosen) {
        this.onPick(chosen);
      }
      this.hide();
      return true;
    }
    if (e.key === 'Escape') {
      e.preventDefault();
      this.hide();
      return true;
    }
    return false;
  }

  private render(): void {
    this.node.textContent = '';
    this.items.forEach((item, idx) => {
      const row = document.createElement('div');
      row.className = 'mate-mention-item' + (idx === this.activeIndex ? ' mate-active' : '');
      const badge = document.createElement('span');
      badge.className = `mate-mention-kind mate-kind-${item.kind}`;
      badge.textContent = KIND_TAG[item.kind];
      const name = document.createElement('span');
      name.className = 'mate-mention-label';
      name.textContent = item.kind === 'cmd' ? item.label : `@${item.token}`;
      const detail = document.createElement('span');
      detail.className = 'mate-mention-detail';
      detail.textContent = item.detail;
      row.append(badge, name, detail);
      row.addEventListener('mouseenter', () => {
        this.activeIndex = idx;
        for (let i = 0; i < this.node.children.length; i++) {
          this.node.children[i].classList.toggle('mate-active', i === idx);
        }
      });
      row.addEventListener('click', () => {
        this.onPick(item);
        this.hide();
      });
      this.node.append(row);
    });
  }
}

/** An arXiv id or URL in text (`1706.03762`, `arxiv.org/abs/2401.01234v2`, `arxiv:hep-th/9901001`). */
export function arxivIdIn(text: string): { id: string; match: string } | null {
  const m = /(?:https?:\/\/)?(?:www\.)?(?:arxiv\.org\/(?:abs|pdf)\/|arxiv:)?(\d{4}\.\d{4,5}(?:v\d+)?|[a-z-]+(?:\.[A-Z]{2})?\/\d{7}(?:v\d+)?)(?:\.pdf)?/i.exec(text || '');
  return m ? { id: m[1], match: m[0] } : null;
}
