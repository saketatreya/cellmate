/**
 * @-mention parsing, filtering, and keyboard-navigable autocomplete popover for AskLine.
 *
 * Supports @variable (kernel state), @[N] / @cell (notebook cells), @*.ipynb
 * (prior project notebooks), and @path/to/file (project code, data, papers).
 */

export interface IMentionCandidate {
  kind: 'var' | 'cell' | 'notebook' | 'file';
  /** Token inserted after `@`, e.g. `train_df`, `[3]`, `src/model.py`. */
  token: string;
  label: string;
  detail: string;
  /** Optional cell id when kind === 'cell'. */
  cellId?: string;
}

export interface IMentionQuery {
  /** Index of the `@` character in text. */
  start: number;
  /** Cursor index in text. */
  end: number;
  /** Text typed after `@`. */
  query: string;
}

/** Detect an active `@...` mention right before `cursor`. */
export function activeMentionQuery(text: string, cursor: number): IMentionQuery | null {
  const before = text.slice(0, cursor);
  const m = /(?:^|(?<=[\s([{"']))@([\w./[\]-]*)$/.exec(before);
  if (!m) {
    return null;
  }
  return {
    start: cursor - m[0].length,
    end: cursor,
    query: m[1]
  };
}

/** Score and filter mention candidates against `query`. */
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
  notebook: 'nb',
  file: 'file'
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
      // Keep textarea focused when clicking an option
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
      name.textContent = `@${item.token}`;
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
