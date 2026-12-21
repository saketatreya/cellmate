/**
 * Where the researcher asks: the line at the end of the notebook ("the next
 * step"), or the same line opened on a cell with Ctrl/Cmd+K ("this cell").
 *
 * It lives inside the notebook's DOM, so it keeps its keys and focus to itself:
 * otherwise command-mode shortcuts (A, B, D D…) would fire while typing, and the
 * notebook would hand focus back to the active cell.
 */
import { Widget } from '@lumino/widgets';

export interface IAskHandlers {
  submit(text: string): void;
  stop(): void;
  openMenu(anchor: HTMLElement): void;
  /** Escape, or ArrowUp in an empty line: back to the notebook. */
  leave(how: 'escape' | 'up'): void;
}

function el<K extends keyof HTMLElementTagNameMap>(tag: K, cls = '', text = ''): HTMLElementTagNameMap[K] {
  const e = document.createElement(tag);
  if (cls) {
    e.className = cls;
  }
  if (text) {
    e.textContent = text;
  }
  return e;
}

export class AskLine extends Widget {
  constructor(private h: IAskHandlers, readonly where: 'end' | 'cell') {
    super();
    this.addClass('mate-ask');
    this.addClass(where === 'end' ? 'mate-ask-end' : 'mate-ask-cell');
    const n = this.node;
    n.setAttribute('data-lm-suppress-shortcuts', '');
    for (const ev of ['keydown', 'keyup', 'keypress', 'focusin', 'focusout', 'mousedown', 'dblclick', 'paste', 'copy', 'cut']) {
      n.addEventListener(ev, e => e.stopPropagation());
    }

    this.bead = el('span', 'mate-bead');
    this.bead.setAttribute('aria-hidden', 'true');
    this.input = el('textarea', 'mate-ask-input');
    this.input.rows = 1;
    this.input.spellcheck = true;
    this.chip = el('button', 'mate-chip');
    this.chip.type = 'button';
    this.chip.title = 'Agent and model';
    this.chipText = el('span', 'mate-chip-model');
    this.chipEffort = el('span', 'mate-chip-effort');
    this.chip.append(this.chipText, this.chipEffort, caret());
    this.stopBtn = el('button', 'mate-stop', 'Stop');
    this.stopBtn.type = 'button';
    this.stopBtn.title = 'Stop the agent and interrupt its running cell';
    this.working = el('span', 'mate-ask-working');
    n.append(this.bead, this.input, this.working, this.chip, this.stopBtn);

    this.input.addEventListener('keydown', e => this.onKey(e));
    this.input.addEventListener('input', () => this.autosize());
    this.input.addEventListener('focus', () => n.classList.add('mate-focus'));
    this.input.addEventListener('blur', () => n.classList.remove('mate-focus'));
    this.chip.addEventListener('click', () => this.h.openMenu(this.chip));
    this.stopBtn.addEventListener('click', () => this.h.stop());
    this.setRunning(false);
  }

  setChoice(agentLabel: string, model: string, effort: string): void {
    this.agentLabel = agentLabel;
    this.chipText.textContent = model;
    this.chipEffort.textContent = effort ? `, ${effort}` : '';
    this.chip.title = `${agentLabel}: ${model}${effort ? `, ${effort}` : ''}. Click to change.`;
    this.updatePlaceholder();
  }

  /** While a turn runs, the line shows what's happening and offers Stop. */
  setRunning(running: boolean, status = ''): void {
    this.running = running;
    this.node.classList.toggle('mate-running', running);
    this.input.disabled = running;
    this.stopBtn.hidden = !running;
    this.chip.hidden = running;
    this.working.textContent = running ? status : '';
    this.updatePlaceholder();
  }

  focusInput(): void {
    this.input.focus();
  }

  get text(): string {
    return this.input.value;
  }

  setText(text: string): void {
    this.input.value = text;
    this.autosize();
  }

  private updatePlaceholder(): void {
    if (this.running) {
      this.input.placeholder = '';
    } else if (this.where === 'end') {
      this.input.placeholder = `Ask ${this.agentLabel} for the next step`;
    } else {
      this.input.placeholder = `Ask ${this.agentLabel} to change this cell, explain it, or build on it`;
    }
  }

  private onKey(e: KeyboardEvent): void {
    if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) {
      e.preventDefault();
      const text = this.input.value.trim();
      if (text && !this.running) {
        this.h.submit(text);
      }
    } else if (e.key === 'Escape') {
      e.preventDefault();
      this.h.leave('escape');
    } else if (e.key === 'ArrowUp' && !this.input.value) {
      e.preventDefault();
      this.h.leave('up');
    }
  }

  private autosize(): void {
    this.input.style.height = 'auto';
    this.input.style.height = `${Math.min(this.input.scrollHeight, 240)}px`;
  }

  private agentLabel = 'Claude';
  private running = false;
  private bead: HTMLSpanElement;
  private input: HTMLTextAreaElement;
  private chip: HTMLButtonElement;
  private chipText: HTMLSpanElement;
  private chipEffort: HTMLSpanElement;
  private stopBtn: HTMLButtonElement;
  private working: HTMLSpanElement;
}

function caret(): SVGSVGElement {
  const ns = 'http://www.w3.org/2000/svg';
  const svg = document.createElementNS(ns, 'svg');
  svg.setAttribute('viewBox', '0 0 10 6');
  svg.setAttribute('width', '9');
  svg.setAttribute('height', '6');
  svg.setAttribute('aria-hidden', 'true');
  svg.classList.add('mate-caret');
  const path = document.createElementNS(ns, 'path');
  path.setAttribute('d', 'M1 1l4 4 4-4');
  path.setAttribute('fill', 'none');
  path.setAttribute('stroke', 'currentColor');
  path.setAttribute('stroke-width', '1.4');
  svg.append(path);
  return svg;
}
