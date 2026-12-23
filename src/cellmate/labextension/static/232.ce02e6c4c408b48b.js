"use strict";(self.rspackChunkcellmate=self.rspackChunkcellmate||[]).push([[232],{475(o,e,r){var a=r(601),t=r.n(a),i=r(314),n=(r.n(i))()(t());n.push([o.id,`/*
 * cellmate: the agent and research workbench as part of the notebook.
 *
 * One mark of its own: the thread. A request and the cells its turn made share a
 * line in the margin, starting at the request's bead; the bead says how the turn
 * is going. Everything else is JupyterLab's own look, through its theme variables
 * (so light, dark and custom themes all apply).
 */

:root {
  /* where the thread runs: in the prompt column, clear of "[12]:" */
  --mate-thread-x: calc(var(--jp-cell-padding) + var(--jp-cell-collapser-width) + 12px);
  --mate-bead: 9px;
  --mate-line: var(--jp-border-color1);
  --mate-live: var(--jp-brand-color1);
  --mate-gutter: calc(var(--jp-cell-collapser-width) + var(--jp-cell-prompt-width));
}

/* ---- the thread & turn folding ------------------------------------------------ */

.jp-Notebook .jp-Cell.mate-folded-cell {
  display: none !important;
}

.jp-Notebook .jp-Cell.mate-thread,
.jp-Notebook .jp-Cell.mate-target-live {
  position: relative;
}

.jp-Notebook .jp-Cell.mate-thread::before {
  content: '';
  position: absolute;
  left: calc(var(--mate-thread-x) - 0.75px);
  width: 1.5px;
  top: 0;
  bottom: 0;
  border-radius: 1px;
  background: var(--mate-line);
  pointer-events: none;
}

/* the request: the line starts at its bead */
.jp-Notebook .jp-Cell.mate-request::before {
  top: 17px;
}

/* the turn's last cell: the line stops short of the next cell */
.jp-Notebook .jp-Cell.mate-thread.mate-thread-end::before {
  bottom: 8px;
}

.jp-Notebook .jp-Cell.mate-request.mate-thread-end::before {
  display: none;
}

.jp-Notebook .jp-Cell.mate-thread-live::before {
  background: color-mix(in srgb, var(--mate-live) 60%, transparent);
}

/* the bead */
.jp-Notebook .jp-Cell.mate-request::after {
  content: '';
  position: absolute;
  box-sizing: border-box;
  left: calc(var(--mate-thread-x) - var(--mate-bead) / 2);
  top: 13px;
  width: var(--mate-bead);
  height: var(--mate-bead);
  border-radius: 50%;
  background: var(--jp-ui-font-color2);
  pointer-events: none;
}

.jp-Notebook .jp-Cell.mate-verify-request::after {
  border-radius: 2px;
}

.jp-Notebook .jp-Cell.mate-state-draft::after,
.jp-Notebook .jp-Cell.mate-state-stopped::after,
.jp-Notebook .jp-Cell.mate-state-undone::after {
  background: var(--jp-layout-color0);
  border: 1.5px solid var(--jp-ui-font-color3);
}

.jp-Notebook .jp-Cell.mate-state-working::after {
  background: var(--mate-live);
}

.jp-Notebook .jp-Cell.mate-state-waiting::after {
  background: var(--jp-warn-color1);
}

.jp-Notebook .jp-Cell.mate-state-stopping::after {
  background: var(--jp-ui-font-color3);
}

.jp-Notebook .jp-Cell.mate-state-error::after {
  background: var(--jp-error-color1);
}

@media (prefers-reduced-motion: no-preference) {
  .jp-Notebook .jp-Cell.mate-state-working::after,
  .mate-ask.mate-running .mate-live-dot {
    animation: mate-pulse 1.6s ease-out infinite;
  }
}

@keyframes mate-pulse {
  0% {
    box-shadow: 0 0 0 0 color-mix(in srgb, var(--mate-live) 45%, transparent);
  }

  100% {
    box-shadow: 0 0 0 7px color-mix(in srgb, var(--mate-live) 0%, transparent);
  }
}

/* the cell being worked on from a Ctrl/Cmd+K request */
.jp-Notebook .jp-Cell.mate-target-live::before {
  content: '';
  position: absolute;
  left: calc(var(--mate-thread-x) - 0.75px);
  width: 1.5px;
  top: 6px;
  bottom: 6px;
  border-radius: 1px;
  background: var(--mate-live);
  pointer-events: none;
}

/* the request reads as the researcher's own words, not as a document heading */
.jp-Notebook .jp-Cell.mate-request .jp-MarkdownOutput {
  font-weight: 500;
  color: var(--jp-content-font-color0);
}

.jp-Notebook .jp-Cell.mate-request .jp-MarkdownOutput img {
  max-height: 180px;
  border: var(--jp-border-width) solid var(--jp-border-color2);
  border-radius: 3px;
  margin-top: 4px;
}

.jp-Notebook .jp-Cell.mate-request .jp-MarkdownOutput > :last-child {
  margin-bottom: 0;
}

/* ---- header and footer slots ------------------------------------------------- */

.jp-Cell > .jp-CellHeader:has(> .mate-bar, > .mate-ask, > .mate-helper-stub),
.jp-Cell > .jp-CellFooter:has(> .mate-meta, > .mate-mod-cards, > .mate-fix, > .mate-out-actions, > .mate-changed, > .mate-steps, > .mate-bar) {
  height: auto;
}

/* ---- where you ask ----------------------------------------------------------- */

.mate-ask {
  display: grid;
  grid-template-columns: var(--mate-gutter) minmax(0, 1fr);
  position: relative;
  align-items: start;
  font-family: var(--jp-ui-font-family);
}

.mate-ask-end {
  margin: 6px calc(var(--jp-notebook-padding) + var(--jp-cell-padding)) 40vh;
}

.mate-ask-cell {
  margin: 2px 0 6px;
}

.mate-ask.mate-dragover .mate-ask-box {
  border-color: var(--mate-live);
  background: color-mix(in srgb, var(--mate-live) 5%, var(--jp-cell-editor-background));
}

/* non-blocking live status strip & queued follow-ups above the input */
.mate-ask-live,
.mate-queue {
  grid-column: 2;
  margin-bottom: 5px;
}

.mate-ask-live {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 3px 6px 3px 8px;
  border-left: 2px solid var(--mate-live);
  background: color-mix(in srgb, var(--mate-live) 6%, transparent);
  color: var(--jp-ui-font-color2);
  font-size: var(--jp-ui-font-size1);
  line-height: 20px;
}

.mate-ask-live[hidden],
.mate-queue[hidden],
.mate-ask-attachments[hidden],
.mate-mentions[hidden] {
  display: none !important;
}

.mate-live-dot {
  width: 7px;
  height: 7px;
  border-radius: 50%;
  background: var(--mate-live);
  flex: none;
}

.mate-ask-working {
  flex: 1 1 auto;
  min-width: 0;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.mate-queue {
  display: flex;
  flex-direction: column;
  gap: 3px;
}

.mate-queue-item {
  display: flex;
  align-items: center;
  gap: 10px;
  padding: 3px 8px;
  border: var(--jp-border-width) solid var(--jp-border-color2);
  background: var(--jp-layout-color1);
  font-size: var(--jp-ui-font-size1);
  color: var(--jp-ui-font-color1);
}

.mate-queue-tag {
  font-size: var(--jp-ui-font-size0);
  color: var(--jp-brand-color1);
  font-weight: 600;
  flex: none;
}

.mate-queue-text {
  flex: 1 1 auto;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.mate-bead {
  grid-column: 1;
  box-sizing: border-box;
  margin: calc(var(--jp-code-padding) + 7px) 0 0 calc(var(--mate-thread-x) - var(--jp-cell-padding) - var(--mate-bead) / 2);
  width: var(--mate-bead);
  height: var(--mate-bead);
  border-radius: 50%;
  border: 1.5px solid var(--jp-ui-font-color3);
  background: var(--jp-layout-color0);
}

.mate-ask.mate-focus .mate-bead {
  border-color: var(--mate-live);
}

.mate-ask-box {
  grid-column: 2;
  position: relative;
  border: var(--jp-border-width) solid var(--jp-cell-editor-border-color);
  background: var(--jp-cell-editor-background);
}

.mate-ask.mate-focus .mate-ask-box {
  border-color: var(--jp-cell-editor-active-border-color);
  background: var(--jp-cell-editor-active-background);
}

.mate-ask-attachments {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
  padding: 6px 8px 0;
}

.mate-attachment-pill {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  padding: 2px 6px 2px 3px;
  border: var(--jp-border-width) solid var(--jp-border-color2);
  border-radius: 3px;
  background: var(--jp-layout-color1);
  font-size: var(--jp-ui-font-size0);
  color: var(--jp-ui-font-color1);
}

.mate-attachment-thumb {
  width: 28px;
  height: 20px;
  object-fit: cover;
  border-radius: 2px;
}

.mate-attachment-name {
  max-width: 14em;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.mate-attachment-rm {
  padding: 0 2px;
  border: none;
  background: none;
  color: var(--jp-ui-font-color2);
  cursor: pointer;
  font-size: 13px;
  line-height: 1;
}

.mate-attachment-rm:hover {
  color: var(--jp-error-color1);
}

.mate-ask-input {
  box-sizing: border-box;
  display: block;
  width: 100%;
  min-height: calc(var(--jp-content-font-size1) * 1.5 + 2 * var(--jp-code-padding));
  resize: none;
  overflow: hidden;
  padding: var(--jp-code-padding) 9.5em var(--jp-code-padding) calc(var(--jp-code-padding) + 4px);
  border: none;
  background: transparent;
  color: var(--jp-content-font-color1);
  font-family: var(--jp-content-font-family);
  font-size: var(--jp-content-font-size1);
  line-height: 1.5;
  outline: none;
}

.mate-ask-input::placeholder {
  color: var(--jp-ui-font-color3);
}

/* the agent and model chip, inside the field's right end */
.mate-chip {
  position: absolute;
  right: 5px;
  bottom: calc(var(--jp-code-padding) - 1px);
  display: inline-flex;
  align-items: center;
  gap: 1px;
  max-width: 16em;
  padding: 0 6px;
  border: none;
  border-radius: 3px;
  background: none;
  color: var(--jp-ui-font-color2);
  font-family: var(--jp-ui-font-family);
  font-size: var(--jp-ui-font-size1);
  line-height: 20px;
  white-space: nowrap;
  cursor: pointer;
}

.mate-chip:hover {
  background: var(--jp-layout-color2);
  color: var(--jp-ui-font-color1);
}

.mate-chip-model {
  overflow: hidden;
  text-overflow: ellipsis;
}

.mate-chip-effort {
  color: var(--jp-ui-font-color3);
}

.mate-caret {
  margin-left: 5px;
  flex: none;
}

.mate-stop {
  padding: 0 10px;
  border: var(--jp-border-width) solid var(--jp-border-color1);
  border-radius: 3px;
  background: var(--jp-layout-color1);
  color: var(--jp-ui-font-color1);
  font-family: var(--jp-ui-font-family);
  font-size: var(--jp-ui-font-size1);
  line-height: 20px;
  cursor: pointer;
  flex: none;
}

.mate-stop:hover {
  border-color: var(--jp-ui-font-color3);
}

/* "Show" in the live bar: scroll to the approval or question the turn is waiting on */
.mate-live-action {
  flex: none;
}

.mate-live-action[hidden] {
  display: none !important;
}

/* briefly highlight an approval bar or question that was scrolled into view */
@media (prefers-reduced-motion: no-preference) {
  .mate-bar.mate-flash {
    animation: mate-flash 1.2s ease-out 1;
  }
}

@keyframes mate-flash {
  0% {
    box-shadow: 0 0 0 3px color-mix(in srgb, var(--jp-warn-color1) 55%, transparent);
  }
  100% {
    box-shadow: 0 0 0 0 transparent;
  }
}

/* ---- @-mention autocomplete popover ----------------------------------------- */

.mate-mentions {
  position: absolute;
  left: 0;
  right: 0;
  bottom: calc(100% + 4px);
  z-index: 1000;
  max-height: 220px;
  overflow-y: auto;
  border: var(--jp-border-width) solid var(--jp-border-color1);
  border-radius: 4px;
  background: var(--jp-layout-color1);
  box-shadow: var(--jp-elevation-z4);
  font-family: var(--jp-ui-font-family);
  font-size: var(--jp-ui-font-size1);
}

.mate-ask-cell .mate-mentions {
  bottom: auto;
  top: calc(100% + 2px);
}

.mate-mention-item {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 4px 8px;
  cursor: pointer;
}

.mate-mention-item.mate-active {
  background: var(--jp-layout-color2);
}

.mate-mention-kind {
  flex: none;
  width: 30px;
  text-align: center;
  padding: 0 3px;
  border-radius: 2px;
  font-size: 10px;
  font-weight: 600;
  text-transform: uppercase;
  background: var(--jp-layout-color3);
  color: var(--jp-ui-font-color1);
}

.mate-kind-var {
  color: var(--jp-brand-color1);
}

.mate-kind-notebook {
  color: var(--jp-success-color1);
}

.mate-kind-symbol {
  color: var(--jp-accent-color1, var(--jp-brand-color1));
}

.mate-kind-cmd {
  color: var(--jp-warn-color0);
}

.mate-mention-label {
  font-family: var(--jp-code-font-family);
  font-size: var(--jp-code-font-size);
  color: var(--jp-ui-font-color0);
  flex: none;
}

.mate-mention-detail {
  flex: 1 1 auto;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  color: var(--jp-ui-font-color2);
  font-size: var(--jp-ui-font-size0);
}

/* ---- under a request & output actions --------------------------------------- */

.mate-meta,
.mate-steps,
.mate-fix,
.mate-out-actions,
.mate-changed {
  margin-left: calc(var(--mate-gutter) + var(--jp-code-padding) + 1px);
  font-family: var(--jp-ui-font-family);
  font-size: var(--jp-ui-font-size1);
  line-height: 20px;
}

.mate-meta {
  display: flex;
  flex-wrap: wrap;
  align-items: baseline;
  column-gap: 14px;
  min-height: 20px;
  padding-bottom: 2px;
  color: var(--jp-ui-font-color3);
}

.mate-state-working .mate-meta,
.mate-state-waiting .mate-meta,
.mate-state-error .mate-meta,
.mate-state-draft .mate-meta {
  color: var(--jp-ui-font-color2);
}

.mate-state-error .mate-meta-text {
  color: var(--jp-error-color1);
}

.mate-elapsed {
  font-variant-numeric: tabular-nums;
  margin-left: -8px;
}

/* actions on a finished request or output show when you're on it */
.jp-Cell.mate-request:not(.mate-state-working, .mate-state-waiting, .mate-state-draft) .mate-meta .mate-link:not(.mate-warn, .mate-link-strong),
.jp-Cell .mate-out-actions {
  opacity: 0;
  transition: opacity 0.12s;
}

/* (same specificity as the hiding rule above, which it must beat by coming later) */
.jp-Cell.mate-request:is(:hover, .jp-mod-active, :focus-within) .mate-meta .mate-link:not(.mate-warn, .mate-link-strong),
.jp-Cell:is(:hover, .jp-mod-active, :focus-within) .mate-out-actions,
.jp-Cell .mate-out-actions:has(.mate-link-strong, .mate-stale-tag, .mate-stale-mod, .mate-telemetry-pill) {
  opacity: 1;
}

.jp-Cell:not(:hover, .jp-mod-active, :focus-within) .mate-out-actions .mate-link:not(.mate-link-strong) {
  opacity: 0;
  transition: opacity 0.12s;
}

.jp-Cell:is(:hover, .jp-mod-active, :focus-within) .mate-out-actions .mate-link {
  opacity: 1;
}

.mate-telemetry-pill {
  color: var(--jp-ui-font-color3);
  font-size: var(--jp-ui-font-size0);
  font-variant-numeric: tabular-nums;
}

.mate-stale-tag {
  color: var(--jp-warn-color0);
  font-size: var(--jp-ui-font-size0);
}

.mate-out-actions {
  display: flex;
  column-gap: 14px;
  padding: 0 0 3px;
}

.mate-link {
  padding: 0;
  border: none;
  background: none;
  color: var(--jp-ui-font-color2);
  font: inherit;
  cursor: pointer;
}

.mate-link:hover {
  color: var(--jp-ui-font-color0);
  text-decoration: underline;
  text-underline-offset: 2px;
}

.mate-link-strong {
  color: var(--jp-brand-color1);
  font-weight: 500;
}

.mate-link-strong:hover {
  color: var(--jp-brand-color0);
}

.mate-link.mate-warn,
.mate-step.mate-warn {
  color: var(--jp-warn-color0);
}

.mate-link:focus-visible,
.mate-btn:focus-visible,
.mate-chip:focus-visible,
.mate-stop:focus-visible,
.mate-choice-chip:focus-visible {
  outline: 1px solid var(--jp-brand-color1);
  outline-offset: 1px;
}

.mate-steps {
  padding: 2px 0 6px 10px;
  border-left: 1px solid var(--jp-border-color2);
  color: var(--jp-ui-font-color2);
}

.mate-step summary {
  cursor: pointer;
}

.mate-step-code,
.mate-step-out {
  margin: 2px 0 6px;
  padding: 4px 8px;
  max-height: 16em;
  overflow: auto;
  font-family: var(--jp-code-font-family);
  font-size: var(--jp-code-font-size);
  line-height: var(--jp-code-line-height);
  background: var(--jp-layout-color2);
  color: var(--jp-content-font-color1);
  white-space: pre-wrap;
}

.mate-step-out {
  background: none;
  border-left: 2px solid var(--jp-border-color2);
}

/* ---- approvals, inline clarifying choice chips, and cell status bars --------- */

.mate-bar {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 4px 12px;
  margin: 2px 0 4px var(--mate-gutter);
  padding: 5px 8px;
  border-left: 2px solid var(--jp-warn-color1);
  background: color-mix(in srgb, var(--jp-warn-color1) 8%, transparent);
  color: var(--jp-ui-font-color1);
  font-family: var(--jp-ui-font-family);
  font-size: var(--jp-ui-font-size1);
  line-height: 20px;
}

.mate-bar-question {
  flex-direction: column;
  align-items: flex-start;
  gap: 6px;
  padding: 7px 10px;
}

.mate-question-title {
  font-weight: 500;
  color: var(--jp-ui-font-color0);
}

.mate-chips {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
}

.mate-choice-chip {
  padding: 2px 10px;
  border: var(--jp-border-width) solid var(--jp-border-color1);
  border-radius: 12px;
  background: var(--jp-layout-color1);
  color: var(--jp-ui-font-color1);
  font-family: var(--jp-ui-font-family);
  font-size: var(--jp-ui-font-size1);
  line-height: 20px;
  cursor: pointer;
}

.mate-choice-chip:hover {
  border-color: var(--jp-brand-color1);
  color: var(--jp-brand-color1);
}

.mate-choice-chip.mate-selected {
  border-color: var(--jp-brand-color1);
  background: color-mix(in srgb, var(--jp-brand-color1) 14%, var(--jp-layout-color1));
  color: var(--jp-brand-color1);
  font-weight: 500;
}

.mate-question-input {
  width: 24em !important;
}

.mate-bar-live {
  border-left-color: var(--mate-live);
  background: color-mix(in srgb, var(--mate-live) 6%, transparent);
  color: var(--jp-ui-font-color2);
}

.mate-bar-text {
  flex: 1 1 24em;
}

.mate-bar-live .mate-bar-text {
  flex: 0 1 auto;
}

.mate-bar-live .mate-link {
  margin-left: auto;
}

.mate-bar-actions {
  display: flex;
  align-items: center;
  gap: 6px;
}

.mate-btn {
  padding: 0 10px;
  border: var(--jp-border-width) solid var(--jp-border-color1);
  border-radius: 3px;
  background: var(--jp-layout-color1);
  color: var(--jp-ui-font-color1);
  font-family: var(--jp-ui-font-family);
  font-size: var(--jp-ui-font-size1);
  line-height: 20px;
  cursor: pointer;
}

.mate-btn:hover {
  border-color: var(--jp-ui-font-color3);
}

.mate-btn-primary {
  border-color: var(--jp-brand-color1);
  background: var(--jp-brand-color1);
  color: var(--jp-ui-inverse-font-color0);
}

.mate-btn-primary:hover {
  border-color: var(--jp-brand-color0);
  background: var(--jp-brand-color0);
}

.mate-reason {
  width: 18em;
  padding: 0 6px;
  border: var(--jp-border-width) solid transparent;
  border-radius: 3px;
  background: none;
  color: var(--jp-ui-font-color1);
  font-family: var(--jp-ui-font-family);
  font-size: var(--jp-ui-font-size1);
  line-height: 20px;
}

.mate-reason:hover,
.mate-reason:focus {
  border-color: var(--jp-border-color1);
  background: var(--jp-layout-color1);
  outline: none;
}

/* a change shown without the in-editor diff (e.g. fallback) */
.mate-diff {
  flex: 1 0 100%;
  margin: 2px 0 0;
  padding: 4px 8px;
  max-height: 20em;
  overflow: auto;
  font-family: var(--jp-code-font-family);
  font-size: var(--jp-code-font-size);
  line-height: var(--jp-code-line-height);
  background: var(--jp-cell-editor-background);
  white-space: pre;
}

.mate-add {
  background: color-mix(in srgb, var(--jp-success-color1) 16%, transparent);
}

.mate-del {
  background: color-mix(in srgb, var(--jp-error-color1) 14%, transparent);
}

/* the proposed change inside the cell's editor (CodeMirror's unified merge view) */
.jp-Cell .cm-editor .cm-changedLine {
  background-color: color-mix(in srgb, var(--jp-success-color1) 13%, transparent) !important;
}

.jp-Cell .cm-editor .cm-changedText {
  background: color-mix(in srgb, var(--jp-success-color1) 28%, transparent) !important;
}

.jp-Cell .cm-editor .cm-deletedChunk {
  padding-left: 0;
  background-color: color-mix(in srgb, var(--jp-error-color1) 10%, transparent) !important;
}

.jp-Cell .cm-editor .cm-deletedChunk .cm-deletedText,
.jp-Cell .cm-editor .cm-deletedChunk del {
  background: color-mix(in srgb, var(--jp-error-color1) 22%, transparent) !important;
  text-decoration: none;
}

.jp-Cell .cm-editor .cm-changedLineGutter {
  background: var(--jp-success-color1) !important;
}

.jp-Cell .cm-editor .cm-deletedLineGutter {
  background: var(--jp-error-color1) !important;
}

/* after an accepted change to the cell you asked about */
.mate-changed {
  display: flex;
  flex-wrap: wrap;
  column-gap: 14px;
  color: var(--jp-ui-font-color2);
  padding: 1px 0 3px;
}

.mate-changed-text {
  max-width: 60em;
}

/* ---- under an error ---------------------------------------------------------- */

.mate-fix {
  display: flex;
  column-gap: 14px;
  padding: 0 0 4px;
}

/* ---- menu and status bar ----------------------------------------------------- */

.mate-menu .lm-Menu-item.mate-menu-header {
  color: var(--jp-ui-font-color1);
  font-weight: 600;
}

.mate-menu .lm-Menu-item.mate-menu-note {
  color: var(--jp-ui-font-color3);
}

.mate-usage {
  display: inline-flex;
  align-items: center;
  gap: 14px;
  padding: 0 8px;
  line-height: 24px;
  font-size: var(--jp-ui-font-size1);
  color: var(--jp-ui-font-color2);
  white-space: nowrap;
  cursor: pointer;
  border-radius: 3px;
}

.mate-usage-seg + .mate-usage-seg {
  padding-left: 14px;
  border-left: 1px solid var(--jp-border-color2);
  line-height: 14px;
}

.mate-usage:hover {
  background: var(--jp-layout-color3);
  color: var(--jp-ui-font-color0);
}

.mate-usage.mate-warn {
  color: var(--jp-warn-color0);
}

/* ---- clickable Usage & Quota popover ----------------------------------------- */

.mate-usage-popover {
  position: fixed;
  z-index: 10000;
  width: 340px;
  max-height: 80vh;
  overflow-y: auto;
  border: var(--jp-border-width) solid var(--jp-border-color1);
  border-radius: 6px;
  background: var(--jp-layout-color1);
  color: var(--jp-ui-font-color1);
  box-shadow: var(--jp-elevation-z6);
  font-family: var(--jp-ui-font-family);
  font-size: var(--jp-ui-font-size1);
}

.mate-usage-pop-hdr {
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding: 8px 12px;
  border-bottom: var(--jp-border-width) solid var(--jp-border-color2);
  background: var(--jp-layout-color2);
}

.mate-usage-pop-title {
  font-weight: 600;
  color: var(--jp-ui-font-color0);
}

.mate-usage-pop-actions {
  display: flex;
  align-items: center;
  gap: 8px;
}

.mate-usage-pop-sec {
  padding: 10px 12px;
  border-bottom: var(--jp-border-width) solid var(--jp-border-color2);
}

.mate-usage-pop-sec:last-child {
  border-bottom: none;
}

.mate-usage-sec-hdr {
  display: flex;
  align-items: center;
  justify-content: space-between;
  margin-bottom: 6px;
}

.mate-usage-sec-title {
  font-weight: 600;
  color: var(--jp-ui-font-color0);
}

.mate-usage-group-name {
  margin: 6px 0 3px;
  font-size: var(--jp-ui-font-size0);
  font-weight: 600;
  color: var(--jp-ui-font-color2);
}

.mate-meter-row {
  margin-bottom: 7px;
}

.mate-meter-row:last-child {
  margin-bottom: 0;
}

.mate-meter-hdr {
  display: flex;
  align-items: baseline;
  justify-content: space-between;
  gap: 8px;
  font-size: var(--jp-ui-font-size0);
  margin-bottom: 3px;
}

.mate-meter-lbl {
  color: var(--jp-ui-font-color1);
}

.mate-meter-val {
  color: var(--jp-ui-font-color2);
  font-variant-numeric: tabular-nums;
}

.mate-meter-track {
  height: 5px;
  border-radius: 3px;
  background: var(--jp-layout-color3);
  overflow: hidden;
}

.mate-meter-fill {
  height: 100%;
  border-radius: 3px;
  background: var(--jp-brand-color1);
  transition: width 0.2s ease;
}

.mate-meter-fill.mate-warn {
  background: var(--jp-warn-color1);
}

.mate-meter-fill.mate-danger {
  background: var(--jp-error-color1);
}

.mate-meter-sub {
  margin-top: 2px;
  font-size: 11px;
  color: var(--jp-ui-font-color3);
}

/* ---- General Research Chat panel --------------------------------------------- */

.mate-chat {
  display: flex;
  flex-direction: column;
  height: 100%;
  min-width: 280px;
  background: var(--jp-layout-color1);
  color: var(--jp-ui-font-color1);
  font-family: var(--jp-ui-font-family);
  font-size: var(--jp-ui-font-size1);
}

.mate-chat-top {
  display: flex;
  align-items: center;
  justify-content: space-between;
  flex-wrap: wrap;
  gap: 6px;
  padding: 7px 10px;
  border-bottom: var(--jp-border-width) solid var(--jp-border-color2);
  background: var(--jp-layout-color1);
  flex: none;
}

.mate-chat-title {
  font-size: var(--jp-ui-font-size0);
  font-weight: 600;
  letter-spacing: 0.04em;
  text-transform: uppercase;
  color: var(--jp-ui-font-color2);
}

.mate-chat-controls {
  display: flex;
  align-items: center;
  gap: 5px;
}

.mate-chat-ctx-btn {
  padding: 0 8px;
  border: var(--jp-border-width) solid var(--jp-border-color1);
  border-radius: 10px;
  background: var(--jp-layout-color2);
  color: var(--jp-ui-font-color2);
  font-family: var(--jp-ui-font-family);
  font-size: var(--jp-ui-font-size0);
  line-height: 20px;
  cursor: pointer;
  max-width: 14em;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.mate-chat-ctx-btn.mate-active {
  border-color: var(--jp-brand-color1);
  background: color-mix(in srgb, var(--jp-brand-color1) 13%, var(--jp-layout-color1));
  color: var(--jp-brand-color1);
  font-weight: 500;
}

.mate-chat-ctx-btn:disabled {
  opacity: 0.55;
  cursor: default;
}

.mate-chat-list {
  flex: 1 1 auto;
  overflow-y: auto;
  padding: 10px 12px;
  display: flex;
  flex-direction: column;
  gap: 12px;
}

.mate-chat-empty {
  margin: auto 0;
  padding: 16px 8px;
  color: var(--jp-ui-font-color2);
}

.mate-chat-empty[hidden],
.mate-chat-steps[hidden],
.mate-chat-error[hidden],
.mate-chat-note-btn[hidden] {
  display: none !important;
}

.mate-chat-empty-lead {
  font-weight: 500;
  color: var(--jp-ui-font-color1);
  margin-bottom: 8px;
  line-height: 1.4;
}

.mate-chat-empty-tips {
  display: flex;
  flex-direction: column;
  gap: 4px;
  font-size: var(--jp-ui-font-size0);
  color: var(--jp-ui-font-color3);
  line-height: 1.4;
}

.mate-chat-msg {
  display: flex;
  flex-direction: column;
  gap: 4px;
}

.mate-chat-user {
  align-self: flex-end;
  max-width: 90%;
  padding: 7px 10px;
  border-radius: 6px;
  border: var(--jp-border-width) solid var(--jp-border-color2);
  background: var(--jp-layout-color2);
  color: var(--jp-content-font-color0);
}

.mate-chat-user-text {
  white-space: pre-wrap;
  word-break: break-word;
  line-height: 1.45;
}

.mate-chat-imgs {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
  margin-top: 4px;
}

.mate-chat-img {
  max-height: 110px;
  max-width: 100%;
  border-radius: 3px;
  border: var(--jp-border-width) solid var(--jp-border-color2);
}

.mate-chat-assistant {
  padding-bottom: 8px;
  border-bottom: var(--jp-border-width) solid var(--jp-border-color2);
}

.mate-chat-assistant:last-child {
  border-bottom: none;
}

.mate-chat-meta {
  display: flex;
  align-items: baseline;
  gap: 10px;
  font-size: var(--jp-ui-font-size0);
  color: var(--jp-ui-font-color2);
}

.mate-chat-who {
  font-weight: 600;
  color: var(--jp-ui-font-color1);
}

.mate-chat-elapsed {
  color: var(--jp-ui-font-color3);
  font-variant-numeric: tabular-nums;
}

.mate-chat-note-btn {
  margin-left: auto;
}

.mate-chat-steps {
  font-size: var(--jp-ui-font-size0);
  color: var(--jp-ui-font-color2);
  border-left: 2px solid var(--jp-border-color2);
  padding-left: 8px;
  margin: 2px 0;
}

.mate-chat-steps summary {
  cursor: pointer;
  user-select: none;
}

.mate-chat-steps-body {
  margin-top: 4px;
  display: flex;
  flex-direction: column;
  gap: 2px;
}

.mate-chat-thought {
  margin: 2px 0 4px;
  padding: 4px 6px;
  max-height: 10em;
  overflow: auto;
  background: var(--jp-layout-color2);
  font-family: var(--jp-code-font-family);
  font-size: 11px;
  white-space: pre-wrap;
}

.mate-chat-body {
  font-size: var(--jp-content-font-size1);
  line-height: 1.5;
  color: var(--jp-content-font-color1);
  overflow-x: auto;
}

.mate-chat-body > :first-child {
  margin-top: 2px;
}

.mate-chat-body > :last-child {
  margin-bottom: 0;
}

.mate-chat-codewrap {
  margin: 6px 0;
  border: var(--jp-border-width) solid var(--jp-border-color2);
  border-radius: 4px;
  overflow: hidden;
  background: var(--jp-cell-editor-background);
}

.mate-chat-codewrap pre {
  margin: 0 !important;
  padding: 8px 10px !important;
  border: none !important;
  background: transparent !important;
  overflow-x: auto;
}

.mate-chat-codebar {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  padding: 3px 8px;
  background: var(--jp-layout-color2);
  border-bottom: var(--jp-border-width) solid var(--jp-border-color2);
  font-family: var(--jp-ui-font-family);
  font-size: var(--jp-ui-font-size0);
}

.mate-chat-codelang {
  font-family: var(--jp-code-font-family);
  color: var(--jp-ui-font-color2);
}

.mate-chat-codebtns {
  display: flex;
  align-items: center;
  gap: 10px;
}

.mate-chat-error {
  padding: 5px 8px;
  border-left: 2px solid var(--jp-error-color1);
  background: color-mix(in srgb, var(--jp-error-color1) 10%, transparent);
  color: var(--jp-error-color1);
  font-size: var(--jp-ui-font-size0);
}

.mate-chat-composer {
  flex: none;
  padding: 8px 10px 10px;
  border-top: var(--jp-border-width) solid var(--jp-border-color2);
  background: var(--jp-layout-color1);
}

.mate-ask-chat {
  display: flex;
  flex-direction: column;
  align-items: stretch;
  margin: 0;
}

.mate-ask-chat .mate-bead {
  display: none;
}

.mate-ask-chat .mate-ask-live,
.mate-ask-chat .mate-queue,
.mate-ask-chat .mate-ask-box {
  width: 100%;
}

/* ---- right-side Research Drawer --------------------------------------------- */

.mate-drawer {
  display: flex;
  flex-direction: column;
  height: 100%;
  overflow: hidden;
  background: var(--jp-layout-color1);
  color: var(--jp-ui-font-color1);
  font-family: var(--jp-ui-font-family);
  font-size: var(--jp-ui-font-size1);
}

.mate-drawer-body {
  flex: 1 1 auto;
  overflow-y: auto;
}

.mate-drawer-top {
  padding: 8px 12px;
  font-size: var(--jp-ui-font-size0);
  font-weight: 600;
  letter-spacing: 0.04em;
  text-transform: uppercase;
  color: var(--jp-ui-font-color2);
  border-bottom: var(--jp-border-width) solid var(--jp-border-color2);
}

.mate-drawer-sec {
  padding: 10px 12px;
  border-bottom: var(--jp-border-width) solid var(--jp-border-color2);
}

.mate-drawer-lineage {
  margin-bottom: 6px;
  font-size: var(--jp-ui-font-size0);
  color: var(--jp-ui-font-color2);
}

.mate-drawer-actions {
  display: flex;
  flex-wrap: wrap;
  gap: 5px;
}

.mate-audit-box {
  margin-top: 8px;
  display: flex;
  flex-direction: column;
  gap: 4px;
}

.mate-audit-box[hidden],
.mate-drawer-lineage[hidden] {
  display: none !important;
}

.mate-audit-summary {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 6px;
  padding: 4px 6px;
  border-radius: 3px;
  font-size: var(--jp-ui-font-size0);
  font-weight: 500;
}

.mate-audit-ok {
  color: var(--jp-success-color0);
  background: color-mix(in srgb, var(--jp-success-color1) 12%, transparent);
}

.mate-audit-warn {
  color: var(--jp-warn-color0);
  background: color-mix(in srgb, var(--jp-warn-color1) 12%, transparent);
}

.mate-audit-issue {
  text-align: left;
  padding: 4px 6px;
  border: none;
  border-left: 2px solid var(--jp-warn-color1);
  background: var(--jp-layout-color2);
  color: var(--jp-ui-font-color1);
  font-family: var(--jp-ui-font-family);
  font-size: var(--jp-ui-font-size0);
  line-height: 1.35;
  cursor: pointer;
}

.mate-audit-issue.mate-sev-error {
  border-left-color: var(--jp-error-color1);
}

.mate-audit-issue:hover {
  background: var(--jp-layout-color3);
}

.mate-drawer-hdr {
  display: flex;
  align-items: center;
  gap: 8px;
  margin-bottom: 6px;
}

.mate-drawer-title {
  font-weight: 600;
  color: var(--jp-ui-font-color0);
  flex: 1 1 auto;
}

.mate-drawer-badge {
  font-size: var(--jp-ui-font-size0);
  color: var(--jp-ui-font-color2);
  background: var(--jp-layout-color2);
  padding: 1px 6px;
  border-radius: 8px;
}

.mate-drawer-saved {
  font-size: var(--jp-ui-font-size0);
  color: var(--jp-success-color1);
}

.mate-drawer-empty {
  color: var(--jp-ui-font-color3);
  font-size: var(--jp-ui-font-size0);
  padding: 4px 0;
  line-height: 1.4;
}

.mate-drawer-list {
  display: flex;
  flex-direction: column;
  gap: 2px;
}

.mate-outline-row {
  display: flex;
  align-items: flex-start;
  gap: 8px;
  width: 100%;
  text-align: left;
  padding: 4px 6px;
  border: none;
  border-radius: 3px;
  background: none;
  color: var(--jp-ui-font-color1);
  font: inherit;
  cursor: pointer;
}

.mate-outline-row:hover,
.mate-outline-row.mate-current-nb {
  background: var(--jp-layout-color2);
}

.mate-outline-heading .mate-outline-title {
  font-weight: 600;
  color: var(--jp-ui-font-color0);
}

.mate-outline-bead,
.mate-nb-dot {
  width: 7px;
  height: 7px;
  margin-top: 5px;
  border-radius: 50%;
  flex: none;
  background: var(--jp-ui-font-color3);
}

.mate-outline-bead.mate-state-working {
  background: var(--mate-live);
}

.mate-outline-bead.mate-state-waiting {
  background: var(--jp-warn-color1);
}

.mate-outline-bead.mate-state-error {
  background: var(--jp-error-color1);
}

.mate-nb-dot {
  background: transparent;
  border: 1.5px solid var(--jp-ui-font-color3);
}

.mate-nb-dot.mate-open {
  background: var(--jp-success-color1);
  border-color: var(--jp-success-color1);
}

.mate-outline-col {
  display: flex;
  flex-direction: column;
  min-width: 0;
  flex: 1 1 auto;
}

.mate-outline-title {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.mate-outline-sub {
  font-size: var(--jp-ui-font-size0);
  color: var(--jp-ui-font-color3);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.mate-drawer-pins {
  display: flex;
  flex-direction: column;
  gap: 8px;
}

.mate-pin-card {
  border: var(--jp-border-width) solid var(--jp-border-color2);
  border-radius: 4px;
  background: var(--jp-layout-color0);
  overflow: hidden;
}

.mate-pin-bar {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 4px 8px;
  background: var(--jp-layout-color2);
  font-size: var(--jp-ui-font-size0);
}

.mate-pin-label {
  flex: 1 1 auto;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  font-family: var(--jp-code-font-family);
  color: var(--jp-ui-font-color1);
}

.mate-pin-img {
  display: block;
  width: 100%;
  height: auto;
  background: #fff;
}

.mate-pin-text {
  margin: 0;
  padding: 6px 8px;
  max-height: 14em;
  overflow: auto;
  font-family: var(--jp-code-font-family);
  font-size: var(--jp-ui-font-size0);
  white-space: pre-wrap;
}

.mate-notes-editor {
  box-sizing: border-box;
  width: 100%;
  min-height: 110px;
  resize: vertical;
  padding: 6px 8px;
  border: var(--jp-border-width) solid var(--jp-border-color1);
  border-radius: 3px;
  background: var(--jp-layout-color0);
  color: var(--jp-content-font-color1);
  font-family: var(--jp-code-font-family);
  font-size: var(--jp-ui-font-size0);
  line-height: 1.45;
  outline: none;
}

.mate-notes-editor:focus {
  border-color: var(--jp-brand-color1);
}

/* ---- Keyboard shortcut badges & per-hunk merge controls --------------------- */

.mate-btn-kbd {
  display: inline-block;
  margin-left: 6px;
  padding: 0 4px;
  border-radius: 3px;
  font-size: 10px;
  font-weight: 500;
  opacity: 0.78;
  background: color-mix(in srgb, currentColor 14%, transparent);
}

.mate-choice-chip {
  display: inline-flex;
  align-items: center;
  gap: 5px;
}

.mate-chip-key {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  min-width: 15px;
  height: 15px;
  padding: 0 3px;
  border-radius: 3px;
  background: var(--jp-layout-color3);
  color: var(--jp-ui-font-color2);
  font-family: var(--jp-code-font-family);
  font-size: 10px;
  font-weight: 600;
  line-height: 1;
}

.mate-chunk-accept-hidden {
  display: none !important;
}

.mate-chunk-revert,
.cm-deletedChunk .mate-chunk-revert,
.cm-chunkButtons .mate-chunk-revert {
  padding: 1px 8px !important;
  margin: 2px 4px !important;
  border: 1px solid var(--jp-border-color1) !important;
  border-radius: 3px !important;
  background: var(--jp-layout-color1) !important;
  color: var(--jp-ui-font-color0) !important;
  font-family: var(--jp-ui-font-family) !important;
  font-size: 11px !important;
  font-weight: 500 !important;
  line-height: 16px !important;
  opacity: 1 !important;
  cursor: pointer !important;
}

.mate-chunk-revert:hover,
.cm-deletedChunk .mate-chunk-revert:hover,
.cm-chunkButtons .mate-chunk-revert:hover {
  border-color: var(--jp-warn-color1) !important;
  color: var(--jp-warn-color0) !important;
}

/* ---- Highlight-to-Ask floating pill & Plot Region Crop ---------------------- */

.mate-sel-pill {
  position: fixed;
  z-index: 10050;
  display: inline-flex;
  align-items: center;
  gap: 2px;
  padding: 3px;
  border: var(--jp-border-width) solid var(--jp-border-color1);
  border-radius: 6px;
  background: var(--jp-layout-color1);
  box-shadow: var(--jp-elevation-z6);
  font-family: var(--jp-ui-font-family);
  font-size: var(--jp-ui-font-size0);
}

.mate-sel-btn {
  padding: 2px 8px;
  border: none;
  border-radius: 4px;
  background: transparent;
  color: var(--jp-ui-font-color1);
  font: inherit;
  font-weight: 500;
  cursor: pointer;
  white-space: nowrap;
}

.mate-sel-btn:hover {
  background: var(--jp-layout-color2);
}

.mate-sel-primary {
  background: var(--jp-brand-color1);
  color: var(--jp-ui-inverse-font-color0);
}

.mate-sel-primary:hover {
  background: var(--jp-brand-color0);
}

.mate-sel-muted {
  color: var(--jp-ui-font-color2);
}

.mate-crop-overlay {
  position: fixed;
  z-index: 10040;
  cursor: crosshair;
  background: rgba(0, 0, 0, 0.14);
  outline: 1.5px dashed var(--jp-brand-color1);
}

.mate-crop-hint {
  position: absolute;
  top: 6px;
  left: 50%;
  transform: translateX(-50%);
  padding: 3px 10px;
  border-radius: 10px;
  background: rgba(20, 20, 24, 0.82);
  color: #fff;
  font-family: var(--jp-ui-font-family);
  font-size: 11px;
  white-space: nowrap;
  pointer-events: none;
}

.mate-crop-box {
  position: absolute;
  border: 2px solid var(--jp-brand-color1);
  background: color-mix(in srgb, var(--jp-brand-color1) 18%, transparent);
  box-shadow: 0 0 0 9999px rgba(0, 0, 0, 0.24);
  pointer-events: none;
}

/* ---- Live Variable Inspector & ~450ms Dwell Hover Cards --------------------- */

.mate-var-hover-card {
  position: fixed;
  z-index: 10060;
  width: 310px;
  max-width: calc(100vw - 24px);
  padding: 8px 10px;
  border: var(--jp-border-width) solid var(--jp-border-color1);
  border-radius: 6px;
  background: var(--jp-layout-color1);
  color: var(--jp-ui-font-color1);
  box-shadow: var(--jp-elevation-z6);
  font-family: var(--jp-ui-font-family);
  font-size: var(--jp-ui-font-size0);
}

.mate-var-detail {
  display: flex;
  flex-direction: column;
  gap: 5px;
}

.mate-var-hdr {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 5px;
}

.mate-var-name {
  font-family: var(--jp-code-font-family);
  font-weight: 600;
  color: var(--jp-ui-font-color0);
}

.mate-var-type {
  padding: 0 5px;
  border-radius: 3px;
  background: var(--jp-layout-color2);
  color: var(--jp-brand-color1);
  font-family: var(--jp-code-font-family);
  font-size: 11px;
}

.mate-var-meta {
  font-family: var(--jp-code-font-family);
  color: var(--jp-ui-font-color2);
  font-size: 11px;
}

.mate-var-badge {
  padding: 0 5px;
  border-radius: 3px;
  background: color-mix(in srgb, var(--jp-brand-color1) 15%, var(--jp-layout-color2));
  color: var(--jp-brand-color1);
  font-size: 10px;
  font-weight: 600;
}

.mate-var-alert {
  padding: 3px 6px;
  border-radius: 3px;
  background: color-mix(in srgb, var(--jp-warn-color1) 16%, transparent);
  color: var(--jp-warn-color0);
  font-weight: 600;
}

.mate-var-stats {
  display: flex;
  flex-wrap: wrap;
  gap: 4px 10px;
  font-family: var(--jp-code-font-family);
  font-size: 11px;
  font-variant-numeric: tabular-nums;
}

.mate-var-stat-k {
  color: var(--jp-ui-font-color3);
}

.mate-var-stat-v {
  color: var(--jp-ui-font-color1);
}

.mate-var-spark {
  display: block;
  width: 100%;
  max-width: 220px;
  height: 28px;
}

.mate-var-spark rect {
  fill: var(--jp-brand-color1);
  opacity: 0.78;
}

.mate-var-sub {
  color: var(--jp-ui-font-color2);
  font-size: 11px;
  line-height: 1.35;
}

.mate-var-table {
  width: 100%;
  border-collapse: collapse;
  font-family: var(--jp-code-font-family);
  font-size: 10.5px;
}

.mate-var-table th,
.mate-var-table td {
  padding: 2px 4px;
  border: var(--jp-border-width) solid var(--jp-border-color2);
  text-align: left;
  max-width: 85px;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.mate-var-table th {
  background: var(--jp-layout-color2);
  color: var(--jp-ui-font-color1);
  font-weight: 600;
}

.mate-var-repr {
  margin: 0;
  padding: 4px 6px;
  max-height: 7em;
  overflow: auto;
  border-radius: 3px;
  background: var(--jp-layout-color2);
  font-family: var(--jp-code-font-family);
  font-size: 11px;
  white-space: pre-wrap;
  word-break: break-all;
}

.mate-var-actions {
  display: flex;
  align-items: center;
  gap: 12px;
  padding-top: 2px;
  border-top: var(--jp-border-width) solid var(--jp-border-color2);
}

.mate-vars-filter {
  box-sizing: border-box;
  width: 100%;
  margin-bottom: 6px;
  padding: 4px 7px;
  border: var(--jp-border-width) solid var(--jp-border-color1);
  border-radius: 3px;
  background: var(--jp-layout-color0);
  color: var(--jp-ui-font-color1);
  font-family: var(--jp-ui-font-family);
  font-size: var(--jp-ui-font-size0);
  outline: none;
}

.mate-vars-filter:focus {
  border-color: var(--jp-brand-color1);
}

.mate-var-row-wrap {
  border-bottom: var(--jp-border-width) solid var(--jp-border-color3);
}

.mate-var-row-wrap:last-child {
  border-bottom: none;
}

.mate-var-row {
  display: flex;
  align-items: center;
  gap: 5px;
  padding: 3px 4px;
  border-radius: 3px;
  cursor: pointer;
}

.mate-var-row:hover {
  background: var(--jp-layout-color2);
}

.mate-var-toggle {
  padding: 0;
  width: 12px;
  border: none;
  background: none;
  color: var(--jp-ui-font-color3);
  font-size: 11px;
  cursor: pointer;
  flex: none;
}

.mate-var-row-name {
  font-family: var(--jp-code-font-family);
  font-size: var(--jp-ui-font-size0);
  font-weight: 600;
  color: var(--jp-ui-font-color0);
  flex: none;
}

.mate-var-row-name.mate-warn {
  color: var(--jp-warn-color0);
}

.mate-var-row-det {
  flex: 1 1 auto;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  font-family: var(--jp-code-font-family);
  font-size: 11px;
  color: var(--jp-ui-font-color2);
}

.mate-var-expanded {
  padding: 6px 8px 8px 16px;
  background: var(--jp-layout-color0);
  border-radius: 3px;
  margin-bottom: 4px;
}

.mate-var-expanded[hidden],
.mate-vars-filter[hidden],
.mate-drawer-panel[hidden],
.mate-drawer-tab-badge[hidden],
.mate-drawer-badge[hidden],
.mate-ab-slider-row[hidden] {
  display: none !important;
}

/* ---- 3-Tab Research Drawer & Checkpoints Timeline --------------------------- */

.mate-drawer-tabs {
  display: flex;
  border-bottom: var(--jp-border-width) solid var(--jp-border-color2);
  background: var(--jp-layout-color2);
  flex: none;
}

.mate-drawer-tab {
  flex: 1 1 0;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 5px;
  padding: 6px 4px;
  border: none;
  border-bottom: 2px solid transparent;
  background: transparent;
  color: var(--jp-ui-font-color2);
  font-family: var(--jp-ui-font-family);
  font-size: var(--jp-ui-font-size0);
  font-weight: 600;
  cursor: pointer;
}

.mate-drawer-tab:hover {
  color: var(--jp-ui-font-color0);
}

.mate-drawer-tab.mate-active {
  color: var(--jp-brand-color1);
  border-bottom-color: var(--jp-brand-color1);
  background: var(--jp-layout-color1);
}

.mate-drawer-tab-badge {
  padding: 0 5px;
  border-radius: 8px;
  background: var(--jp-layout-color3);
  color: var(--jp-ui-font-color1);
  font-size: 10px;
  line-height: 15px;
}

.mate-drawer-tab-badge.mate-warn {
  background: var(--jp-warn-color1);
  color: var(--jp-ui-inverse-font-color0);
}

.mate-ckpt-card {
  display: flex;
  flex-direction: column;
  gap: 3px;
  padding: 5px 7px;
  border: var(--jp-border-width) solid var(--jp-border-color2);
  border-radius: 4px;
  background: var(--jp-layout-color0);
  margin-bottom: 4px;
}

.mate-ckpt-top {
  display: flex;
  align-items: center;
  gap: 6px;
}

.mate-ckpt-kind {
  padding: 0 4px;
  border-radius: 2px;
  font-size: 9.5px;
  font-weight: 600;
  text-transform: uppercase;
  background: color-mix(in srgb, var(--jp-brand-color1) 15%, var(--jp-layout-color2));
  color: var(--jp-brand-color1);
  flex: none;
}

.mate-ckpt-kind.mate-ckpt-auto {
  background: var(--jp-layout-color2);
  color: var(--jp-ui-font-color2);
}

.mate-ckpt-label {
  flex: 1 1 auto;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  font-size: var(--jp-ui-font-size0);
  font-weight: 500;
  color: var(--jp-ui-font-color0);
}

.mate-ckpt-foot {
  display: flex;
  align-items: center;
  justify-content: space-between;
  font-size: 11px;
}

.mate-ckpt-meta {
  color: var(--jp-ui-font-color3);
  font-variant-numeric: tabular-nums;
}

.mate-ckpt-actions {
  display: flex;
  align-items: center;
  gap: 10px;
}

/* ---- Pinned Figure A/B Comparator & Lightbox -------------------------------- */

.mate-ab-box {
  display: flex;
  flex-direction: column;
  gap: 6px;
  margin-bottom: 10px;
  padding: 8px;
  border: var(--jp-border-width) solid var(--jp-border-color2);
  border-radius: 4px;
  background: var(--jp-layout-color0);
}

.mate-ab-selectors {
  display: flex;
  align-items: center;
  gap: 4px;
}

.mate-ab-select {
  flex: 1 1 0;
  min-width: 0;
  padding: 2px 4px;
  border: var(--jp-border-width) solid var(--jp-border-color1);
  border-radius: 3px;
  background: var(--jp-layout-color1);
  color: var(--jp-ui-font-color1);
  font-family: var(--jp-ui-font-family);
  font-size: 11px;
}

.mate-ab-modes {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
}

.mate-ab-seg {
  display: inline-flex;
  border: var(--jp-border-width) solid var(--jp-border-color1);
  border-radius: 4px;
  overflow: hidden;
}

.mate-ab-mode-btn {
  padding: 2px 9px;
  border: none;
  background: var(--jp-layout-color1);
  color: var(--jp-ui-font-color2);
  font-family: var(--jp-ui-font-family);
  font-size: 11px;
  cursor: pointer;
}

.mate-ab-mode-btn + .mate-ab-mode-btn {
  border-left: var(--jp-border-width) solid var(--jp-border-color2);
}

.mate-ab-mode-btn.mate-active {
  background: var(--jp-brand-color1);
  color: var(--jp-ui-inverse-font-color0);
  font-weight: 500;
}

.mate-ab-stage {
  position: relative;
  width: 100%;
  overflow: hidden;
  border: var(--jp-border-width) solid var(--jp-border-color2);
  border-radius: 3px;
  background: #fff;
}

.mate-ab-img,
.mate-ab-canvas {
  display: block;
  width: 100%;
  height: auto;
}

.mate-ab-img-b {
  position: absolute;
  top: 0;
  left: 0;
  width: 100%;
  height: 100%;
  object-fit: fill;
}

.mate-ab-divider {
  position: absolute;
  top: 0;
  bottom: 0;
  width: 2px;
  margin-left: -1px;
  background: var(--jp-brand-color1);
  box-shadow: 0 0 4px rgba(0, 0, 0, 0.35);
  pointer-events: none;
}

.mate-ab-slider-row {
  display: flex;
  align-items: center;
  gap: 8px;
  font-size: 11px;
  color: var(--jp-ui-font-color2);
}

.mate-ab-slider-lbl {
  min-width: 78px;
  font-variant-numeric: tabular-nums;
}

.mate-ab-slider {
  flex: 1 1 auto;
}

.mate-ab-foot {
  display: flex;
  align-items: center;
  gap: 10px;
  font-size: 11px;
}

.mate-ab-stat {
  color: var(--jp-ui-font-color2);
  margin-right: auto;
  font-variant-numeric: tabular-nums;
}

.mate-lightbox-backdrop {
  position: fixed;
  inset: 0;
  z-index: 10100;
  display: flex;
  align-items: center;
  justify-content: center;
  padding: 24px;
  background: rgba(0, 0, 0, 0.62);
}

.mate-lightbox-modal {
  width: min(920px, 92vw);
  max-height: 90vh;
  overflow-y: auto;
  padding: 14px 16px;
  border-radius: 8px;
  border: var(--jp-border-width) solid var(--jp-border-color1);
  background: var(--jp-layout-color1);
  box-shadow: var(--jp-elevation-z8);
}

.mate-lightbox-hdr {
  display: flex;
  align-items: center;
  justify-content: space-between;
  margin-bottom: 10px;
}

.mate-lightbox-title {
  font-family: var(--jp-ui-font-family);
  font-size: var(--jp-ui-font-size2);
  font-weight: 600;
  color: var(--jp-ui-font-color0);
}

.mate-ab-expanded .mate-ab-stage {
  max-height: 64vh;
}

/* ---- Multi-Tab Research Chat Strip ------------------------------------------ */

.mate-chat-tabs {
  display: flex;
  align-items: center;
  gap: 3px;
  padding: 4px 8px 0;
  overflow-x: auto;
  border-bottom: var(--jp-border-width) solid var(--jp-border-color2);
  background: var(--jp-layout-color2);
  flex: none;
}

.mate-chat-tab {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  padding: 3px 7px;
  border: var(--jp-border-width) solid transparent;
  border-bottom: none;
  border-radius: 4px 4px 0 0;
  background: transparent;
  color: var(--jp-ui-font-color2);
  font-size: var(--jp-ui-font-size0);
  max-width: 150px;
  flex: none;
}

.mate-chat-tab.mate-active {
  border-color: var(--jp-border-color2);
  background: var(--jp-layout-color1);
  color: var(--jp-ui-font-color0);
  font-weight: 500;
}

.mate-chat-tab-dot {
  width: 6px;
  height: 6px;
  border-radius: 50%;
  background: var(--mate-live);
  flex: none;
}

.mate-chat-tab-lbl {
  padding: 0;
  border: none;
  background: none;
  color: inherit;
  font: inherit;
  cursor: pointer;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  max-width: 115px;
}

.mate-chat-tab-close {
  padding: 0 2px;
  border: none;
  background: none;
  color: var(--jp-ui-font-color3);
  font-size: 12px;
  line-height: 1;
  cursor: pointer;
}

.mate-chat-tab-close:hover {
  color: var(--jp-error-color1);
}

.mate-chat-tab-add {
  padding: 1px 7px;
  margin-bottom: 2px;
  border: none;
  border-radius: 3px;
  background: transparent;
  color: var(--jp-ui-font-color2);
  font-size: 14px;
  font-weight: 600;
  line-height: 18px;
  cursor: pointer;
  flex: none;
}

.mate-chat-tab-add:hover {
  background: var(--jp-layout-color3);
  color: var(--jp-ui-font-color0);
}

.mate-chat-tab-edit {
  width: 96px;
  padding: 1px 4px;
  border: var(--jp-border-width) solid var(--jp-brand-color1);
  border-radius: 2px;
  background: var(--jp-layout-color0);
  color: var(--jp-ui-font-color0);
  font-family: var(--jp-ui-font-family);
  font-size: var(--jp-ui-font-size0);
  outline: none;
}

.mate-btn:disabled {
  opacity: 0.48;
  cursor: default;
}

/* ---- Fold-as-Helper Signature Stubs, Module Cards & Extract Modal ------------ */

.jp-Notebook .jp-CodeCell.mate-helper-folded .jp-InputArea {
  display: none !important;
}

.mate-helper-stub {
  display: flex;
  align-items: center;
  gap: 8px;
  margin: 2px 0 3px var(--mate-gutter);
  padding: 5px 10px;
  border: var(--jp-border-width) solid var(--jp-border-color2);
  border-left: 2.5px solid var(--jp-brand-color1);
  border-radius: 4px;
  background: var(--jp-layout-color1);
  font-family: var(--jp-ui-font-family);
  font-size: var(--jp-ui-font-size1);
}

.mate-helper-stub.mate-helper-open {
  background: color-mix(in srgb, var(--jp-brand-color1) 5%, var(--jp-layout-color1));
  padding: 3px 10px;
}

.mate-helper-fn {
  font-family: var(--jp-code-font-family);
  font-weight: 700;
  color: var(--jp-brand-color1);
  flex: none;
}

.mate-helper-sigs {
  flex: 1 1 auto;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  font-family: var(--jp-code-font-family);
  font-size: var(--jp-code-font-size);
  color: var(--jp-ui-font-color0);
}

.mate-helper-lines {
  color: var(--jp-ui-font-color3);
  font-size: var(--jp-ui-font-size0);
  flex: none;
}

.mate-helper-acts {
  display: flex;
  align-items: center;
  gap: 10px;
  flex: none;
}

.mate-mod-cards {
  display: flex;
  flex-direction: column;
  gap: 4px;
  margin: 3px 0 4px calc(var(--mate-gutter) + var(--jp-code-padding) + 1px);
  font-family: var(--jp-ui-font-family);
  font-size: var(--jp-ui-font-size1);
}

.mate-mod-card {
  border: var(--jp-border-width) solid var(--jp-border-color2);
  border-radius: 4px;
  background: var(--jp-layout-color1);
  padding: 4px 8px;
}

.mate-mod-card-row {
  display: flex;
  align-items: center;
  gap: 8px;
}

.mate-mod-card-path {
  padding: 0;
  border: none;
  background: none;
  font-family: var(--jp-code-font-family);
  font-size: var(--jp-ui-font-size0);
  font-weight: 600;
  color: var(--jp-ui-font-color0);
  cursor: pointer;
  flex: none;
}

.mate-mod-card-path:hover {
  color: var(--jp-brand-color1);
  text-decoration: underline;
}

.mate-mod-card-det {
  flex: 1 1 auto;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  font-family: var(--jp-code-font-family);
  font-size: 11px;
  color: var(--jp-ui-font-color2);
}

.mate-mod-diff {
  margin-top: 6px;
}

.mate-mod-diff[hidden],
.mate-mod-syms[hidden],
.mate-extract-existing[hidden] {
  display: none !important;
}

.mate-mod-review {
  flex-direction: column;
  align-items: stretch;
}

.mate-mod-review-hdr {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
}

.mate-stale-mod {
  display: inline-flex;
  align-items: baseline;
  gap: 3px;
}

/* Drawer Project Modules tree */
.mate-mod-syms {
  padding: 2px 4px 4px 16px;
  display: flex;
  flex-direction: column;
  gap: 2px;
}

.mate-mod-sym-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 6px;
}

.mate-mod-sym-jump {
  flex: 1 1 auto;
  min-width: 0;
  padding: 2px 4px;
  border: none;
  border-radius: 3px;
  background: none;
  text-align: left;
  font-family: var(--jp-code-font-family);
  font-size: 11px;
  color: var(--jp-ui-font-color1);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  cursor: pointer;
}

.mate-mod-sym-jump:hover {
  background: var(--jp-layout-color2);
  color: var(--jp-brand-color1);
}

/* Extract to .py modal */
.mate-extract-modal {
  width: min(500px, 92vw);
  display: flex;
  flex-direction: column;
  gap: 10px;
  padding: 14px 16px;
  border-radius: 8px;
  border: var(--jp-border-width) solid var(--jp-border-color1);
  background: var(--jp-layout-color1);
  color: var(--jp-ui-font-color1);
  box-shadow: var(--jp-elevation-z8);
  font-family: var(--jp-ui-font-family);
  font-size: var(--jp-ui-font-size1);
}

.mate-extract-sigs {
  padding: 5px 8px;
  border-radius: 4px;
  background: var(--jp-layout-color2);
  font-family: var(--jp-code-font-family);
  font-size: 11.5px;
  color: var(--jp-ui-font-color0);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.mate-extract-tiers {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
}

.mate-extract-lbl {
  font-size: var(--jp-ui-font-size0);
  font-weight: 500;
  color: var(--jp-ui-font-color1);
}

.mate-extract-input {
  box-sizing: border-box;
  width: 100%;
  padding: 5px 8px;
  border: var(--jp-border-width) solid var(--jp-border-color1);
  border-radius: 4px;
  background: var(--jp-layout-color0);
  color: var(--jp-ui-font-color0);
  font-family: var(--jp-code-font-family);
  font-size: var(--jp-code-font-size);
  outline: none;
}

.mate-extract-input:focus {
  border-color: var(--jp-brand-color1);
}

.mate-extract-existing {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 8px;
  font-size: var(--jp-ui-font-size0);
}

.mate-extract-sub {
  color: var(--jp-ui-font-color3);
}

.mate-extract-preview {
  font-family: var(--jp-code-font-family);
  font-size: 11px;
  color: var(--jp-ui-font-color2);
}

.mate-extract-check {
  display: flex;
  align-items: center;
  gap: 7px;
  font-size: var(--jp-ui-font-size0);
  color: var(--jp-ui-font-color1);
  cursor: pointer;
}

.mate-extract-foot {
  display: flex;
  justify-content: flex-end;
  gap: 8px;
  padding-top: 4px;
}

/* ---- Turn Delete, Rewind Here & Chat Message Rewind ------------------------- */

.mate-link-danger:hover {
  color: var(--jp-error-color1) !important;
}

.mate-outline-item {
  display: flex;
  align-items: center;
  gap: 4px;
}

.mate-outline-item > .mate-outline-row {
  flex: 1 1 auto;
  min-width: 0;
}

.mate-outline-actions {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  flex: none;
  padding-right: 4px;
  opacity: 0;
  transition: opacity 0.12s ease;
}

.mate-outline-item:hover .mate-outline-actions,
.mate-outline-item:focus-within .mate-outline-actions {
  opacity: 1;
}

.mate-chat-msg.mate-chat-user {
  position: relative;
}

.mate-chat-user-actions {
  display: flex;
  justify-content: flex-end;
  gap: 8px;
  margin-bottom: 2px;
  font-size: 11px;
  opacity: 0;
  transition: opacity 0.12s ease;
}

.mate-chat-msg.mate-chat-user:hover .mate-chat-user-actions,
.mate-chat-msg.mate-chat-user:focus-within .mate-chat-user-actions {
  opacity: 1;
}

/* ---- plans and predictions (propose_plan / resolve_prediction) ---- */
.mate-bar-plan {
  flex-direction: column;
  align-items: stretch;
  gap: 6px;
  padding: 7px 10px;
  border-left-color: var(--jp-brand-color1);
  background: color-mix(in srgb, var(--jp-brand-color1) 7%, transparent);
}

.mate-plan-body {
  display: flex;
  flex-direction: column;
  gap: 3px;
  font-family: var(--jp-ui-font-family);
  font-size: var(--jp-ui-font-size1);
  color: var(--jp-ui-font-color1);
  line-height: 1.45;
}

.mate-plan-title {
  font-weight: 500;
  color: var(--jp-ui-font-color0);
}

.mate-plan-steps {
  margin: 2px 0 4px;
  padding-left: 22px;
}

.mate-plan-steps li {
  margin: 1px 0;
}

.mate-plan-row {
  display: flex;
  gap: 8px;
}

.mate-plan-label {
  flex: none;
  min-width: 76px;
  color: var(--jp-ui-font-color2);
}

.mate-plan-prediction > span:last-child {
  font-weight: 500;
  color: var(--jp-ui-font-color0);
}

.mate-plan {
  margin: 0 0 2px var(--mate-gutter);
}

.mate-plan > .mate-plan-body {
  margin: 4px 0 6px;
  padding: 6px 10px;
  border-left: 2px solid var(--jp-border-color1);
}

.mate-plan-line {
  display: flex;
  align-items: baseline;
  gap: 10px;
  max-width: 100%;
  padding: 0;
  border: 0;
  background: none;
  color: var(--jp-ui-font-color2);
  font-family: var(--jp-ui-font-family);
  font-size: var(--jp-ui-font-size0);
  text-align: left;
  cursor: pointer;
}

.mate-plan-line .mate-plan-label {
  min-width: 0;
}

.mate-plan-pred {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  min-width: 0;
}

.mate-verdict {
  flex: none;
  padding: 0 6px;
  border-radius: 8px;
  font-weight: 500;
}

.mate-verdict-held {
  color: var(--jp-success-color1);
  background: color-mix(in srgb, var(--jp-success-color1) 12%, transparent);
}

.mate-verdict-failed {
  color: var(--jp-error-color1);
  background: color-mix(in srgb, var(--jp-error-color1) 12%, transparent);
}

.mate-verdict-inconclusive,
.mate-verdict-open {
  color: var(--jp-ui-font-color2);
  background: color-mix(in srgb, var(--jp-ui-font-color2) 10%, transparent);
}

.mate-plan-row.mate-verdict-held,
.mate-plan-row.mate-verdict-failed,
.mate-plan-row.mate-verdict-inconclusive {
  background: none;
  padding: 0;
  border-radius: 0;
  font-weight: normal;
}

.mate-plan-row.mate-verdict-held .mate-plan-label {
  color: var(--jp-success-color1);
}

.mate-plan-row.mate-verdict-failed .mate-plan-label {
  color: var(--jp-error-color1);
}

/* ---- project memory: findings and runs in the Drawer ---- */
.mate-drawer-badge.mate-warn {
  color: var(--jp-warn-color1);
}

.mate-finding {
  display: flex;
  flex-direction: column;
  gap: 2px;
  padding: 6px 8px;
  border-left: 2px solid var(--jp-border-color1);
  margin-bottom: 4px;
}

.mate-finding-changed {
  border-left-color: var(--jp-warn-color1);
}

.mate-finding-gone {
  border-left-color: var(--jp-error-color1);
}

.mate-finding-top {
  display: flex;
  align-items: center;
  gap: 6px;
  font-size: var(--jp-ui-font-size0);
}

.mate-finding-top > .mate-link {
  margin-left: auto;
  opacity: 0;
}

.mate-finding:hover .mate-finding-top > .mate-link {
  opacity: 1;
}

.mate-finding-kind {
  color: var(--jp-ui-font-color2);
  text-transform: uppercase;
  letter-spacing: 0.04em;
  font-size: calc(var(--jp-ui-font-size0) * 0.92);
}

.mate-kind-ruled_out {
  color: var(--jp-ui-font-color3);
}

.mate-kind-open_question {
  color: var(--jp-brand-color1);
}

.mate-finding-flag {
  color: var(--jp-warn-color1);
  font-weight: 500;
}

.mate-finding-flag.mate-gone {
  color: var(--jp-error-color1);
}

.mate-finding-note {
  padding: 0;
  border: 0;
  background: none;
  color: var(--jp-ui-font-color0);
  font-family: var(--jp-ui-font-family);
  font-size: var(--jp-ui-font-size1);
  line-height: 1.4;
  text-align: left;
  cursor: pointer;
}

.mate-finding-note:hover {
  color: var(--jp-brand-color1);
}

.mate-finding-meta {
  color: var(--jp-ui-font-color3);
  font-size: var(--jp-ui-font-size0);
}

.mate-runs-tools {
  display: flex;
  align-items: center;
  gap: 8px;
  margin-bottom: 4px;
  font-size: var(--jp-ui-font-size0);
}

.mate-runs-metric {
  font-size: var(--jp-ui-font-size0);
  background: var(--jp-layout-color1);
  color: var(--jp-ui-font-color1);
  border: 1px solid var(--jp-border-color1);
  border-radius: 2px;
}

.mate-runs-hint {
  color: var(--jp-ui-font-color3);
}

.mate-run {
  display: grid;
  grid-template-columns: auto minmax(0, 1fr) 70px auto auto;
  align-items: center;
  gap: 6px;
  padding: 2px 0;
  font-size: var(--jp-ui-font-size1);
}

.mate-run-selected {
  background: color-mix(in srgb, var(--jp-brand-color1) 8%, transparent);
}

.mate-run-check {
  margin: 0;
}

.mate-run-name {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  padding: 0;
  border: 0;
  background: none;
  color: var(--jp-ui-font-color1);
  font-family: var(--jp-ui-font-family);
  font-size: var(--jp-ui-font-size1);
  text-align: left;
  cursor: pointer;
}

.mate-run-name:hover {
  color: var(--jp-brand-color1);
}

.mate-run-bar {
  height: 6px;
  background: var(--jp-layout-color2);
  border-radius: 3px;
  overflow: hidden;
}

.mate-run-fill {
  display: block;
  height: 100%;
  background: var(--jp-brand-color2);
}

.mate-run-val {
  min-width: 48px;
  text-align: right;
  font-variant-numeric: tabular-nums;
  color: var(--jp-ui-font-color1);
}

.mate-run-best {
  font-weight: 600;
  color: var(--jp-success-color1);
}

.mate-run > .mate-link {
  opacity: 0;
}

.mate-run:hover > .mate-link {
  opacity: 1;
}

.mate-runs-compare {
  margin-top: 8px;
  overflow-x: auto;
}

.mate-compare-table {
  border-collapse: collapse;
  font-size: var(--jp-ui-font-size0);
  font-variant-numeric: tabular-nums;
}

.mate-compare-table th,
.mate-compare-table td {
  padding: 2px 8px;
  text-align: right;
  border-bottom: 1px solid var(--jp-border-color2);
  white-space: nowrap;
}

.mate-compare-table th {
  color: var(--jp-ui-font-color1);
  font-weight: 500;
}

.mate-compare-table .mate-compare-key {
  text-align: left;
  color: var(--jp-ui-font-color2);
}

.mate-compare-section td {
  text-align: left;
  padding-top: 6px;
  color: var(--jp-ui-font-color3);
  text-transform: uppercase;
  letter-spacing: 0.04em;
  border-bottom: 0;
}

/* ---- papers in the Drawer ---- */
.mate-papers-add {
  display: flex;
  gap: 6px;
  align-items: center;
  margin-bottom: 6px;
}

.mate-papers-input {
  flex: 1;
  min-width: 0;
  padding: 2px 6px;
  border: 1px solid var(--jp-border-color1);
  border-radius: 2px;
  background: var(--jp-layout-color1);
  color: var(--jp-ui-font-color1);
  font-size: var(--jp-ui-font-size1);
}

.mate-paper {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 4px 0;
}

.mate-paper .mate-outline-col {
  flex: 1;
  min-width: 0;
}

.mate-paper-actions {
  display: flex;
  gap: 8px;
  flex: none;
}
`,""]),r.d(e,{},{A:n})},314(o){o.exports=function(o){var e=[];return e.toString=function(){return this.map(function(e){var r="",a=void 0!==e[5];return e[4]&&(r+="@supports (".concat(e[4],") {")),e[2]&&(r+="@media ".concat(e[2]," {")),a&&(r+="@layer".concat(e[5].length>0?" ".concat(e[5]):""," {")),r+=o(e),a&&(r+="}"),e[2]&&(r+="}"),e[4]&&(r+="}"),r}).join("")},e.i=function(o,r,a,t,i){"string"==typeof o&&(o=[[null,o,void 0]]);var n={};if(a)for(var l=0;l<this.length;l++){var p=this[l][0];null!=p&&(n[p]=!0)}for(var d=0;d<o.length;d++){var c=[].concat(o[d]);a&&n[c[0]]||(void 0!==i&&(void 0===c[5]||(c[1]="@layer".concat(c[5].length>0?" ".concat(c[5]):""," {").concat(c[1],"}")),c[5]=i),r&&(c[2]&&(c[1]="@media ".concat(c[2]," {").concat(c[1],"}")),c[2]=r),t&&(c[4]?(c[1]="@supports (".concat(c[4],") {").concat(c[1],"}"),c[4]=t):c[4]="".concat(t)),e.push(c))}},e}},601(o){o.exports=function(o){return o[1]}},72(o){var e=[];function r(o){for(var r=-1,a=0;a<e.length;a++)if(e[a].identifier===o){r=a;break}return r}function a(o,a){for(var t={},i=[],n=0;n<o.length;n++){var l=o[n],p=a.base?l[0]+a.base:l[0],d=t[p]||0,c="".concat(p," ").concat(d);t[p]=d+1;var s=r(c),m={css:l[1],media:l[2],sourceMap:l[3],supports:l[4],layer:l[5]};if(-1!==s)e[s].references++,e[s].updater(m);else{var f=function(o,e){var r=e.domAPI(e);return r.update(o),function(e){e?(e.css!==o.css||e.media!==o.media||e.sourceMap!==o.sourceMap||e.supports!==o.supports||e.layer!==o.layer)&&r.update(o=e):r.remove()}}(m,a);a.byIndex=n,e.splice(n,0,{identifier:c,updater:f,references:1})}i.push(c)}return i}o.exports=function(o,t){var i=a(o=o||[],t=t||{});return function(o){o=o||[];for(var n=0;n<i.length;n++){var l=r(i[n]);e[l].references--}for(var p=a(o,t),d=0;d<i.length;d++){var c=r(i[d]);0===e[c].references&&(e[c].updater(),e.splice(c,1))}i=p}}},659(o){var e={};o.exports=function(o,r){var a=function(o){if(void 0===e[o]){var r=document.querySelector(o);if(window.HTMLIFrameElement&&r instanceof window.HTMLIFrameElement)try{r=r.contentDocument.head}catch(o){r=null}e[o]=r}return e[o]}(o);if(!a)throw Error("Couldn't find a style target. This probably means that the value for the 'insert' parameter is invalid.");a.appendChild(r)}},540(o){o.exports=function(o){var e=document.createElement("style");return o.setAttributes(e,o.attributes),o.insert(e,o.options),e}},56(o,e,r){o.exports=function(o){var e=r.nc;e&&o.setAttribute("nonce",e)}},825(o){o.exports=function(o){if("u"<typeof document)return{update:function(){},remove:function(){}};var e=o.insertStyleElement(o);return{update:function(r){var a,t,i;a="",r.supports&&(a+="@supports (".concat(r.supports,") {")),r.media&&(a+="@media ".concat(r.media," {")),(t=void 0!==r.layer)&&(a+="@layer".concat(r.layer.length>0?" ".concat(r.layer):""," {")),a+=r.css,t&&(a+="}"),r.media&&(a+="}"),r.supports&&(a+="}"),(i=r.sourceMap)&&"u">typeof btoa&&(a+="\n/*# sourceMappingURL=data:application/json;base64,".concat(btoa(unescape(encodeURIComponent(JSON.stringify(i))))," */")),o.styleTagTransform(a,e,o.options)},remove:function(){var o;null===(o=e).parentNode||o.parentNode.removeChild(o)}}}},113(o){o.exports=function(o,e){if(e.styleSheet)e.styleSheet.cssText=o;else{for(;e.firstChild;)e.removeChild(e.firstChild);e.appendChild(document.createTextNode(o))}}},579(o,e,r){var a=r(72),t=r.n(a),i=r(825),n=r.n(i),l=r(659),p=r.n(l),d=r(56),c=r.n(d),s=r(540),m=r.n(s),f=r(113),u=r.n(f),v=r(475),b={};b.styleTagTransform=u(),b.setAttributes=c(),b.insert=p().bind(null,"head"),b.domAPI=n(),b.insertStyleElement=m(),t()(v.A,b),v.A&&v.A.locals&&v.A.locals}}]);