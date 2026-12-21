"use strict";(self.rspackChunkcellmate=self.rspackChunkcellmate||[]).push([[232],{475(e,t,o){var r=o(601),a=o.n(r),n=o(314),i=(o.n(n))()(a());i.push([e.id,`/*
 * cellmate: the agent as part of the notebook.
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

/* ---- the thread --------------------------------------------------------------- */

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
  .mate-ask.mate-running .mate-bead {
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

.jp-Notebook .jp-Cell.mate-request .jp-MarkdownOutput > :last-child {
  margin-bottom: 0;
}

/* ---- header and footer slots ---------------------------------------------------- */

.jp-Cell > .jp-CellHeader:has(> .mate-bar, > .mate-ask),
.jp-Cell > .jp-CellFooter:has(> .mate-meta, > .mate-fix, > .mate-changed, > .mate-steps, > .mate-bar) {
  height: auto;
}

/* ---- where you ask ----------------------------------------------------------------- */

.mate-ask {
  display: grid;
  grid-template-columns: var(--mate-gutter) minmax(0, 1fr);
  position: relative;
  align-items: start;
  font-family: var(--jp-ui-font-family);
}

/* at the end of the notebook: the row after the last cell */
.mate-ask-end {
  margin: 6px calc(var(--jp-notebook-padding) + var(--jp-cell-padding)) 40vh;
}

/* opened on a cell, in its header */
.mate-ask-cell {
  margin: 2px 0 6px;
}

.mate-bead {
  grid-column: 1;
  grid-row: 1;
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

.mate-ask.mate-running .mate-bead {
  border-color: var(--mate-live);
  background: var(--mate-live);
}

.mate-ask-input,
.mate-ask-working {
  grid-column: 2;
  grid-row: 1;
}

.mate-ask-input {
  box-sizing: border-box;
  width: 100%;
  min-height: calc(var(--jp-content-font-size1) * 1.5 + 2 * var(--jp-code-padding) + 2px);
  resize: none;
  overflow: hidden;
  padding: var(--jp-code-padding) 8.5em var(--jp-code-padding) calc(var(--jp-code-padding) + 4px);
  border: var(--jp-border-width) solid var(--jp-cell-editor-border-color);
  border-radius: 0;
  background: var(--jp-cell-editor-background);
  color: var(--jp-content-font-color1);
  font-family: var(--jp-content-font-family);
  font-size: var(--jp-content-font-size1);
  line-height: 1.5;
  outline: none;
}

.mate-ask-input:focus {
  border-color: var(--jp-cell-editor-active-border-color);
  background: var(--jp-cell-editor-active-background);
}

.mate-ask-input::placeholder {
  color: var(--jp-ui-font-color3);
}

.mate-ask.mate-running .mate-ask-input {
  visibility: hidden;
}

.mate-ask-working {
  align-self: center;
  padding: var(--jp-code-padding) 6em var(--jp-code-padding) calc(var(--jp-code-padding) + 5px);
  color: var(--jp-ui-font-color2);
  font-size: var(--jp-ui-font-size1);
  white-space: pre;
  overflow: hidden;
  text-overflow: ellipsis;
  pointer-events: none;
}

.mate-ask:not(.mate-running) .mate-ask-working {
  display: none;
}

/* the agent and model, inside the field's right end */
.mate-chip,
.mate-stop {
  grid-column: 2;
  grid-row: 1;
  justify-self: end;
  margin: calc(var(--jp-code-padding) - 1px) 5px 0 0;
  font-family: var(--jp-ui-font-family);
  font-size: var(--jp-ui-font-size1);
  line-height: 20px;
  cursor: pointer;
}

.mate-chip {
  display: inline-flex;
  align-items: center;
  gap: 1px;
  max-width: 16em;
  padding: 0 6px;
  border: none;
  border-radius: 3px;
  background: none;
  color: var(--jp-ui-font-color2);
  white-space: nowrap;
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
}

.mate-stop:hover {
  border-color: var(--jp-ui-font-color3);
}

.mate-stop[hidden],
.mate-chip[hidden] {
  display: none;
}

/* ---- under a request: what happened -------------------------------------------- */

.mate-meta,
.mate-steps,
.mate-fix,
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

/* actions on a finished request show when you're on it */
.jp-Cell.mate-request:not(.mate-state-working, .mate-state-waiting, .mate-state-draft) .mate-meta .mate-link:not(.mate-warn) {
  opacity: 0;
  transition: opacity 0.12s;
}

.jp-Cell.mate-request:is(:hover, .jp-mod-active, :focus-within) .mate-meta .mate-link {
  opacity: 1;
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
.mate-stop:focus-visible {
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

/* ---- the agent waiting on you, and working on a cell ------------------------------ */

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

/* a change shown without the in-editor diff (e.g. a rendered markdown cell) */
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

/* ---- under an error ------------------------------------------------------------- */

.mate-fix {
  display: flex;
  column-gap: 14px;
  padding: 0 0 4px;
}

/* ---- menu and status bar -------------------------------------------------------- */

.mate-menu .lm-Menu-item.mate-menu-header {
  color: var(--jp-ui-font-color1);
  font-weight: 600;
}

.mate-menu .lm-Menu-item.mate-menu-note {
  color: var(--jp-ui-font-color3);
}

.mate-usage {
  padding: 0 6px;
  line-height: 24px;
  font-size: var(--jp-ui-font-size1);
  color: var(--jp-ui-font-color2);
  white-space: nowrap;
}

.mate-usage.mate-warn {
  color: var(--jp-warn-color0);
}
`,""]),o.d(t,{},{A:i})},314(e){e.exports=function(e){var t=[];return t.toString=function(){return this.map(function(t){var o="",r=void 0!==t[5];return t[4]&&(o+="@supports (".concat(t[4],") {")),t[2]&&(o+="@media ".concat(t[2]," {")),r&&(o+="@layer".concat(t[5].length>0?" ".concat(t[5]):""," {")),o+=e(t),r&&(o+="}"),t[2]&&(o+="}"),t[4]&&(o+="}"),o}).join("")},t.i=function(e,o,r,a,n){"string"==typeof e&&(e=[[null,e,void 0]]);var i={};if(r)for(var l=0;l<this.length;l++){var p=this[l][0];null!=p&&(i[p]=!0)}for(var c=0;c<e.length;c++){var d=[].concat(e[c]);r&&i[d[0]]||(void 0!==n&&(void 0===d[5]||(d[1]="@layer".concat(d[5].length>0?" ".concat(d[5]):""," {").concat(d[1],"}")),d[5]=n),o&&(d[2]&&(d[1]="@media ".concat(d[2]," {").concat(d[1],"}")),d[2]=o),a&&(d[4]?(d[1]="@supports (".concat(d[4],") {").concat(d[1],"}"),d[4]=a):d[4]="".concat(a)),t.push(d))}},t}},601(e){e.exports=function(e){return e[1]}},72(e){var t=[];function o(e){for(var o=-1,r=0;r<t.length;r++)if(t[r].identifier===e){o=r;break}return o}function r(e,r){for(var a={},n=[],i=0;i<e.length;i++){var l=e[i],p=r.base?l[0]+r.base:l[0],c=a[p]||0,d="".concat(p," ").concat(c);a[p]=c+1;var s=o(d),m={css:l[1],media:l[2],sourceMap:l[3],supports:l[4],layer:l[5]};if(-1!==s)t[s].references++,t[s].updater(m);else{var u=function(e,t){var o=t.domAPI(t);return o.update(e),function(t){t?(t.css!==e.css||t.media!==e.media||t.sourceMap!==e.sourceMap||t.supports!==e.supports||t.layer!==e.layer)&&o.update(e=t):o.remove()}}(m,r);r.byIndex=i,t.splice(i,0,{identifier:d,updater:u,references:1})}n.push(d)}return n}e.exports=function(e,a){var n=r(e=e||[],a=a||{});return function(e){e=e||[];for(var i=0;i<n.length;i++){var l=o(n[i]);t[l].references--}for(var p=r(e,a),c=0;c<n.length;c++){var d=o(n[c]);0===t[d].references&&(t[d].updater(),t.splice(d,1))}n=p}}},659(e){var t={};e.exports=function(e,o){var r=function(e){if(void 0===t[e]){var o=document.querySelector(e);if(window.HTMLIFrameElement&&o instanceof window.HTMLIFrameElement)try{o=o.contentDocument.head}catch(e){o=null}t[e]=o}return t[e]}(e);if(!r)throw Error("Couldn't find a style target. This probably means that the value for the 'insert' parameter is invalid.");r.appendChild(o)}},540(e){e.exports=function(e){var t=document.createElement("style");return e.setAttributes(t,e.attributes),e.insert(t,e.options),t}},56(e,t,o){e.exports=function(e){var t=o.nc;t&&e.setAttribute("nonce",t)}},825(e){e.exports=function(e){if("u"<typeof document)return{update:function(){},remove:function(){}};var t=e.insertStyleElement(e);return{update:function(o){var r,a,n;r="",o.supports&&(r+="@supports (".concat(o.supports,") {")),o.media&&(r+="@media ".concat(o.media," {")),(a=void 0!==o.layer)&&(r+="@layer".concat(o.layer.length>0?" ".concat(o.layer):""," {")),r+=o.css,a&&(r+="}"),o.media&&(r+="}"),o.supports&&(r+="}"),(n=o.sourceMap)&&"u">typeof btoa&&(r+="\n/*# sourceMappingURL=data:application/json;base64,".concat(btoa(unescape(encodeURIComponent(JSON.stringify(n))))," */")),e.styleTagTransform(r,t,e.options)},remove:function(){var e;null===(e=t).parentNode||e.parentNode.removeChild(e)}}}},113(e){e.exports=function(e,t){if(t.styleSheet)t.styleSheet.cssText=e;else{for(;t.firstChild;)t.removeChild(t.firstChild);t.appendChild(document.createTextNode(e))}}},579(e,t,o){var r=o(72),a=o.n(r),n=o(825),i=o.n(n),l=o(659),p=o.n(l),c=o(56),d=o.n(c),s=o(540),m=o.n(s),u=o(113),f=o.n(u),v=o(475),h={};h.styleTagTransform=f(),h.setAttributes=d(),h.insert=p().bind(null,"head"),h.domAPI=i(),h.insertStyleElement=m(),a()(v.A,h),v.A&&v.A.locals&&v.A.locals}}]);