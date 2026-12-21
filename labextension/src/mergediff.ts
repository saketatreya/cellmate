/**
 * An agent's proposed change to an existing cell, shown inside the cell's own
 * editor as a unified diff (CodeMirror's merge view) with per-hunk Revert
 * controls and collapsed unchanged stretches on long cells.
 */
import { Cell } from '@jupyterlab/cells';
import { getChunks, unifiedMergeView } from '@codemirror/merge';
import { Compartment, StateEffect } from '@codemirror/state';
import { EditorView } from '@codemirror/view';

const slots = new WeakMap<EditorView, Compartment>();

function viewOf(cell: Cell): EditorView | null {
  const ed = cell.editor as any;
  return ed && ed.editor instanceof EditorView ? (ed.editor as EditorView) : null;
}

/** Show the cell's current text as a change from `original`. False if the cell has no editor. */
export function showDiff(cell: Cell, original: string): boolean {
  const view = viewOf(cell);
  if (!view) {
    return false;
  }
  const lineCount = Math.max(original.split('\n').length, view.state.doc.lines);
  const ext = unifiedMergeView({
    original,
    highlightChanges: true,
    gutter: true,
    syntaxHighlightDeletions: true,
    collapseUnchanged: lineCount >= 18 ? { margin: 3, minSize: 8 } : undefined,
    mergeControls: (type, action) => {
      if (type === 'accept') {
        // Whole-cell Accept / Alt+Enter accepts all remaining chunks at once;
        // hiding per-chunk accept keeps only a clean single "Revert hunk" pill.
        const empty = document.createElement('span');
        empty.className = 'mate-chunk-accept-hidden';
        return empty;
      }
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'mate-chunk-revert';
      btn.textContent = 'Revert hunk';
      btn.title = 'Revert just this changed hunk back to your original lines';
      btn.addEventListener('mousedown', e => {
        e.preventDefault();
        e.stopPropagation();
      });
      btn.addEventListener('click', e => {
        e.preventDefault();
        e.stopPropagation();
        action(e);
      });
      return btn;
    }
  });
  let slot = slots.get(view);
  if (!slot) {
    slot = new Compartment();
    slots.set(view, slot);
    view.dispatch({ effects: StateEffect.appendConfig.of(slot.of(ext)) });
  } else {
    view.dispatch({ effects: slot.reconfigure(ext) });
  }
  return true;
}

/** Count remaining changed hunks in a cell's unified merge view. */
export function remainingDiffChunks(cell: Cell): number {
  const view = viewOf(cell);
  if (!view) {
    return 0;
  }
  const info = getChunks(view.state);
  return info ? info.chunks.length : 0;
}

export function hideDiff(cell: Cell): void {
  const view = viewOf(cell);
  const slot = view && slots.get(view);
  if (view && slot) {
    view.dispatch({ effects: slot.reconfigure([]) });
  }
}
