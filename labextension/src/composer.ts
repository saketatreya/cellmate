/**
 * The chat box pinned to the bottom of every notebook.
 */
import { Widget } from '@lumino/widgets';

import { IAgentInfo } from './connection';

export interface IComposerHandlers {
  send(text: string, attached: string[]): void;
  stop(): void;
  agentChanged(agent: string, model: string): void;
  focusNotebook(): void;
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

export class Composer extends Widget {
  constructor(private h: IComposerHandlers) {
    super();
    this.addClass('cc-composer');
    const n = this.node;

    this.bar = el('div', 'cc-bar');
    this.chips = el('div', 'cc-chips');
    const row = el('div', 'cc-row');
    this.input = el('textarea', 'cc-input');
    this.input.rows = 1;
    this.input.spellcheck = true;
    this.agentSel = el('select', 'cc-select cc-agent-select');
    this.agentSel.title = 'Which agent works on this request';
    this.modelSel = el('select', 'cc-select cc-model-select');
    this.modelSel.title = 'Model';
    this.button = el('button', 'cc-send', 'Send');
    this.status = el('div', 'cc-status');

    row.append(this.input, this.agentSel, this.modelSel, this.button);
    // BoxLayout sizes children by their CSS min-height, so track the content's
    // natural height and hand it to the layout whenever it changes.
    this.inner = el('div', 'cc-composer-inner');
    this.inner.append(this.bar, this.chips, row, this.status);
    n.append(this.inner);
    this.resizer = new ResizeObserver(() => this.fitHeight());
    this.resizer.observe(this.inner);

    this.input.addEventListener('keydown', e => this.onKey(e));
    this.input.addEventListener('input', () => this.autosize());
    this.button.addEventListener('click', () => (this.running ? this.h.stop() : this.submit()));
    this.agentSel.addEventListener('change', () => {
      this.fillModels(this.agentSel.value, '');
      this.updatePlaceholder();
      this.h.agentChanged(this.agentSel.value, this.modelSel.value);
    });
    this.modelSel.addEventListener('change', () =>
      this.h.agentChanged(this.agentSel.value, this.modelSel.value)
    );
  }

  get agent(): string {
    return this.agentSel.value || 'claude';
  }

  get model(): string {
    return this.modelSel.value || '';
  }

  get agentLabel(): string {
    return this.agents.find(a => a.id === this.agent)?.label || 'Claude';
  }

  setAgents(agents: IAgentInfo[], agent: string, model: string): void {
    this.agents = agents;
    this.agentSel.textContent = '';
    for (const a of agents) {
      const o = el('option', '', a.available ? a.label : `${a.label} (not installed)`);
      o.value = a.id;
      o.disabled = !a.available;
      this.agentSel.append(o);
    }
    const pick = agents.find(a => a.id === agent && a.available) || agents.find(a => a.available);
    this.agentSel.value = pick ? pick.id : agent;
    this.fillModels(this.agentSel.value, model);
    this.updatePlaceholder();
  }

  private fillModels(agent: string, model: string): void {
    const info = this.agents.find(a => a.id === agent);
    const models = info?.models?.length ? info.models : [{ id: '', label: 'Default' }];
    this.modelSel.textContent = '';
    for (const m of models) {
      const o = el('option', '', m.label);
      o.value = m.id;
      this.modelSel.append(o);
    }
    if (model && !models.some(m => m.id === model)) {
      const o = el('option', '', model);
      o.value = model;
      this.modelSel.append(o);
    }
    this.modelSel.value = model || '';
  }

  private updatePlaceholder(): void {
    this.input.placeholder =
      `Ask ${this.agentLabel} to explore, analyze or plot something here — ` +
      'Enter to send, Shift+Enter for a new line, Ctrl+K from a cell to ask about it';
  }

  setRunning(running: boolean): void {
    this.running = running;
    this.button.textContent = running ? 'Stop' : 'Send';
    this.button.classList.toggle('cc-stop', running);
    this.agentSel.disabled = running;
    this.modelSel.disabled = running;
  }

  setStatus(text: string, kind: '' | 'warn' | 'error' = ''): void {
    this.status.textContent = text;
    this.status.className = `cc-status${kind ? ' cc-' + kind : ''}`;
  }

  focusInput(): void {
    this.input.focus();
  }

  setText(text: string): void {
    this.input.value = text;
    this.autosize();
  }

  /** Attach a cell as context ("about cell [3]"). */
  attach(id: string, label: string): void {
    if (this.attached.has(id)) {
      return;
    }
    this.attached.set(id, label);
    this.renderChips();
  }

  clearAttached(): void {
    this.attached.clear();
    this.renderChips();
  }

  /** A one-line offer above the input (e.g. renaming the notebook). */
  showBar(content: HTMLElement | null): void {
    this.bar.textContent = '';
    if (content) {
      this.bar.append(content);
    }
    this.bar.classList.toggle('cc-hidden', !content);
  }

  private renderChips(): void {
    this.chips.textContent = '';
    for (const [id, label] of this.attached) {
      const chip = el('span', 'cc-chip', `about ${label}`);
      const x = el('button', 'cc-chip-x', '×');
      x.title = 'Remove';
      x.addEventListener('click', () => {
        this.attached.delete(id);
        this.renderChips();
      });
      chip.append(x);
      this.chips.append(chip);
    }
    this.chips.classList.toggle('cc-hidden', this.attached.size === 0);
  }

  private submit(): void {
    const text = this.input.value.trim();
    if (!text) {
      return;
    }
    const attached = [...this.attached.keys()];
    this.h.send(text, attached);
  }

  /** Called by the owner once a request was accepted. */
  sent(): void {
    this.input.value = '';
    this.autosize();
    this.clearAttached();
  }

  private onKey(e: KeyboardEvent): void {
    if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) {
      e.preventDefault();
      e.stopPropagation();
      if (!this.running) {
        this.submit();
      }
    } else if (e.key === 'Escape') {
      e.preventDefault();
      this.h.focusNotebook();
    }
  }

  private autosize(): void {
    this.input.style.height = 'auto';
    this.input.style.height = Math.min(this.input.scrollHeight, 220) + 'px';
  }

  protected onAfterAttach(): void {
    this.autosize();
    this.chips.classList.add('cc-hidden');
    this.bar.classList.add('cc-hidden');
    this.fitHeight();
  }

  private fitHeight(): void {
    const h = Math.ceil(this.inner.getBoundingClientRect().height);
    if (!h || h === this.lastHeight) {
      return;
    }
    this.lastHeight = h;
    this.node.style.minHeight = `${h}px`;
    this.node.style.maxHeight = `${h}px`;
    this.parent?.fit();
  }

  dispose(): void {
    this.resizer.disconnect();
    super.dispose();
  }

  private inner: HTMLDivElement;
  private resizer: ResizeObserver;
  private lastHeight = 0;
  private agents: IAgentInfo[] = [];
  private running = false;
  private attached = new Map<string, string>();
  private input: HTMLTextAreaElement;
  private agentSel: HTMLSelectElement;
  private modelSel: HTMLSelectElement;
  private button: HTMLButtonElement;
  private status: HTMLDivElement;
  private chips: HTMLDivElement;
  private bar: HTMLDivElement;
}
