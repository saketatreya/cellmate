/**
 * An agent's proposed change to an existing cell, shown inside the cell's own
 * editor as a unified diff (CodeMirror's merge view) until it's accepted or
 * rejected.
 */
import { Cell } from '@jupyterlab/cells';
import { unifiedMergeView } from '@codemirror/merge';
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
  const ext = unifiedMergeView({
    original,
    mergeControls: false,
    highlightChanges: true,
    gutter: true,
    syntaxHighlightDeletions: true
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

export function hideDiff(cell: Cell): void {
  const view = viewOf(cell);
  const slot = view && slots.get(view);
  if (view && slot) {
    view.dispatch({ effects: slot.reconfigure([]) });
  }
}
