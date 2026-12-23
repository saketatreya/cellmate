/**
 * Checkpoints (save, restore, fork, delete) and forking a notebook at a cell.
 *
 * Part of one notebook's NotebookAgent (agent.ts), which owns the shared state.
 */
import { InputDialog, Notification } from '@jupyterlab/apputils';
import { CodeCell, MarkdownCell } from '@jupyterlab/cells';

import { ICheckpointSummary } from './drawer';
import type { NotebookAgent } from './agent';

export class Snapshots {
  constructor(private readonly agent: NotebookAgent) {}

  checkpoints(): ICheckpointSummary[] {
    return this.agent.checkpointList;
  }

  saveCheckpoint(label?: string, kind: 'manual' | 'auto' = 'manual'): void {
    const nbJson = (this.agent.nb.model as any)?.toJSON?.();
    if (!nbJson || !this.agent.path) {
      return;
    }
    if (kind === 'manual' && !label) {
      const defaultName = `Snapshot (${this.agent.nb.widgets.length} cells)`;
      void InputDialog.getText({
        title: 'Save notebook checkpoint',
        label: 'Checkpoint label:',
        text: defaultName
      }).then(r => {
        if (r.button.accept && r.value?.trim()) {
          this.agent.conn.send({
            type: 'checkpoint_save',
            nb: this.agent.nbid,
            label: r.value.trim(),
            kind: 'manual',
            notebook: (this.agent.nb.model as any)?.toJSON?.()
          });
        }
      });
      return;
    }
    this.agent.conn.send({
      type: 'checkpoint_save',
      nb: this.agent.nbid,
      label: label || 'Checkpoint',
      kind,
      notebook: nbJson
    });
  }

  restoreCheckpoint(id: string): void {
    if (this.agent.turn) {
      Notification.info('Stop the running agent turn before restoring a checkpoint.', { autoClose: 4000 });
      return;
    }
    const curNb = (this.agent.nb.model as any)?.toJSON?.();
    this.agent.conn.send({
      type: 'checkpoint_restore',
      nb: this.agent.nbid,
      id,
      current_notebook: curNb
    });
  }

  forkCheckpoint(id: string): void {
    this.agent.conn.send({ type: 'checkpoint_fork', nb: this.agent.nbid, id });
  }

  deleteCheckpoint(id: string): void {
    this.agent.conn.send({ type: 'checkpoint_delete', nb: this.agent.nbid, id });
  }

  applyRestoredCheckpoint(nbData: any, label: string): void {
    if (!nbData || !Array.isArray(nbData.cells) || !this.agent.nb.model) {
      return;
    }
    const savedCells = nbData.cells.length
      ? nbData.cells
      : [{ cell_type: 'code', source: '', metadata: {}, outputs: [], execution_count: null }];
    const sm = this.agent.nb.model.sharedModel;

    this.agent.nb.deselectAll();
    this.agent.nb.activeCellIndex = 0;

    this.agent.suppressTurnCascade = true;
    try {
      // Insert a temporary guard cell at index 0 so `sm.cells` never empties to 0
      // (avoiding Yjs `Length exceeded!` in JupyterLab's activeCell observers)
      // while clearing all old cell IDs before re-inserting restored cells.
      sm.insertCell(0, { cell_type: 'code', source: '' });
      while (sm.cells.length > 1) {
        sm.deleteCell(sm.cells.length - 1);
      }
      savedCells.forEach((c: any, idx: number) => {
        const src = Array.isArray(c.source) ? c.source.join('') : String(c.source || '');
        const spec: any = {
          cell_type: c.cell_type || 'code',
          source: src,
          metadata: c.metadata || {}
        };
        if (c.id) {
          spec.id = c.id;
        }
        if (c.attachments) {
          spec.attachments = c.attachments;
        }
        if (spec.cell_type === 'code') {
          spec.execution_count = c.execution_count ?? null;
          spec.outputs = Array.isArray(c.outputs) ? c.outputs : [];
        }
        sm.insertCell(idx + 1, spec);
      });
      sm.deleteCell(0);
      this.agent.nb.activeCellIndex = 0;
    } finally {
      this.agent.suppressTurnCascade = false;
    }
    this.agent.timeline.purgeAgentContext();

    this.agent.staleCells.clear();
    this.agent.executedSource.clear();
    this.agent.nb.widgets.forEach((w, idx) => {
      const orig = savedCells[idx];
      if (w.model.type === 'markdown') {
        (w as MarkdownCell).rendered = true;
      } else if (w.model.type === 'code') {
        const cm = (w as CodeCell).model;
        if (orig && Array.isArray(orig.outputs) && cm.outputs.length === 0 && orig.outputs.length > 0) {
          cm.outputs.fromJSON(orig.outputs);
        }
        if (orig && orig.execution_count !== undefined && cm.executionCount === null) {
          cm.executionCount = orig.execution_count;
        }
        if (cm.executionCount !== null) {
          this.agent.executedSource.set(w.model.id, w.model.sharedModel.getSource().trim());
        }
      }
    });
    this.agent.decor.decorateAll();
    this.agent.onChanged();
    Notification.success(`Restored “${label}” (previous state saved in Checkpoints).`, { autoClose: 4500 });
  }

  forkHere(cellId?: string, name?: string): void {
    const anchor = cellId || this.agent.nb.activeCell?.model.id;
    const base = (this.agent.panel.context.path.split('/').pop() || 'notebook').replace(/\.ipynb$/, '');
    const sendFork = (chosenName: string) => {
      const nbJson = (this.agent.nb.model as any)?.toJSON?.();
      this.agent.conn.send({
        type: 'fork',
        nb: this.agent.nbid,
        cell_id: anchor,
        name: chosenName,
        notebook: nbJson
      });
    };
    if (name) {
      sendFork(name);
      return;
    }
    void InputDialog.getText({
      title: 'Fork notebook up to current cell',
      label: 'Branch notebook name:',
      text: `${base}-branch`
    }).then(r => {
      if (r.button.accept && r.value?.trim()) {
        sendFork(r.value.trim());
      }
    });
  }
}
