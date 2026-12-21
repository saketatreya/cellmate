"use strict";(self.rspackChunkclaude_cell=self.rspackChunkclaude_cell||[]).push([[232],{475(r,o,c){var e=c(601),a=c.n(e),t=c(314),n=(c.n(t))()(a());n.push([r.id,`/* claude-cell. Theme variables only, so light and dark both work. */

:root {
  --cc-claude: #d97757;
  --cc-agy: #4c8bf5;
}

.cc-hidden {
  display: none !important;
}

/* ---- composer ------------------------------------------------------------ */

.cc-composer {
  box-sizing: border-box;
  background: var(--jp-layout-color1);
  font-family: var(--jp-ui-font-family);
  font-size: var(--jp-ui-font-size1);
  overflow: hidden;
}

.cc-composer-inner {
  box-sizing: border-box;
  padding: 8px 12px 6px;
  border-top: var(--jp-border-width) solid var(--jp-border-color2);
}

.cc-row {
  display: flex;
  gap: 6px;
  align-items: flex-end;
}

.cc-input {
  flex: 1 1 auto;
  min-height: 34px;
  max-height: 220px;
  resize: none;
  box-sizing: border-box;
  padding: 7px 10px;
  border: var(--jp-border-width) solid var(--jp-border-color1);
  border-radius: 8px;
  background: var(--jp-layout-color0);
  color: var(--jp-ui-font-color0);
  font-family: var(--jp-ui-font-family);
  font-size: var(--jp-ui-font-size2, 14px);
  line-height: 1.4;
  outline: none;
}

.cc-input:focus {
  border-color: var(--jp-brand-color1);
  box-shadow: 0 0 0 1px var(--jp-brand-color1);
}

.cc-select {
  height: 34px;
  max-width: 13em;
  padding: 0 6px;
  border: var(--jp-border-width) solid var(--jp-border-color1);
  border-radius: 8px;
  background: var(--jp-layout-color0);
  color: var(--jp-ui-font-color1);
  font-size: var(--jp-ui-font-size1);
}

.cc-send {
  height: 34px;
  min-width: 64px;
  padding: 0 14px;
  border: none;
  border-radius: 8px;
  background: var(--jp-brand-color1);
  color: white;
  font-weight: 600;
  cursor: pointer;
}

.cc-send.cc-stop {
  background: var(--jp-error-color1);
}

.cc-status {
  min-height: 0;
  margin-top: 4px;
  color: var(--jp-ui-font-color2);
  font-size: var(--jp-ui-font-size0);
}

.cc-status:empty {
  display: none;
}

.cc-status.cc-warn {
  color: var(--jp-warn-color0);
}

.cc-status.cc-error {
  color: var(--jp-error-color0);
}

.cc-chips {
  display: flex;
  flex-wrap: wrap;
  gap: 4px;
  margin-bottom: 6px;
}

.cc-chip {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  padding: 1px 4px 1px 8px;
  border-radius: 10px;
  background: var(--jp-layout-color2);
  color: var(--jp-ui-font-color1);
  font-size: var(--jp-ui-font-size0);
}

.cc-chip-x {
  border: none;
  background: none;
  color: var(--jp-ui-font-color2);
  cursor: pointer;
  padding: 0 4px;
}

.cc-bar {
  margin-bottom: 6px;
}

.cc-rename {
  display: flex;
  align-items: center;
  gap: 6px;
  color: var(--jp-ui-font-color2);
}

.cc-rename-input {
  min-width: 22em;
  padding: 3px 6px;
  border: var(--jp-border-width) solid var(--jp-border-color1);
  border-radius: 6px;
  background: var(--jp-layout-color0);
  color: var(--jp-ui-font-color0);
  font-family: var(--jp-code-font-family);
  font-size: var(--jp-ui-font-size1);
}

.cc-dim {
  color: var(--jp-ui-font-color3);
}

/* ---- buttons in cells ------------------------------------------------------- */

.cc-btn {
  padding: 1px 8px;
  border: var(--jp-border-width) solid var(--jp-border-color1);
  border-radius: 6px;
  background: var(--jp-layout-color1);
  color: var(--jp-ui-font-color1);
  font-size: var(--jp-ui-font-size0);
  cursor: pointer;
}

.cc-btn:hover {
  background: var(--jp-layout-color2);
}

.cc-btn.cc-primary {
  border-color: var(--jp-brand-color1);
  background: var(--jp-brand-color1);
  color: white;
}

.cc-btn.cc-warn {
  border-color: var(--jp-warn-color1);
  color: var(--jp-warn-color0);
}

/* ---- the researcher's request ---------------------------------------------- */

.jp-Cell.cc-prompt {
  --cc-color: var(--cc-claude);
  margin-top: 14px;
}

.jp-Cell.cc-prompt.cc-by-agy {
  --cc-color: var(--cc-agy);
}

.jp-Cell.cc-prompt .jp-Cell-inputWrapper {
  border-left: 3px solid var(--cc-color);
  border-radius: 0 8px 8px 0;
  background: var(--jp-layout-color2);
}

.jp-Cell.cc-prompt .jp-RenderedMarkdown {
  font-size: var(--jp-content-font-size2, 15px);
  font-weight: 500;
}

.jp-Cell.cc-prompt .jp-RenderedMarkdown > *:last-child {
  margin-bottom: 0;
}

/* JupyterLab's cell header and footer are zero-height until something lives there. */
.jp-CellHeader:has(> .cc-head),
.jp-CellFooter:has(> .cc-approval),
.jp-CellFooter:has(> .cc-fixbar) {
  height: auto;
}

.cc-head {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 0 4px 3px calc(var(--jp-cell-prompt-width, 64px) + 4px);
  font-family: var(--jp-ui-font-family);
  font-size: var(--jp-ui-font-size0);
  color: var(--jp-ui-font-color2);
}

.cc-who {
  color: var(--cc-color);
  font-weight: 600;
}

.cc-model {
  padding: 0 5px;
  border-radius: 4px;
  background: var(--jp-layout-color2);
  font-family: var(--jp-code-font-family);
}

.cc-spacer {
  flex: 1 1 auto;
}

.cc-state.cc-busy::before {
  content: '';
  display: inline-block;
  width: 7px;
  height: 7px;
  margin-right: 5px;
  border-radius: 50%;
  background: var(--cc-color);
  animation: cc-pulse 1.2s ease-in-out infinite;
}

.cc-state.cc-warn,
.cc-step.cc-warn {
  color: var(--jp-warn-color0);
}

.cc-state.cc-error {
  color: var(--jp-error-color0);
}

@keyframes cc-pulse {
  0%, 100% { opacity: 0.25; }
  50% { opacity: 1; }
}

.cc-activity {
  margin: 0 4px 4px calc(var(--jp-cell-prompt-width, 64px) + 4px);
  padding: 6px 8px;
  border-radius: 6px;
  background: var(--jp-layout-color1);
  border: var(--jp-border-width) dashed var(--jp-border-color2);
  font-size: var(--jp-ui-font-size0);
  color: var(--jp-ui-font-color2);
}

.cc-peek summary {
  cursor: pointer;
}

.cc-peek pre {
  margin: 4px 0 6px 12px;
  padding: 4px 6px;
  max-height: 16em;
  overflow: auto;
  background: var(--jp-layout-color0);
  font-family: var(--jp-code-font-family);
  font-size: var(--jp-code-font-size);
  white-space: pre-wrap;
}

.cc-peek-out {
  color: var(--jp-ui-font-color1);
}

/* ---- the agent's cells ----------------------------------------------------- */

.jp-Cell.cc-agent {
  --cc-color: var(--cc-claude);
  position: relative;
}

.jp-Cell.cc-agent.cc-by-agy {
  --cc-color: var(--cc-agy);
}

.jp-Cell.cc-agent .jp-Cell-inputWrapper {
  box-shadow: inset 2px 0 0 color-mix(in srgb, var(--cc-color) 70%, transparent);
}

.jp-Cell.cc-note .jp-Cell-inputWrapper {
  box-shadow: inset 2px 0 0 color-mix(in srgb, var(--cc-color) 35%, transparent);
}

.cc-label {
  position: absolute;
  top: 2px;
  right: 8px;
  z-index: 2;
  color: var(--cc-color);
  font-family: var(--jp-ui-font-family);
  font-size: 10px;
  letter-spacing: 0.02em;
  opacity: 0.75;
  pointer-events: none;
}

.jp-Cell.jp-mod-active > .cc-label {
  display: none;
}

/* ---- approvals and errors ----------------------------------------------------- */

.cc-approval {
  margin: 6px 4px 6px calc(var(--jp-cell-prompt-width, 64px) + 4px);
  padding: 8px 10px;
  border: 1px solid var(--jp-warn-color1);
  border-radius: 8px;
  background: color-mix(in srgb, var(--jp-warn-color3) 40%, var(--jp-layout-color0));
  font-family: var(--jp-ui-font-family);
  font-size: var(--jp-ui-font-size1);
}

.cc-approval-why {
  white-space: pre-wrap;
  color: var(--jp-ui-font-color0);
}

.cc-approval-row {
  display: flex;
  align-items: center;
  gap: 6px;
  margin-top: 6px;
}

.cc-approval button {
  padding: 3px 14px;
  border-radius: 6px;
  border: var(--jp-border-width) solid var(--jp-border-color1);
  background: var(--jp-layout-color1);
  color: var(--jp-ui-font-color1);
  cursor: pointer;
}

.cc-approval .cc-yes {
  border-color: var(--jp-brand-color1);
  background: var(--jp-brand-color1);
  color: white;
  font-weight: 600;
}

.cc-reason {
  flex: 1 1 auto;
  padding: 3px 6px;
  border: var(--jp-border-width) solid var(--jp-border-color2);
  border-radius: 6px;
  background: var(--jp-layout-color0);
  color: var(--jp-ui-font-color1);
}

.cc-diff {
  margin: 6px 0;
  padding: 6px 8px;
  max-height: 24em;
  overflow: auto;
  border-radius: 6px;
  background: var(--jp-layout-color0);
  font-family: var(--jp-code-font-family);
  font-size: var(--jp-code-font-size);
}

.cc-diff .cc-add {
  color: var(--jp-success-color0, #1a7f37);
  background: color-mix(in srgb, var(--jp-success-color3, #dafbe1) 45%, transparent);
}

.cc-diff .cc-del {
  color: var(--jp-error-color0);
  background: color-mix(in srgb, var(--jp-error-color3) 45%, transparent);
}

.cc-diff .cc-same {
  color: var(--jp-ui-font-color2);
}

.cc-fixbar {
  display: flex;
  gap: 6px;
  margin: 2px 4px 6px calc(var(--jp-cell-prompt-width, 64px) + 4px);
}

.cc-fix {
  border-color: var(--cc-claude);
  color: var(--cc-claude);
}

/* ---- status bar ------------------------------------------------------------ */

.cc-usage {
  padding: 0 8px;
  font-size: var(--jp-ui-font-size0);
  color: var(--jp-ui-font-color2);
  line-height: 24px;
}

.cc-usage.cc-warn {
  color: var(--jp-warn-color0);
  font-weight: 600;
}
`,""]),c.d(o,{},{A:n})},314(r){r.exports=function(r){var o=[];return o.toString=function(){return this.map(function(o){var c="",e=void 0!==o[5];return o[4]&&(c+="@supports (".concat(o[4],") {")),o[2]&&(c+="@media ".concat(o[2]," {")),e&&(c+="@layer".concat(o[5].length>0?" ".concat(o[5]):""," {")),c+=r(o),e&&(c+="}"),o[2]&&(c+="}"),o[4]&&(c+="}"),c}).join("")},o.i=function(r,c,e,a,t){"string"==typeof r&&(r=[[null,r,void 0]]);var n={};if(e)for(var p=0;p<this.length;p++){var i=this[p][0];null!=i&&(n[i]=!0)}for(var l=0;l<r.length;l++){var d=[].concat(r[l]);e&&n[d[0]]||(void 0!==t&&(void 0===d[5]||(d[1]="@layer".concat(d[5].length>0?" ".concat(d[5]):""," {").concat(d[1],"}")),d[5]=t),c&&(d[2]&&(d[1]="@media ".concat(d[2]," {").concat(d[1],"}")),d[2]=c),a&&(d[4]?(d[1]="@supports (".concat(d[4],") {").concat(d[1],"}"),d[4]=a):d[4]="".concat(a)),o.push(d))}},o}},601(r){r.exports=function(r){return r[1]}},72(r){var o=[];function c(r){for(var c=-1,e=0;e<o.length;e++)if(o[e].identifier===r){c=e;break}return c}function e(r,e){for(var a={},t=[],n=0;n<r.length;n++){var p=r[n],i=e.base?p[0]+e.base:p[0],l=a[i]||0,d="".concat(i," ").concat(l);a[i]=l+1;var s=c(d),u={css:p[1],media:p[2],sourceMap:p[3],supports:p[4],layer:p[5]};if(-1!==s)o[s].references++,o[s].updater(u);else{var f=function(r,o){var c=o.domAPI(o);return c.update(r),function(o){o?(o.css!==r.css||o.media!==r.media||o.sourceMap!==r.sourceMap||o.supports!==r.supports||o.layer!==r.layer)&&c.update(r=o):c.remove()}}(u,e);e.byIndex=n,o.splice(n,0,{identifier:d,updater:f,references:1})}t.push(d)}return t}r.exports=function(r,a){var t=e(r=r||[],a=a||{});return function(r){r=r||[];for(var n=0;n<t.length;n++){var p=c(t[n]);o[p].references--}for(var i=e(r,a),l=0;l<t.length;l++){var d=c(t[l]);0===o[d].references&&(o[d].updater(),o.splice(d,1))}t=i}}},659(r){var o={};r.exports=function(r,c){var e=function(r){if(void 0===o[r]){var c=document.querySelector(r);if(window.HTMLIFrameElement&&c instanceof window.HTMLIFrameElement)try{c=c.contentDocument.head}catch(r){c=null}o[r]=c}return o[r]}(r);if(!e)throw Error("Couldn't find a style target. This probably means that the value for the 'insert' parameter is invalid.");e.appendChild(c)}},540(r){r.exports=function(r){var o=document.createElement("style");return r.setAttributes(o,r.attributes),r.insert(o,r.options),o}},56(r,o,c){r.exports=function(r){var o=c.nc;o&&r.setAttribute("nonce",o)}},825(r){r.exports=function(r){if("u"<typeof document)return{update:function(){},remove:function(){}};var o=r.insertStyleElement(r);return{update:function(c){var e,a,t;e="",c.supports&&(e+="@supports (".concat(c.supports,") {")),c.media&&(e+="@media ".concat(c.media," {")),(a=void 0!==c.layer)&&(e+="@layer".concat(c.layer.length>0?" ".concat(c.layer):""," {")),e+=c.css,a&&(e+="}"),c.media&&(e+="}"),c.supports&&(e+="}"),(t=c.sourceMap)&&"u">typeof btoa&&(e+="\n/*# sourceMappingURL=data:application/json;base64,".concat(btoa(unescape(encodeURIComponent(JSON.stringify(t))))," */")),r.styleTagTransform(e,o,r.options)},remove:function(){var r;null===(r=o).parentNode||r.parentNode.removeChild(r)}}}},113(r){r.exports=function(r,o){if(o.styleSheet)o.styleSheet.cssText=r;else{for(;o.firstChild;)o.removeChild(o.firstChild);o.appendChild(document.createTextNode(r))}}},579(r,o,c){var e=c(72),a=c.n(e),t=c(825),n=c.n(t),p=c(659),i=c.n(p),l=c(56),d=c.n(l),s=c(540),u=c.n(s),f=c(113),v=c.n(f),x=c(475),b={};b.styleTagTransform=v(),b.setAttributes=d(),b.insert=i().bind(null,"head"),b.domAPI=n(),b.insertStyleElement=u(),a()(x.A,b),x.A&&x.A.locals&&x.A.locals}}]);