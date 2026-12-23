/**
 * Where the researcher asks: the line at the end of the notebook ("the next
 * step"), or the same line opened on a cell with Ctrl/Cmd+K ("this cell").
 *
 * Supports pasting/dropping images (equations, reference plots), @-mention
 * autocomplete (@variable, @[cell], @file, @notebook), and non-blocking prompt
 * queueing while a long experiment cell is running.
 */
import { Widget } from '@lumino/widgets';

import {
  IMentionCandidate,
  IMentionQuery,
  MentionPopup,
  activeMentionQuery,
  activeSlashQuery,
  filterMentions,
  slashCandidates
} from './mentions';
import { IImageAttachment, el } from './util';

export interface IAskHandlers {
  submit(text: string, images: IImageAttachment[]): void;
  stop(): void;
  openMenu(anchor: HTMLElement): void;
  /** Escape, or ArrowUp in an empty line: back to the notebook. */
  leave(how: 'escape' | 'up'): void;
  /** Candidates for `@` autocomplete (kernel variables, cells, project files). */
  mentions?(): Promise<IMentionCandidate[]> | IMentionCandidate[];
  /** A PDF was dropped or pasted: store it under papers/ and mention it. */
  addPdf?(file: File): void;
}

const ALLOWED_IMAGE_TYPES = new Set(['image/png', 'image/jpeg', 'image/webp']);
const isPdf = (f: File) => f.type === 'application/pdf' || /\.pdf$/i.test(f.name);

export class AskLine extends Widget {
  constructor(private h: IAskHandlers, readonly where: 'end' | 'cell' | 'chat', private history: string[] = []) {
    super();
    this.addClass('mate-ask');
    this.addClass(where === 'end' ? 'mate-ask-end' : where === 'chat' ? 'mate-ask-chat' : 'mate-ask-cell');
    const n = this.node;
    n.setAttribute('data-lm-suppress-shortcuts', '');
    for (const ev of ['keydown', 'keyup', 'keypress', 'focusin', 'focusout', 'mousedown', 'dblclick', 'paste', 'copy', 'cut']) {
      n.addEventListener(ev, e => e.stopPropagation());
    }

    this.liveRow = el('div', 'mate-ask-live');
    this.liveRow.hidden = true;
    this.liveDot = el('span', 'mate-live-dot');
    this.working = el('span', 'mate-ask-working');
    this.stopBtn = el('button', 'mate-stop', 'Stop');
    this.stopBtn.type = 'button';
    this.stopBtn.title = 'Stop the agent and interrupt its running cell';
    this.actionBtn = el('button', 'mate-link mate-link-strong mate-live-action');
    this.actionBtn.type = 'button';
    this.actionBtn.hidden = true;
    this.actionBtn.addEventListener('click', () => this.liveAction?.());
    this.liveRow.append(this.liveDot, this.working, this.actionBtn, this.stopBtn);

    this.queueBox = el('div', 'mate-queue');
    this.queueBox.hidden = true;

    this.attachmentsRow = el('div', 'mate-ask-attachments');
    this.attachmentsRow.hidden = true;

    this.bead = el('span', 'mate-bead');
    this.bead.setAttribute('aria-hidden', 'true');
    this.box = el('div', 'mate-ask-box');
    this.input = el('textarea', 'mate-ask-input');
    this.input.rows = 1;
    this.input.spellcheck = true;
    this.chip = el('button', 'mate-chip');
    this.chip.type = 'button';
    this.chip.title = 'Agent and model';
    this.chipText = el('span', 'mate-chip-model');
    this.chipEffort = el('span', 'mate-chip-effort');
    this.chip.append(this.chipText, this.chipEffort, caret());

    this.popup = new MentionPopup(item => this.applyMention(item));
    this.box.append(this.attachmentsRow, this.input, this.chip, this.popup.node);
    n.append(this.liveRow, this.queueBox, this.bead, this.box);

    this.input.addEventListener('keydown', e => this.onKey(e));
    this.input.addEventListener('input', () => {
      this.autosize();
      void this.refreshMentions();
    });
    this.input.addEventListener('click', () => void this.refreshMentions());
    this.input.addEventListener('focus', () => n.classList.add('mate-focus'));
    this.input.addEventListener('blur', () => {
      n.classList.remove('mate-focus');
      window.setTimeout(() => this.popup.hide(), 120);
    });
    this.input.addEventListener('paste', e => this.onPaste(e));
    n.addEventListener('dragover', e => {
      if (e.dataTransfer && Array.from(e.dataTransfer.types).includes('Files')) {
        e.preventDefault();
        n.classList.add('mate-dragover');
      }
    });
    n.addEventListener('dragleave', () => n.classList.remove('mate-dragover'));
    n.addEventListener('drop', e => {
      n.classList.remove('mate-dragover');
      const files = e.dataTransfer?.files;
      if (files && files.length) {
        const imgs = Array.from(files).filter(f => ALLOWED_IMAGE_TYPES.has(f.type));
        const pdfs = Array.from(files).filter(f => isPdf(f));
        if (imgs.length || (pdfs.length && this.h.addPdf)) {
          e.preventDefault();
          e.stopPropagation();
          imgs.forEach(f => this.addImageFile(f));
          pdfs.forEach(f => this.h.addPdf?.(f));
        }
      }
    });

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

  /**
   * While a turn runs, a slim live bar above the input shows status + Stop,
   * while the input stays editable so the researcher can queue follow-up steps.
   * `action` adds a link before Stop (e.g. Show, to scroll to a waiting approval).
   */
  setRunning(
    running: boolean,
    status = '',
    action: { label: string; title: string; run: () => void } | null = null
  ): void {
    this.running = running;
    this.node.classList.toggle('mate-running', running);
    this.liveRow.hidden = !running;
    this.working.textContent = running ? status : '';
    const act = running ? action : null;
    this.liveAction = act ? act.run : null;
    this.actionBtn.hidden = !act;
    if (act) {
      this.actionBtn.textContent = act.label;
      this.actionBtn.title = act.title;
    }
    this.updatePlaceholder();
  }

  setSelectedCount(count: number): void {
    this.selectedCount = count;
    this.updatePlaceholder();
  }

  /** Render queued follow-up prompts waiting on the running turn. */
  renderQueue(
    items: { text: string; images: number }[],
    paused: boolean,
    actions: { runNow: (i: number) => void; edit: (i: number) => void; remove: (i: number) => void }
  ): void {
    this.queueBox.textContent = '';
    this.queueBox.hidden = items.length === 0;
    items.forEach((q, idx) => {
      const row = el('div', 'mate-queue-item');
      const tag = el('span', 'mate-queue-tag', paused && idx === 0 ? 'Paused' : `Queued #${idx + 1}`);
      const body = el('span', 'mate-queue-text', q.text + (q.images ? ` (${q.images} image${q.images > 1 ? 's' : ''})` : ''));
      row.append(tag, body);
      if (paused && idx === 0) {
        const run = el('button', 'mate-link mate-link-strong', 'Send now');
        run.type = 'button';
        run.addEventListener('click', () => actions.runNow(idx));
        row.append(run);
      }
      const edit = el('button', 'mate-link', 'Edit');
      edit.type = 'button';
      edit.addEventListener('click', () => actions.edit(idx));
      const rm = el('button', 'mate-link', 'Remove');
      rm.type = 'button';
      rm.addEventListener('click', () => actions.remove(idx));
      row.append(edit, rm);
      this.queueBox.append(row);
    });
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

  /** Insert text at the cursor (with a space before it if needed) and focus the line. */
  insertText(text: string): void {
    const v = this.input.value;
    const at = this.input.selectionStart ?? v.length;
    const before = v.slice(0, at);
    const pad = before && !/\s$/.test(before) ? ' ' : '';
    this.input.value = before + pad + text + v.slice(at);
    const pos = (before + pad + text).length;
    this.input.focus();
    this.input.setSelectionRange(pos, pos);
    this.autosize();
  }

  get images(): IImageAttachment[] {
    return [...this.attachedImages];
  }

  setImages(imgs: IImageAttachment[]): void {
    this.attachedImages = [...imgs];
    this.renderAttachments();
  }

  addImageAttachment(img: IImageAttachment): void {
    if (this.attachedImages.length >= 6) {
      return;
    }
    this.attachedImages.push(img);
    this.renderAttachments();
  }

  private addImageFile(file: File): void {
    if (!ALLOWED_IMAGE_TYPES.has(file.type) || this.attachedImages.length >= 6) {
      return;
    }
    const reader = new FileReader();
    reader.onload = () => {
      const result = String(reader.result || '');
      const comma = result.indexOf(',');
      if (comma < 0) {
        return;
      }
      const ext = file.type === 'image/jpeg' ? 'jpg' : file.type === 'image/webp' ? 'webp' : 'png';
      const name = file.name && file.name !== 'image.png' ? file.name : `paste-${this.attachedImages.length + 1}.${ext}`;
      this.addImageAttachment({
        name,
        media_type: file.type as IImageAttachment['media_type'],
        data: result.slice(comma + 1)
      });
    };
    reader.readAsDataURL(file);
  }

  private onPaste(e: ClipboardEvent): void {
    const items = e.clipboardData?.items;
    if (!items) {
      return;
    }
    let handledImage = false;
    for (let i = 0; i < items.length; i++) {
      const it = items[i];
      if (it.kind === 'file' && ALLOWED_IMAGE_TYPES.has(it.type)) {
        const f = it.getAsFile();
        if (f) {
          this.addImageFile(f);
          handledImage = true;
        }
      } else if (it.kind === 'file' && it.type === 'application/pdf' && this.h.addPdf) {
        const f = it.getAsFile();
        if (f) {
          this.h.addPdf(f);
          handledImage = true;
        }
      }
    }
    if (handledImage && !e.clipboardData?.getData('text/plain')) {
      e.preventDefault();
    }
  }

  private renderAttachments(): void {
    this.attachmentsRow.textContent = '';
    this.attachmentsRow.hidden = this.attachedImages.length === 0;
    this.attachedImages.forEach((img, idx) => {
      const pill = el('span', 'mate-attachment-pill');
      const thumb = document.createElement('img');
      thumb.className = 'mate-attachment-thumb';
      thumb.src = `data:${img.media_type};base64,${img.data}`;
      thumb.alt = img.name;
      const lbl = el('span', 'mate-attachment-name', img.name);
      const rm = el('button', 'mate-attachment-rm', '×');
      rm.type = 'button';
      rm.title = 'Remove image';
      rm.addEventListener('click', () => {
        this.attachedImages.splice(idx, 1);
        this.renderAttachments();
      });
      pill.append(thumb, lbl, rm);
      this.attachmentsRow.append(pill);
    });
  }

  private async refreshMentions(): Promise<void> {
    const cursor = this.input.selectionStart ?? this.input.value.length;
    const sq = this.where === 'end' ? activeSlashQuery(this.input.value, cursor) : null;
    if (sq) {
      this.mentionQuery = sq;
      this.popup.show(filterMentions(slashCandidates(), sq.query, 9));
      return;
    }
    if (!this.h.mentions) {
      this.popup.hide();
      return;
    }
    const mq = activeMentionQuery(this.input.value, cursor);
    if (!mq) {
      this.mentionQuery = null;
      this.popup.hide();
      return;
    }
    this.mentionQuery = mq;
    const reqId = ++this.mentionSeq;
    const all = await this.h.mentions();
    if (reqId !== this.mentionSeq || !this.mentionQuery) {
      return;
    }
    this.popup.show(filterMentions(all, mq.query, 8));
  }

  private applyMention(item: IMentionCandidate): void {
    const mq = this.mentionQuery;
    if (!mq) {
      return;
    }
    if (item.kind === 'cmd') {
      this.mentionQuery = null;
      // Typed in full (`/clean` then Enter): run it. Picked from a partial (`/cl`): put it in the
      // line to finish, unless it takes no arguments.
      if (item.immediate || this.input.value.trim() === `/${item.token}`) {
        this.input.value = '';
        this.autosize();
        this.h.submit(`/${item.token}`, this.images);
        return;
      }
      const next = `/${item.token} `;
      this.input.value = next;
      this.input.setSelectionRange(next.length, next.length);
      this.autosize();
      this.input.focus();
      return;
    }
    const val = this.input.value;
    const insert = `@${item.token} `;
    this.input.value = val.slice(0, mq.start) + insert + val.slice(mq.end);
    const pos = mq.start + insert.length;
    this.input.setSelectionRange(pos, pos);
    this.mentionQuery = null;
    this.autosize();
    this.input.focus();
  }

  private updatePlaceholder(): void {
    if (this.where === 'chat') {
      this.input.placeholder = this.running
        ? `${this.agentLabel} is answering…`
        : `Ask ${this.agentLabel} anything (@ mention files/vars, paste plots or equations)`;
    } else if (this.running) {
      this.input.placeholder = `Queue the next step while ${this.agentLabel} works (Enter to queue, @ mention, / commands)`;
    } else if (this.where === 'end') {
      this.input.placeholder = `Ask ${this.agentLabel} for the next step (@ files/vars, / commands, paste images)`;
    } else if (this.selectedCount > 1) {
      this.input.placeholder = `Ask ${this.agentLabel} about these ${this.selectedCount} selected cells`;
    } else {
      this.input.placeholder = `Ask ${this.agentLabel} to change this cell, explain it, or build on it`;
    }
  }

  private onKey(e: KeyboardEvent): void {
    if (this.popup.handleKey(e)) {
      return;
    }
    if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) {
      e.preventDefault();
      const text = this.input.value.trim();
      if (text || this.attachedImages.length) {
        this.historyIndex = -1;
        this.draft = '';
        const imgs = this.images;
        this.h.submit(text || 'Analyze the attached image.', imgs);
      }
    } else if (e.key === 'Escape') {
      e.preventDefault();
      this.h.leave('escape');
    } else if (e.altKey && (e.key === 'ArrowUp' || e.key === 'ArrowDown') && this.history.length) {
      e.preventDefault();
      if (e.key === 'ArrowUp') {
        if (this.historyIndex === -1) {
          this.draft = this.input.value;
          this.historyIndex = this.history.length - 1;
        } else if (this.historyIndex > 0) {
          this.historyIndex--;
        }
        this.setText(this.history[this.historyIndex]);
      } else if (this.historyIndex !== -1) {
        if (this.historyIndex < this.history.length - 1) {
          this.historyIndex++;
          this.setText(this.history[this.historyIndex]);
        } else {
          this.historyIndex = -1;
          this.setText(this.draft);
        }
      }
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
  private selectedCount = 1;
  private historyIndex = -1;
  private draft = '';
  private attachedImages: IImageAttachment[] = [];
  private mentionQuery: IMentionQuery | null = null;
  private mentionSeq = 0;
  private popup: MentionPopup;
  private liveRow: HTMLDivElement;
  private liveDot: HTMLSpanElement;
  private queueBox: HTMLDivElement;
  private attachmentsRow: HTMLDivElement;
  private bead: HTMLSpanElement;
  private box: HTMLDivElement;
  private input: HTMLTextAreaElement;
  private chip: HTMLButtonElement;
  private chipText: HTMLSpanElement;
  private chipEffort: HTMLSpanElement;
  private stopBtn: HTMLButtonElement;
  private actionBtn: HTMLButtonElement;
  private liveAction: (() => void) | null = null;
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
