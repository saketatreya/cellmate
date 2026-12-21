/**
 * Highlight-to-Ask floating pill on cell outputs & rendered Markdown, plus
 * Alt+drag (or 1-click "Crop & Ask") rectangular region cropping on plots.
 */
import { IImageAttachment, el } from './util.js';

export interface ISelectionCallbacks {
  resolveCellId: (node: Node) => { cellId: string; cellNum: number } | null;
  askInline: (cellId: string, quotedText: string, image?: IImageAttachment) => void;
  askChat: (cellId: string, cellNum: number, quotedText: string, image?: IImageAttachment) => void;
}

export function formatQuotedSelection(raw: string, maxChars = 700): string {
  const trimmed = raw.trim();
  const clipped = trimmed.length > maxChars ? trimmed.slice(0, maxChars - 1) + '…' : trimmed;
  return clipped
    .split('\n')
    .map(ln => `> ${ln}`)
    .join('\n');
}

export class SelectionAskController {
  private pill: HTMLDivElement | null = null;
  private cropCleanup: (() => void) | null = null;
  private checkTimer: number | null = null;
  private onDocMouseUp: (e: MouseEvent) => void;
  private onDocMouseDown: (e: MouseEvent) => void;
  private onDocKeyDown: (e: KeyboardEvent) => void;
  private onScroll: () => void;

  constructor(private root: HTMLElement, private cb: ISelectionCallbacks) {
    this.onDocMouseUp = () => {
      if (this.checkTimer !== null) {
        window.clearTimeout(this.checkTimer);
      }
      this.checkTimer = window.setTimeout(() => this.inspectSelection(), 30);
    };
    this.onDocMouseDown = (e: MouseEvent) => {
      const t = e.target as HTMLElement | null;
      if (!t) {
        return;
      }
      if (this.pill && this.pill.contains(t)) {
        return;
      }
      this.hidePill();
      // Alt+drag directly on an output plot image starts rectangular region cropping
      if (e.altKey && e.button === 0 && t.tagName === 'IMG' && this.root.contains(t) && t.closest('.jp-OutputArea')) {
        const info = this.cb.resolveCellId(t);
        if (info) {
          e.preventDefault();
          e.stopPropagation();
          this.beginImageCrop(t as HTMLImageElement, info.cellId, info.cellNum, e);
        }
      }
    };
    this.onDocKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        this.hidePill();
        this.cancelCrop();
      }
    };
    this.onScroll = () => {
      this.hidePill();
    };

    document.addEventListener('mouseup', this.onDocMouseUp, true);
    document.addEventListener('mousedown', this.onDocMouseDown, true);
    document.addEventListener('keydown', this.onDocKeyDown, true);
    this.root.addEventListener('scroll', this.onScroll, true);
  }

  /** Trigger interactive region cropping from a plot cell's "Crop & Ask" action. */
  startInteractiveCrop(img: HTMLImageElement, cellId: string, cellNum: number): void {
    this.hidePill();
    this.beginImageCrop(img, cellId, cellNum);
  }

  dispose(): void {
    this.hidePill();
    this.cancelCrop();
    if (this.checkTimer !== null) {
      window.clearTimeout(this.checkTimer);
    }
    document.removeEventListener('mouseup', this.onDocMouseUp, true);
    document.removeEventListener('mousedown', this.onDocMouseDown, true);
    document.removeEventListener('keydown', this.onDocKeyDown, true);
    this.root.removeEventListener('scroll', this.onScroll, true);
  }

  private inspectSelection(): void {
    const sel = window.getSelection();
    if (!sel || sel.isCollapsed || sel.rangeCount === 0) {
      return;
    }
    const text = sel.toString().trim();
    if (text.length < 3) {
      return;
    }
    const range = sel.getRangeAt(0);
    const anchor = range.commonAncestorContainer;
    const hostEl = anchor.nodeType === Node.ELEMENT_NODE ? (anchor as HTMLElement) : anchor.parentElement;
    if (!hostEl || !this.root.contains(hostEl)) {
      return;
    }
    // Only show on cell outputs and rendered Markdown (never inside CodeMirror editors or input controls)
    if (
      hostEl.closest('.cm-editor, .mate-ask, .mate-bar, input, textarea') ||
      !hostEl.closest('.jp-OutputArea, .jp-RenderedMarkdown, .jp-MarkdownOutput')
    ) {
      return;
    }
    const info = this.cb.resolveCellId(hostEl);
    if (!info) {
      return;
    }
    const rect = range.getBoundingClientRect();
    if (!rect.width && !rect.height) {
      return;
    }
    const quoted = formatQuotedSelection(text);
    this.showPill(rect, info.cellId, info.cellNum, quoted);
  }

  private showPill(
    rect: DOMRect,
    cellId: string,
    cellNum: number,
    quoted: string,
    image?: IImageAttachment
  ): void {
    this.hidePill();
    const pill = el('div', 'mate-sel-pill');
    pill.setAttribute('data-lm-suppress-shortcuts', '');
    pill.addEventListener('mousedown', e => {
      e.preventDefault();
      e.stopPropagation();
    });

    const inlineBtn = el('button', 'mate-sel-btn mate-sel-primary', 'Ask inline');
    inlineBtn.type = 'button';
    inlineBtn.addEventListener('click', e => {
      e.stopPropagation();
      this.hidePill();
      this.cancelCrop();
      window.getSelection()?.removeAllRanges();
      this.cb.askInline(cellId, quoted, image);
    });

    const chatBtn = el('button', 'mate-sel-btn', 'Ask in Chat');
    chatBtn.type = 'button';
    chatBtn.addEventListener('click', e => {
      e.stopPropagation();
      this.hidePill();
      this.cancelCrop();
      window.getSelection()?.removeAllRanges();
      this.cb.askChat(cellId, cellNum, quoted, image);
    });

    pill.append(inlineBtn, chatBtn);
    if (image) {
      const cancelBtn = el('button', 'mate-sel-btn mate-sel-muted', '×');
      cancelBtn.type = 'button';
      cancelBtn.title = 'Cancel crop';
      cancelBtn.addEventListener('click', e => {
        e.stopPropagation();
        this.hidePill();
        this.cancelCrop();
      });
      pill.append(cancelBtn);
    }

    document.body.append(pill);
    this.pill = pill;

    const top = Math.max(8, rect.top - 36);
    const left = Math.max(8, Math.min(rect.left + rect.width / 2 - pill.offsetWidth / 2, window.innerWidth - pill.offsetWidth - 8));
    pill.style.top = `${top}px`;
    pill.style.left = `${left}px`;
  }

  private hidePill(): void {
    if (this.pill) {
      this.pill.remove();
      this.pill = null;
    }
  }

  private cancelCrop(): void {
    if (this.cropCleanup) {
      const fn = this.cropCleanup;
      this.cropCleanup = null;
      fn();
    }
  }

  private beginImageCrop(
    img: HTMLImageElement,
    cellId: string,
    cellNum: number,
    initialDown?: MouseEvent
  ): void {
    this.cancelCrop();
    const imgRect = img.getBoundingClientRect();
    if (imgRect.width < 24 || imgRect.height < 24) {
      return;
    }

    const overlay = el('div', 'mate-crop-overlay');
    overlay.style.top = `${imgRect.top}px`;
    overlay.style.left = `${imgRect.left}px`;
    overlay.style.width = `${imgRect.width}px`;
    overlay.style.height = `${imgRect.height}px`;

    const hint = el('div', 'mate-crop-hint', 'Drag across plot region to crop & ask (Esc to cancel)');
    const box = el('div', 'mate-crop-box');
    box.hidden = true;
    overlay.append(hint, box);
    document.body.append(overlay);

    let dragging = false;
    let startX = 0;
    let startY = 0;

    const clampX = (clientX: number) => Math.max(0, Math.min(imgRect.width, clientX - imgRect.left));
    const clampY = (clientY: number) => Math.max(0, Math.min(imgRect.height, clientY - imgRect.top));

    const startAt = (e: MouseEvent) => {
      dragging = true;
      hint.hidden = true;
      startX = clampX(e.clientX);
      startY = clampY(e.clientY);
      box.hidden = false;
      box.style.left = `${startX}px`;
      box.style.top = `${startY}px`;
      box.style.width = '0px';
      box.style.height = '0px';
    };

    const onMove = (e: MouseEvent) => {
      if (!dragging) {
        return;
      }
      const curX = clampX(e.clientX);
      const curY = clampY(e.clientY);
      const x = Math.min(startX, curX);
      const y = Math.min(startY, curY);
      const w = Math.abs(curX - startX);
      const h = Math.abs(curY - startY);
      box.style.left = `${x}px`;
      box.style.top = `${y}px`;
      box.style.width = `${w}px`;
      box.style.height = `${h}px`;
    };

    const onUp = (e: MouseEvent) => {
      if (!dragging) {
        return;
      }
      dragging = false;
      const curX = clampX(e.clientX);
      const curY = clampY(e.clientY);
      const x = Math.min(startX, curX);
      const y = Math.min(startY, curY);
      const w = Math.abs(curX - startX);
      const h = Math.abs(curY - startY);
      if (w < 12 || h < 12) {
        this.cancelCrop();
        return;
      }
      const cropped = this.cropImageToAttachment(img, imgRect, x, y, w, h, cellNum);
      if (!cropped) {
        this.cancelCrop();
        return;
      }
      const boxRect = box.getBoundingClientRect();
      this.showPill(boxRect, cellId, cellNum, '', cropped);
    };

    const onOverlayDown = (e: MouseEvent) => {
      if (e.button !== 0) {
        return;
      }
      e.preventDefault();
      e.stopPropagation();
      startAt(e);
    };

    overlay.addEventListener('mousedown', onOverlayDown);
    window.addEventListener('mousemove', onMove, true);
    window.addEventListener('mouseup', onUp, true);

    this.cropCleanup = () => {
      overlay.removeEventListener('mousedown', onOverlayDown);
      window.removeEventListener('mousemove', onMove, true);
      window.removeEventListener('mouseup', onUp, true);
      overlay.remove();
    };

    if (initialDown) {
      startAt(initialDown);
    }
  }

  private cropImageToAttachment(
    img: HTMLImageElement,
    rect: DOMRect,
    x: number,
    y: number,
    w: number,
    h: number,
    cellNum: number
  ): IImageAttachment | null {
    try {
      const scaleX = (img.naturalWidth || rect.width) / rect.width;
      const scaleY = (img.naturalHeight || rect.height) / rect.height;
      const sx = Math.round(x * scaleX);
      const sy = Math.round(y * scaleY);
      const sw = Math.max(1, Math.round(w * scaleX));
      const sh = Math.max(1, Math.round(h * scaleY));
      const canvas = document.createElement('canvas');
      canvas.width = sw;
      canvas.height = sh;
      const ctx = canvas.getContext('2d');
      if (!ctx) {
        return null;
      }
      ctx.drawImage(img, sx, sy, sw, sh, 0, 0, sw, sh);
      const dataUrl = canvas.toDataURL('image/png');
      const comma = dataUrl.indexOf(',');
      if (comma < 0) {
        return null;
      }
      return {
        name: `cell-${cellNum}-crop.png`,
        media_type: 'image/png',
        data: dataUrl.slice(comma + 1)
      };
    } catch {
      return null;
    }
  }
}
