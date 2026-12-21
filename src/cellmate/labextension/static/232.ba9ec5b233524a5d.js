"use strict";(self.rspackChunkcellmate=self.rspackChunkcellmate||[]).push([[232],{475(e,o,r){var t=r(601),a=r.n(t),i=r(314),n=(r.n(i))()(a());n.push([e.id,`/*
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

.jp-Cell > .jp-CellHeader:has(> .mate-bar, > .mate-ask),
.jp-Cell > .jp-CellFooter:has(> .mate-meta, > .mate-fix, > .mate-out-actions, > .mate-changed, > .mate-steps, > .mate-bar) {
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

.jp-Cell.mate-request:is(:hover, .jp-mod-active, :focus-within) .mate-meta .mate-link,
.jp-Cell:is(:hover, .jp-mod-active, :focus-within) .mate-out-actions,
.jp-Cell .mate-out-actions:has(.mate-link-strong, .mate-stale-tag) {
  opacity: 1;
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
  overflow-y: auto;
  background: var(--jp-layout-color1);
  color: var(--jp-ui-font-color1);
  font-family: var(--jp-ui-font-family);
  font-size: var(--jp-ui-font-size1);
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
`,""]),r.d(o,{},{A:n})},314(e){e.exports=function(e){var o=[];return o.toString=function(){return this.map(function(o){var r="",t=void 0!==o[5];return o[4]&&(r+="@supports (".concat(o[4],") {")),o[2]&&(r+="@media ".concat(o[2]," {")),t&&(r+="@layer".concat(o[5].length>0?" ".concat(o[5]):""," {")),r+=e(o),t&&(r+="}"),o[2]&&(r+="}"),o[4]&&(r+="}"),r}).join("")},o.i=function(e,r,t,a,i){"string"==typeof e&&(e=[[null,e,void 0]]);var n={};if(t)for(var l=0;l<this.length;l++){var p=this[l][0];null!=p&&(n[p]=!0)}for(var c=0;c<e.length;c++){var d=[].concat(e[c]);t&&n[d[0]]||(void 0!==i&&(void 0===d[5]||(d[1]="@layer".concat(d[5].length>0?" ".concat(d[5]):""," {").concat(d[1],"}")),d[5]=i),r&&(d[2]&&(d[1]="@media ".concat(d[2]," {").concat(d[1],"}")),d[2]=r),a&&(d[4]?(d[1]="@supports (".concat(d[4],") {").concat(d[1],"}"),d[4]=a):d[4]="".concat(a)),o.push(d))}},o}},601(e){e.exports=function(e){return e[1]}},72(e){var o=[];function r(e){for(var r=-1,t=0;t<o.length;t++)if(o[t].identifier===e){r=t;break}return r}function t(e,t){for(var a={},i=[],n=0;n<e.length;n++){var l=e[n],p=t.base?l[0]+t.base:l[0],c=a[p]||0,d="".concat(p," ").concat(c);a[p]=c+1;var s=r(d),m={css:l[1],media:l[2],sourceMap:l[3],supports:l[4],layer:l[5]};if(-1!==s)o[s].references++,o[s].updater(m);else{var u=function(e,o){var r=o.domAPI(o);return r.update(e),function(o){o?(o.css!==e.css||o.media!==e.media||o.sourceMap!==e.sourceMap||o.supports!==e.supports||o.layer!==e.layer)&&r.update(e=o):r.remove()}}(m,t);t.byIndex=n,o.splice(n,0,{identifier:d,updater:u,references:1})}i.push(d)}return i}e.exports=function(e,a){var i=t(e=e||[],a=a||{});return function(e){e=e||[];for(var n=0;n<i.length;n++){var l=r(i[n]);o[l].references--}for(var p=t(e,a),c=0;c<i.length;c++){var d=r(i[c]);0===o[d].references&&(o[d].updater(),o.splice(d,1))}i=p}}},659(e){var o={};e.exports=function(e,r){var t=function(e){if(void 0===o[e]){var r=document.querySelector(e);if(window.HTMLIFrameElement&&r instanceof window.HTMLIFrameElement)try{r=r.contentDocument.head}catch(e){r=null}o[e]=r}return o[e]}(e);if(!t)throw Error("Couldn't find a style target. This probably means that the value for the 'insert' parameter is invalid.");t.appendChild(r)}},540(e){e.exports=function(e){var o=document.createElement("style");return e.setAttributes(o,e.attributes),e.insert(o,e.options),o}},56(e,o,r){e.exports=function(e){var o=r.nc;o&&e.setAttribute("nonce",o)}},825(e){e.exports=function(e){if("u"<typeof document)return{update:function(){},remove:function(){}};var o=e.insertStyleElement(e);return{update:function(r){var t,a,i;t="",r.supports&&(t+="@supports (".concat(r.supports,") {")),r.media&&(t+="@media ".concat(r.media," {")),(a=void 0!==r.layer)&&(t+="@layer".concat(r.layer.length>0?" ".concat(r.layer):""," {")),t+=r.css,a&&(t+="}"),r.media&&(t+="}"),r.supports&&(t+="}"),(i=r.sourceMap)&&"u">typeof btoa&&(t+="\n/*# sourceMappingURL=data:application/json;base64,".concat(btoa(unescape(encodeURIComponent(JSON.stringify(i))))," */")),e.styleTagTransform(t,o,e.options)},remove:function(){var e;null===(e=o).parentNode||e.parentNode.removeChild(e)}}}},113(e){e.exports=function(e,o){if(o.styleSheet)o.styleSheet.cssText=e;else{for(;o.firstChild;)o.removeChild(o.firstChild);o.appendChild(document.createTextNode(e))}}},579(e,o,r){var t=r(72),a=r.n(t),i=r(825),n=r.n(i),l=r(659),p=r.n(l),c=r(56),d=r.n(c),s=r(540),m=r.n(s),u=r(113),f=r.n(u),v=r(475),b={};b.styleTagTransform=f(),b.setAttributes=d(),b.insert=p().bind(null,"head"),b.domAPI=n(),b.insertStyleElement=m(),a()(v.A,b),v.A&&v.A.locals&&v.A.locals}}]);