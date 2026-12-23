/**
 * Pinned results and the A/B comparator.
 *
 * Part of one notebook's NotebookAgent (agent.ts), which owns the shared state.
 */
import { Notification } from '@jupyterlab/apputils';
import { CodeCell } from '@jupyterlab/cells';
import { UUID } from '@lumino/coreutils';

import { IImageAttachment, IPinnedItem, outputsText } from './util';
import type { NotebookAgent } from './agent';

export class Pinboard {
  constructor(private readonly agent: NotebookAgent) {}

  compareTwoPins(pinA: IPinnedItem, pinB: IPinnedItem, where: 'notebook' | 'chat'): void {
    const imgs: IImageAttachment[] = [];
    const refs: string[] = [];
    for (const [tag, pin] of [['A', pinA], ['B', pinB]] as const) {
      const cell = this.agent.cellById(pin.cellId);
      if (cell) {
        const idx = this.agent.nb.widgets.indexOf(cell);
        const num =
          cell.model.type === 'code' && (cell as CodeCell).model.executionCount
            ? (cell as CodeCell).model.executionCount
            : idx + 1;
        refs.push(`@[${num}]`);
      }
      if (
        pin.kind === 'image' &&
        (pin.mime === 'image/png' || pin.mime === 'image/jpeg' || pin.mime === 'image/webp')
      ) {
        imgs.push({
          name: `${tag}-${pin.label.replace(/[^a-zA-Z0-9._-]+/g, '_')}.png`,
          media_type: pin.mime,
          data: pin.content
        });
      }
    }
    const promptPrefix = `Compare Figure A (${pinA.label}) vs Figure B (${pinB.label}) ${refs.join(' ')}: `;
    if (where === 'chat') {
      this.agent.hooks.prefillChat?.(promptPrefix, imgs);
    } else {
      imgs.forEach(img => this.agent.askLine.addImageAttachment(img));
      this.agent.askLine.setText(promptPrefix);
      this.agent.focusEnd();
    }
  }

  pins(): IPinnedItem[] {
    const list = this.agent.nbMeta().pins;
    return Array.isArray(list) ? list : [];
  }

  extractPinnable(cell: CodeCell): Omit<IPinnedItem, 'id' | 'created'> | null {
    const outputs = cell.model.outputs.toJSON() as any[];
    const idx = this.agent.nb.widgets.indexOf(cell);
    const num = cell.model.executionCount ?? idx + 1;
    const firstLine = cell.model.sharedModel.getSource().trim().split('\n')[0] || 'output';
    const label = `[${num}] ${firstLine.slice(0, 36)}`;
    for (const o of outputs) {
      const data = o.data || {};
      for (const mime of ['image/png', 'image/jpeg', 'image/webp']) {
        if (data[mime]) {
          const raw = Array.isArray(data[mime]) ? data[mime].join('') : String(data[mime]);
          return { cellId: cell.model.id, label, kind: 'image', mime, content: raw.replace(/\s+/g, '') };
        }
      }
      if (data['image/svg+xml']) {
        const svg = Array.isArray(data['image/svg+xml']) ? data['image/svg+xml'].join('') : String(data['image/svg+xml']);
        return { cellId: cell.model.id, label, kind: 'svg', mime: 'image/svg+xml', content: svg };
      }
    }
    const text = outputsText(outputs);
    if (text && !outputs.some(o => o.output_type === 'error')) {
      return { cellId: cell.model.id, label, kind: 'text', mime: 'text/plain', content: text.slice(0, 1200) };
    }
    return null;
  }

  togglePin(cell: CodeCell): void {
    const cur = this.pins();
    const existing = cur.findIndex(p => p.cellId === cell.model.id);
    if (existing >= 0) {
      const next = cur.filter((_, i) => i !== existing);
      this.agent.setNbMeta({ pins: next.length ? next : undefined });
      this.agent.decor.updateOutputActions(cell);
      this.agent.onChanged();
      return;
    }
    const item = this.extractPinnable(cell);
    if (!item) {
      return;
    }
    const pin: IPinnedItem = { ...item, id: UUID.uuid4().slice(0, 8), created: Date.now() };
    this.agent.setNbMeta({ pins: [...cur, pin] });
    this.agent.decor.updateOutputActions(cell);
    this.agent.onChanged();
    Notification.info('Pinned to Research Drawer (Ctrl/Cmd+Shift+L).', { autoClose: 2500 });
  }

  unpin(pinId: string): void {
    const next = this.pins().filter(p => p.id !== pinId);
    this.agent.setNbMeta({ pins: next.length ? next : undefined });
    this.agent.decor.decorateAll();
    this.agent.onChanged();
  }

  comparePin(pin: IPinnedItem): void {
    const cell = this.agent.cellById(pin.cellId);
    let ref = '';
    if (cell) {
      const idx = this.agent.nb.widgets.indexOf(cell);
      const num = cell.model.type === 'code' && (cell as CodeCell).model.executionCount
        ? (cell as CodeCell).model.executionCount
        : idx + 1;
      ref = `@[${num}] `;
    }
    if (pin.kind === 'image' && (pin.mime === 'image/png' || pin.mime === 'image/jpeg' || pin.mime === 'image/webp')) {
      this.agent.askLine.addImageAttachment({
        name: `${pin.label.replace(/[^a-zA-Z0-9._-]+/g, '_')}.png`,
        media_type: pin.mime,
        data: pin.content
      });
    }
    const cur = this.agent.askLine.text;
    if (ref && !cur.includes(ref.trim())) {
      this.agent.askLine.setText((cur ? `${cur} ` : '') + ref);
    }
    this.agent.focusEnd();
  }
}
