/**
 * Multi-Tab General Research Chat Window (Ctrl/Cmd+Shift+O).
 *
 * Persisted auto-titled chat tabs (`~/.local/state/cellmate/...`) for
 * brainstorming, literature/equation derivations, and read-only kernel
 * inquiries (`peek` + `read_notebook`), plus 1-click "Open as notebook"
 * promotion into alternating Markdown & runnable Python code cells.
 */
import { Dialog, Notification, showDialog } from '@jupyterlab/apputils';
import { IRenderMimeRegistry } from '@jupyterlab/rendermime';
import { LabIcon } from '@jupyterlab/ui-components';
import { UUID } from '@lumino/coreutils';
import { Widget } from '@lumino/widgets';

import { ISettings, NotebookAgent } from './agent';
import { AskLine } from './askline';
import { agentLabel, IChoice, modelName, modelOf, usableAgent } from './catalog';
import { Connection, IChatTabMeta, Msg } from './connection';
import { IMentionCandidate } from './mentions';
import { openModelMenu } from './modelmenu';
import { IImageAttachment, defangRemoteImages, el } from './util';

export const chatIcon = new LabIcon({
  name: 'cellmate:chat',
  svgstr:
    '<svg xmlns="http://www.w3.org/2000/svg" width="16" height="16" viewBox="0 0 16 16">' +
    '<path d="M2.5 3.2A1.7 1.7 0 0 1 4.2 1.5h7.6a1.7 1.7 0 0 1 1.7 1.7v5.6a1.7 1.7 0 0 1-1.7 1.7H6.8l-3.1 2.6a.4.4 0 0 1-.7-.3v-2.3h-.5a1.7 1.7 0 0 1-1.7-1.7V3.2z" ' +
    'class="jp-icon-selectable-stroke" fill="none" stroke="#616161" stroke-width="1.35" stroke-linejoin="round"/>' +
    '<circle cx="5.6" cy="6" r="0.85" class="jp-icon3" fill="#616161"/>' +
    '<circle cx="8" cy="6" r="0.85" class="jp-icon3" fill="#616161"/>' +
    '<circle cx="10.4" cy="6" r="0.85" class="jp-icon3" fill="#616161"/>' +
    '</svg>'
});

const STORAGE_KEY = 'cellmate:chat-models';

export interface IChatHost {
  conn: Connection;
  settings: () => ISettings;
  rendermime: IRenderMimeRegistry | null;
  activeNotebook: () => NotebookAgent | undefined;
  openDoc: (path: string) => void;
  dockMode: () => 'sidebar' | 'split';
  setDockMode: (mode: 'sidebar' | 'split') => void;
  closeSplit: () => void;
}

interface IChatEntry {
  turn: string;
  role: 'user' | 'assistant';
  agent?: string;
  model?: string;
  elapsed?: number;
  text: string;
  images?: IImageAttachment[];
  thought?: string;
  activities?: string[];
  status?: string;
  error?: string;
  streaming?: boolean;
  dom?: {
    root: HTMLDivElement;
    metaLabel: HTMLSpanElement;
    elapsedSpan: HTMLSpanElement;
    insertNoteBtn: HTMLButtonElement;
    stepsDetails: HTMLDetailsElement;
    stepsSummary: HTMLElement;
    stepsBody: HTMLDivElement;
    body: HTMLDivElement;
    errorBox: HTMLDivElement;
    renderTimer: number | null;
    renderSeq: number;
  };
}

export class ChatPanel extends Widget {
  private activeChatId = 'main';
  /** A chat_attach is on its way (to pick up an answer another window started). */
  private catchingUp = false;
  private tabs: IChatTabMeta[] = [];
  private tabsRow: HTMLDivElement;
  private askLine: AskLine;
  private listNode: HTMLDivElement;
  private emptyNode: HTMLDivElement;
  private ctxBtn: HTMLButtonElement;
  private promoteBtn: HTMLButtonElement;
  private dockBtn: HTMLButtonElement;
  private clearBtn: HTMLButtonElement;
  private entries: IChatEntry[] = [];
  private liveTurn: IChatEntry | null = null;
  private includeNotebook = true;
  private history: string[] = [];
  private selectedAgent = '';
  private rememberedModels: Record<string, { model: string; effort: string }> = {};
  private unsubscribe: () => void;

  constructor(private host: IChatHost) {
    super();
    this.id = 'cellmate-chat-panel';
    this.title.icon = chatIcon;
    this.title.caption = 'Cellmate Research Chat (Ctrl/Cmd+Shift+O)';
    this.addClass('mate-chat');
    this.loadStoredChoice();

    const top = el('div', 'mate-chat-top');
    const titleWrap = el('div', 'mate-chat-title-wrap');
    titleWrap.append(el('span', 'mate-chat-title', 'Research Chat'));

    const controls = el('div', 'mate-chat-controls');
    this.ctxBtn = el('button', 'mate-chat-ctx-btn');
    this.ctxBtn.type = 'button';
    this.ctxBtn.addEventListener('click', () => {
      this.includeNotebook = !this.includeNotebook;
      this.refreshContextPill();
    });

    this.promoteBtn = el('button', 'mate-btn', 'Open as notebook');
    this.promoteBtn.type = 'button';
    this.promoteBtn.title = 'Promote this chat thread into a clean .ipynb notebook with Markdown & Python cells';
    this.promoteBtn.addEventListener('click', () => this.promoteToNotebook());

    this.dockBtn = el('button', 'mate-btn');
    this.dockBtn.type = 'button';
    this.dockBtn.addEventListener('click', () => {
      const next = this.host.dockMode() === 'sidebar' ? 'split' : 'sidebar';
      this.host.setDockMode(next);
    });

    this.clearBtn = el('button', 'mate-btn', 'Clear');
    this.clearBtn.type = 'button';
    this.clearBtn.title = 'Clear messages in this chat tab';
    this.clearBtn.addEventListener('click', () => {
      if (this.entries.length) {
        void this.confirm('Clear this chat?', 'Its messages and the agent\'s memory of them are deleted.', 'Clear', () =>
          this.resetChat()
        );
      }
    });

    controls.append(this.ctxBtn, this.promoteBtn, this.dockBtn, this.clearBtn);
    top.append(titleWrap, controls);

    // Multi-tab strip
    this.tabsRow = el('div', 'mate-chat-tabs');

    this.listNode = el('div', 'mate-chat-list');
    this.emptyNode = el('div', 'mate-chat-empty');
    const lead = el(
      'div',
      'mate-chat-empty-lead',
      'Brainstorm, derive equations, or ask about your data without adding notebook cells.'
    );
    const tips = el('div', 'mate-chat-empty-tips');
    tips.append(
      el('div', '', '• + Notebook attaches active cell & kernel shapes read-only (with peek)'),
      el('div', '', '• Create multiple auto-titled tabs (+), double-click a tab to rename'),
      el('div', '', '• Click "Open as notebook" to turn a chat exploration into a runnable .ipynb')
    );
    this.emptyNode.append(lead, tips);
    this.listNode.append(this.emptyNode);

    const composer = el('div', 'mate-chat-composer');
    this.askLine = new AskLine(
      {
        submit: (text, images) => {
          void this.submitPrompt(text, images);
        },
        stop: () => this.stop(),
        openMenu: anchor => this.openMenu(anchor),
        leave: () => this.node.blur(),
        mentions: () => this.mentionCandidates()
      },
      'chat',
      this.history
    );
    composer.append(this.askLine.node);

    this.node.append(top, this.tabsRow, this.listNode, composer);

    this.unsubscribe = host.conn.onChatStream(m => this.onMessage(m));
    this.syncDockChrome(host.dockMode());
    this.refreshContextPill();
    this.showChoice();
    if (host.conn.chatTabs.tabs.length) {
      this.activeChatId = host.conn.chatTabs.active || 'main';
      this.tabs = host.conn.chatTabs.tabs;
      this.renderTabs();
    }
    this.syncEmpty();
    if (host.conn.connected) {
      host.conn.send({ type: 'chat_attach', chat: this.activeChatId });
    }
  }

  protected override onCloseRequest(_msg: any): void {
    if (this.host.dockMode() === 'split') {
      this.host.closeSplit();
      return;
    }
    this.hide();
  }

  override dispose(): void {
    this.unsubscribe();
    this.askLine.dispose();
    super.dispose();
  }

  syncDockChrome(mode: 'sidebar' | 'split'): void {
    if (mode === 'split') {
      this.title.label = 'Research Chat';
      this.title.closable = true;
    } else {
      this.title.label = '';
      this.title.closable = false;
    }
    if (this.dockBtn) {
      this.dockBtn.textContent = mode === 'sidebar' ? 'Split' : 'Sidebar';
      this.dockBtn.title =
        mode === 'sidebar'
          ? 'Dock side-by-side next to the active notebook'
          : 'Move Research Chat back to the right sidebar';
    }
  }

  focusInput(): void {
    this.askLine.focusInput();
  }

  /** Pre-fill composer text/images from Highlight-to-Ask, Variable Hover, or A/B Figure Comparator. */
  prefillPrompt(text: string, images: IImageAttachment[] = []): void {
    if (images.length) {
      for (const img of images) {
        this.askLine.addImageAttachment(img);
      }
    }
    if (text) {
      const cur = this.askLine.text.trim();
      this.askLine.setText(cur ? `${cur}\n\n${text}` : text);
    }
    this.askLine.focusInput();
  }

  refreshContextPill(): void {
    const nb = this.host.activeNotebook();
    if (!nb) {
      this.ctxBtn.textContent = 'No notebook';
      this.ctxBtn.disabled = true;
      this.ctxBtn.classList.remove('mate-active');
      this.ctxBtn.title = 'Open a notebook to share read-only kernel and cell context with chat.';
      return;
    }
    this.ctxBtn.disabled = false;
    if (this.includeNotebook) {
      const name = nb.title;
      const short = name.length > 18 ? name.slice(0, 17) + '…' : name;
      this.ctxBtn.textContent = `+ ${short}`;
      this.ctxBtn.classList.add('mate-active');
      this.ctxBtn.title = `Read-only context attached from ${nb.path} (active cell, variables, peek). Click to detach.`;
    } else {
      this.ctxBtn.textContent = '+ Notebook off';
      this.ctxBtn.classList.remove('mate-active');
      this.ctxBtn.title = `Click to attach read-only context from ${nb.path}.`;
    }
  }

  promoteToNotebook(): void {
    if (!this.entries.length) {
      Notification.info('Send a message in this chat thread first before promoting it to a notebook.', {
        autoClose: 3500
      });
      return;
    }
    this.host.conn.send({
      type: 'chat_promote',
      chat: this.activeChatId,
      nb: this.host.activeNotebook()?.nbid
    });
  }

  private async confirm(title: string, body: string, label: string, go: () => void): Promise<void> {
    const r = await showDialog({ title, body, buttons: [Dialog.cancelButton(), Dialog.warnButton({ label })] });
    if (r.button.accept) {
      go();
    }
  }

  private rewindFrom(turnId: string, edit: boolean): void {
    if (this.liveTurn) {
      this.stop();
    }
    this.liveTurn = null;
    this.askLine.setRunning(false);
    this.host.conn.send({
      type: 'chat_rewind',
      chat: this.activeChatId,
      turn: turnId,
      edit
    });
  }

  // ---- multi-tab bar -----------------------------------------------------------

  private renderTabs(): void {
    this.tabsRow.textContent = '';
    const list = this.tabs.length
      ? this.tabs
      : [{ id: this.activeChatId, title: 'Chat 1', count: this.entries.length, busy: !!this.liveTurn }];

    for (const tab of list) {
      const isActive = tab.id === this.activeChatId;
      const pill = el('div', 'mate-chat-tab' + (isActive ? ' mate-active' : ''));
      if (tab.busy) {
        pill.append(el('span', 'mate-chat-tab-dot'));
      }
      const lbl = el('button', 'mate-chat-tab-lbl', tab.title);
      lbl.type = 'button';
      lbl.title = `${tab.title} (double-click to rename)`;
      lbl.addEventListener('click', () => {
        if (tab.id !== this.activeChatId) {
          this.liveTurn = null;
          this.askLine.setRunning(false);
          this.activeChatId = tab.id;
          this.renderTabs();
          this.host.conn.send({ type: 'chat_select', chat: tab.id });
        }
      });
      lbl.addEventListener('dblclick', e => {
        e.stopPropagation();
        this.beginTabRename(pill, tab);
      });
      pill.append(lbl);

      if (list.length > 1) {
        const close = el('button', 'mate-chat-tab-close', '×');
        close.type = 'button';
        close.title = 'Close chat tab';
        close.addEventListener('click', e => {
          e.stopPropagation();
          void this.confirm(`Close “${tab.title || 'Chat'}”?`, 'The tab and its messages are deleted.', 'Close', () =>
            this.host.conn.send({ type: 'chat_close', chat: tab.id })
          );
        });
        pill.append(close);
      }
      this.tabsRow.append(pill);
    }

    const addBtn = el('button', 'mate-chat-tab-add', '+');
    addBtn.type = 'button';
    addBtn.title = 'New chat tab';
    addBtn.addEventListener('click', () => {
      this.liveTurn = null;
      this.askLine.setRunning(false);
      this.host.conn.send({ type: 'chat_new' });
    });
    this.tabsRow.append(addBtn);
  }

  private beginTabRename(pill: HTMLDivElement, tab: IChatTabMeta): void {
    const input = document.createElement('input');
    input.type = 'text';
    input.className = 'mate-chat-tab-edit';
    input.value = tab.title;
    pill.textContent = '';
    pill.append(input);
    input.focus();
    input.select();
    let done = false;
    const commit = (save: boolean) => {
      if (done) {
        return;
      }
      done = true;
      const next = input.value.trim();
      if (save && next && next !== tab.title) {
        tab.title = next;
        this.host.conn.send({ type: 'chat_rename', chat: tab.id, title: next });
      }
      this.renderTabs();
    };
    input.addEventListener('keydown', e => {
      e.stopPropagation();
      if (e.key === 'Enter') {
        e.preventDefault();
        commit(true);
      } else if (e.key === 'Escape') {
        e.preventDefault();
        commit(false);
      }
    });
    input.addEventListener('blur', () => commit(true));
  }

  // ---- turns -------------------------------------------------------------------

  async submitPrompt(text: string, images: IImageAttachment[] = []): Promise<boolean> {
    const clean = text.trim();
    if (!clean && !images.length) {
      return false;
    }
    if (this.liveTurn) {
      Notification.info('Wait for the current chat reply or press Stop first.', { autoClose: 3500 });
      return false;
    }
    if (!this.host.conn.connected) {
      Notification.error('Not connected to the cellmate server.', { autoClose: 5000 });
      return false;
    }

    const c = this.choice();
    const tid = UUID.uuid4().slice(0, 8);
    const chatId = this.activeChatId;
    const nb = this.includeNotebook ? this.host.activeNotebook() : undefined;

    if (!this.history.length || this.history[this.history.length - 1] !== clean) {
      this.history.push(clean);
    }
    this.askLine.setText('');
    this.askLine.setImages([]);

    const userEntry: IChatEntry = { turn: tid, role: 'user', text: clean, images };
    this.entries.push(userEntry);
    this.appendUserEntry(userEntry);

    const asstEntry: IChatEntry = {
      turn: tid,
      role: 'assistant',
      agent: c.agent,
      model: modelName(this.host.conn.agents, c),
      text: '',
      thought: '',
      activities: [],
      streaming: true
    };
    this.entries.push(asstEntry);
    this.liveTurn = asstEntry;
    this.appendAssistantEntry(asstEntry);
    this.syncEmpty();
    this.scrollToBottom(true);
    this.askLine.setRunning(true, `${agentLabel(this.host.conn.agents, c.agent)} is thinking…`);

    let context: any = undefined;
    if (nb) {
      try {
        context = await nb.chatContext(clean);
      } catch (e) {
        console.warn('cellmate chat context', e);
      }
    }

    const known = modelOf(this.host.conn.agents, c);
    const effort = !known || (known.efforts || []).includes(c.effort) ? c.effort : '';
    const sent = this.host.conn.send({
      type: 'chat_prompt',
      chat: chatId,
      turn: tid,
      agent: c.agent,
      model: c.model,
      effort,
      nb: nb?.nbid,
      text: clean,
      images,
      context
    });
    if (!sent) {
      this.finishTurn({ type: 'chat_done', chat: chatId, turn: tid, status: 'error', error: 'lost server connection' });
    }
    return sent;
  }

  stop(): void {
    if (!this.liveTurn) {
      return;
    }
    this.host.conn.send({ type: 'chat_stop', chat: this.activeChatId, turn: this.liveTurn.turn });
    this.askLine.setRunning(true, 'Stopping…');
  }

  resetChat(): void {
    if (this.liveTurn) {
      this.stop();
    }
    this.liveTurn = null;
    this.entries = [];
    this.askLine.setRunning(false);
    this.renderAll();
    this.host.conn.send({ type: 'chat_reset', chat: this.activeChatId });
  }

  // ---- choice & mentions -------------------------------------------------------

  private loadStoredChoice(): void {
    try {
      const raw = window.localStorage.getItem(STORAGE_KEY);
      if (raw) {
        const parsed = JSON.parse(raw);
        if (typeof parsed.agent === 'string') {
          this.selectedAgent = parsed.agent;
        }
        if (parsed.models && typeof parsed.models === 'object') {
          this.rememberedModels = parsed.models;
        }
      }
    } catch {
      // ignore storage failure
    }
  }

  private saveStoredChoice(): void {
    try {
      window.localStorage.setItem(
        STORAGE_KEY,
        JSON.stringify({ agent: this.selectedAgent, models: this.rememberedModels })
      );
    } catch {
      // ignore storage failure
    }
  }

  private choice(): IChoice {
    const s = this.host.settings();
    const agent = this.selectedAgent || usableAgent(this.host.conn.agents, s.agent || 'claude');
    const saved = this.rememberedModels[agent];
    if (saved) {
      return { agent, ...saved };
    }
    return agent === 'agy'
      ? { agent, model: s.agyModel || '', effort: s.agyEffort || '' }
      : { agent, model: s.claudeModel || '', effort: s.claudeEffort || '' };
  }

  private setChoice(c: IChoice): void {
    this.selectedAgent = c.agent;
    this.rememberedModels = { ...this.rememberedModels, [c.agent]: { model: c.model, effort: c.effort } };
    this.saveStoredChoice();
    this.showChoice();
    if (c.agent === 'agy') {
      this.host.conn.send({ type: 'chat_warm', chat: this.activeChatId, agent: 'agy' });
    }
  }

  private showChoice(): void {
    const c = this.choice();
    const agents = this.host.conn.agents;
    this.askLine?.setChoice(agentLabel(agents, c.agent), modelName(agents, c), c.effort);
  }

  private openMenu(anchor: HTMLElement): void {
    openModelMenu(anchor, {
      agents: this.host.conn.agents,
      current: this.choice(),
      remembered: this.rememberedModels,
      pick: c => this.setChoice(c),
      needModels: agent => {
        if (agent === 'agy') {
          this.host.conn.send({ type: 'chat_warm', chat: this.activeChatId, agent });
        }
      },
      hasSession: !this.liveTurn && this.entries.length > 0,
      reset: () => this.resetChat()
    });
  }

  private async mentionCandidates(): Promise<IMentionCandidate[]> {
    const nb = this.includeNotebook ? this.host.activeNotebook() : undefined;
    if (nb) {
      return nb.chatMentions();
    }
    const out: IMentionCandidate[] = [];
    for (const mod of this.host.conn.modules) {
      for (const s of mod.symbols) {
        out.push({
          kind: 'symbol',
          token: `${mod.path}:${s.name}`,
          label: `${mod.path}:${s.name}`,
          detail: `${s.signature} (L${s.line})`
        });
      }
    }
    const files = await this.host.conn.requestFiles();
    for (const f of files) {
      out.push({
        kind: f.endsWith('.ipynb') ? ('notebook' as const) : ('file' as const),
        token: f,
        label: f,
        detail: f.endsWith('.ipynb') ? 'project notebook' : 'project file'
      });
    }
    return out;
  }

  // ---- WebSocket messages ------------------------------------------------------

  private onMessage(m: Msg): void {
    if (m.type === 'hello') {
      this.showChoice();
      if (m.chat_tabs) {
        this.activeChatId = m.chat_tabs.active || this.activeChatId;
        this.tabs = m.chat_tabs.tabs || [];
        this.renderTabs();
      }
      this.host.conn.send({ type: 'chat_attach', chat: this.activeChatId });
      return;
    }
    if (m.type === 'agents') {
      this.showChoice();
      return;
    }
    if (m.type === 'disconnected') {
      if (this.liveTurn) {
        this.finishTurn({
          type: 'chat_done',
          chat: this.activeChatId,
          turn: this.liveTurn.turn,
          status: 'error',
          error: 'lost connection to server'
        });
      }
      return;
    }
    if (m.type === 'chat_tabs') {
      const prevActive = this.activeChatId;
      this.activeChatId = m.active || this.activeChatId;
      this.tabs = m.tabs || [];
      this.renderTabs();
      if (prevActive !== this.activeChatId) {
        // another window switched tabs: show (and follow) the tab this window now acts on
        this.liveTurn = null;
        this.askLine.setRunning(false);
        this.host.conn.send({ type: 'chat_attach', chat: this.activeChatId });
      }
      return;
    }
    if (m.type === 'chat_promoted') {
      Notification.success(`Promoted chat to ${m.path}`, { autoClose: 4000 });
      this.host.openDoc(m.path);
      return;
    }
    if (m.type === 'chat_notice') {
      Notification.warning(String(m.text || ''), { autoClose: 6000 });
      return;
    }

    // Remaining messages belong to a specific chat tab
    if (m.chat && m.chat !== this.activeChatId) {
      return;
    }

    switch (m.type) {
      case 'chat_history':
        this.catchingUp = false;
        if (!this.liveTurn || (m.live && m.live.turn === this.liveTurn.turn)) {
          this.liveTurn = null;
          this.entries = (m.messages || []).map((x: any) => ({
            turn: String(x.turn || ''),
            role: x.role === 'user' ? 'user' : 'assistant',
            agent: x.agent,
            model: x.model,
            elapsed: x.elapsed,
            text: String(x.text || ''),
            images: Array.isArray(x.images) ? x.images : [],
            thought: x.thought || '',
            activities: Array.isArray(x.activities) ? x.activities : [],
            status: x.status,
            error: x.error,
            streaming: false
          }));
          if (m.live && m.live.turn) {
            // an answer still streaming (switched back to this tab, or another window asked)
            const live: IChatEntry = {
              turn: String(m.live.turn),
              role: 'assistant',
              agent: m.live.agent,
              text: String(m.live.text || ''),
              thought: String(m.live.thought || ''),
              activities: Array.isArray(m.live.activities) ? m.live.activities : [],
              streaming: true
            };
            this.entries.push(live);
            this.liveTurn = live;
            this.askLine.setRunning(true, live.activities?.length ? live.activities[live.activities.length - 1] : 'Answering…');
          }
          this.renderAll();
        }
        return;
      case 'chat_text':
        if (!this.liveTurn && !this.catchingUp) {
          this.catchingUp = true;
          this.host.conn.send({ type: 'chat_attach', chat: this.activeChatId });
        }
        if (this.liveTurn && m.turn === this.liveTurn.turn) {
          this.liveTurn.text += String(m.text || '');
          this.scheduleMarkdownRender(this.liveTurn, false);
          this.scrollToBottom();
        }
        return;
      case 'chat_thought':
        if (this.liveTurn && m.turn === this.liveTurn.turn) {
          this.liveTurn.thought = (this.liveTurn.thought || '') + String(m.text || '');
          this.updateStepsDom(this.liveTurn);
        }
        return;
      case 'chat_activity':
        if (this.liveTurn && m.turn === this.liveTurn.turn) {
          const title = String(m.title || '').trim();
          if (title) {
            this.liveTurn.activities = [...(this.liveTurn.activities || []), title];
            this.askLine.setRunning(true, title);
            this.updateStepsDom(this.liveTurn);
          }
        }
        return;
      case 'chat_done':
        this.finishTurn(m);
        return;
      case 'chat_rewound_edit':
        if (Array.isArray(m.images)) {
          this.askLine.setImages(m.images);
        }
        this.askLine.setText(String(m.text || ''));
        this.askLine.focusInput();
        return;
    }
  }

  private finishTurn(m: Msg): void {
    const entry = this.liveTurn;
    if (!entry && m.type === 'chat_done' && m.chat === this.activeChatId && m.status !== 'error') {
      // an answer this window wasn't streaming (asked from another window): show it
      this.host.conn.send({ type: 'chat_attach', chat: this.activeChatId });
      return;
    }
    if (!entry || (m.turn && m.turn !== entry.turn)) {
      return;
    }
    this.liveTurn = null;
    entry.streaming = false;
    entry.status = m.status;
    entry.elapsed = typeof m.elapsed === 'number' ? m.elapsed : undefined;
    if (m.model_label) {
      entry.model = m.model_label;
    }
    if (m.status === 'error') {
      entry.error = String(m.error || 'unknown error');
    }
    this.askLine.setRunning(false);
    this.syncEmpty();
    this.updateAssistantMetaDom(entry);
    this.updateStepsDom(entry);
    this.scheduleMarkdownRender(entry, true);
    this.scrollToBottom();
  }

  // ---- DOM rendering -----------------------------------------------------------

  private syncEmpty(): void {
    this.emptyNode.hidden = this.entries.length > 0;
    if (this.promoteBtn) {
      this.promoteBtn.disabled = this.entries.length === 0 || !!this.liveTurn;
    }
  }

  private scrollToBottom(force = false): void {
    const elNode = this.listNode;
    const nearBottom = elNode.scrollHeight - elNode.scrollTop - elNode.clientHeight < 96;
    if (force || nearBottom) {
      requestAnimationFrame(() => {
        elNode.scrollTop = elNode.scrollHeight;
      });
    }
  }

  private renderAll(): void {
    this.listNode.textContent = '';
    this.listNode.append(this.emptyNode);
    this.syncEmpty();
    for (const entry of this.entries) {
      if (entry.role === 'user') {
        this.appendUserEntry(entry);
      } else {
        this.appendAssistantEntry(entry);
        this.scheduleMarkdownRender(entry, true);
      }
    }
    this.scrollToBottom(true);
  }

  private appendUserEntry(entry: IChatEntry): void {
    const row = el('div', 'mate-chat-msg mate-chat-user');
    if (entry.turn) {
      const acts = el('div', 'mate-chat-user-actions');
      const editBtn = el('button', 'mate-link', 'Edit & rewind');
      editBtn.type = 'button';
      editBtn.title = 'Rewind conversation to here (clearing later context) and edit this prompt';
      editBtn.addEventListener('click', () => this.rewindFrom(entry.turn, true));
      const delBtn = el('button', 'mate-link mate-link-danger', '×');
      delBtn.type = 'button';
      delBtn.title = 'Delete this message and everything below it (purges polluted agent context)';
      delBtn.addEventListener('click', () =>
        void this.confirm('Delete this message?', 'It and everything after it are deleted, and the agent forgets them.', 'Delete', () =>
          this.rewindFrom(entry.turn, false)
        )
      );
      acts.append(editBtn, delBtn);
      row.append(acts);
    }
    if (entry.text) {
      row.append(el('div', 'mate-chat-user-text', entry.text));
    }
    if (entry.images && entry.images.length) {
      const imgs = el('div', 'mate-chat-imgs');
      for (const img of entry.images) {
        const tag = document.createElement('img');
        tag.className = 'mate-chat-img';
        tag.src = `data:${img.media_type};base64,${img.data}`;
        tag.alt = img.name || 'attached image';
        imgs.append(tag);
      }
      row.append(imgs);
    }
    this.listNode.append(row);
  }

  private appendAssistantEntry(entry: IChatEntry): void {
    const root = el('div', 'mate-chat-msg mate-chat-assistant');
    const metaRow = el('div', 'mate-chat-meta');
    const metaLabel = el('span', 'mate-chat-who');
    const elapsedSpan = el('span', 'mate-chat-elapsed');
    const insertNoteBtn = el('button', 'mate-link mate-chat-note-btn', 'Insert as note');
    insertNoteBtn.type = 'button';
    insertNoteBtn.title = 'Insert this response into the active notebook as a markdown cell';
    insertNoteBtn.addEventListener('click', () => {
      const nb = this.host.activeNotebook();
      if (!nb) {
        Notification.info('Open a notebook first to insert a markdown note.', { autoClose: 3500 });
        return;
      }
      if (entry.text.trim()) {
        void nb.insertFromChat(entry.text.trim(), 'markdown', false);
      }
    });
    metaRow.append(metaLabel, elapsedSpan, insertNoteBtn);

    const stepsDetails = document.createElement('details');
    stepsDetails.className = 'mate-chat-steps';
    stepsDetails.hidden = true;
    const stepsSummary = document.createElement('summary');
    const stepsBody = el('div', 'mate-chat-steps-body');
    stepsDetails.append(stepsSummary, stepsBody);

    const body = el('div', 'mate-chat-body jp-RenderedHTMLCommon jp-RenderedMarkdown');
    const errorBox = el('div', 'mate-chat-error');
    errorBox.hidden = true;

    root.append(metaRow, stepsDetails, body, errorBox);
    entry.dom = {
      root,
      metaLabel,
      elapsedSpan,
      insertNoteBtn,
      stepsDetails,
      stepsSummary,
      stepsBody,
      body,
      errorBox,
      renderTimer: null,
      renderSeq: 0
    };
    this.updateAssistantMetaDom(entry);
    this.updateStepsDom(entry);
    this.listNode.append(root);
  }

  private updateAssistantMetaDom(entry: IChatEntry): void {
    const dom = entry.dom;
    if (!dom) {
      return;
    }
    const agentName = agentLabel(this.host.conn.agents, entry.agent || 'claude');
    dom.metaLabel.textContent =
      entry.model && entry.model !== agentName ? `${agentName} · ${entry.model}` : agentName;
    dom.elapsedSpan.textContent =
      entry.streaming ? 'working…' : typeof entry.elapsed === 'number' ? `${entry.elapsed} s` : '';
    dom.insertNoteBtn.hidden = !!entry.streaming || !entry.text.trim();
    if (entry.status === 'error' && entry.error) {
      dom.errorBox.hidden = false;
      dom.errorBox.textContent = entry.error;
    } else {
      dom.errorBox.hidden = true;
      dom.errorBox.textContent = '';
    }
  }

  private updateStepsDom(entry: IChatEntry): void {
    const dom = entry.dom;
    if (!dom) {
      return;
    }
    const acts = entry.activities || [];
    const thought = (entry.thought || '').trim();
    if (!acts.length && !thought) {
      dom.stepsDetails.hidden = true;
      return;
    }
    dom.stepsDetails.hidden = false;
    const parts: string[] = [];
    if (thought) {
      parts.push('Thinking');
    }
    if (acts.length) {
      parts.push(`${acts.length} lookup${acts.length > 1 ? 's' : ''}`);
    }
    if (entry.streaming && acts.length) {
      parts.push(`— ${acts[acts.length - 1]}`);
    }
    dom.stepsSummary.textContent = parts.join(' · ');
    dom.stepsBody.textContent = '';
    if (thought) {
      const pre = el('pre', 'mate-chat-thought', thought);
      dom.stepsBody.append(pre);
    }
    for (const a of acts) {
      dom.stepsBody.append(el('div', 'mate-chat-act', `• ${a}`));
    }
  }

  private scheduleMarkdownRender(entry: IChatEntry, immediate: boolean): void {
    const dom = entry.dom;
    if (!dom) {
      return;
    }
    if (dom.renderTimer !== null) {
      if (!immediate) {
        return;
      }
      window.clearTimeout(dom.renderTimer);
      dom.renderTimer = null;
    }
    if (immediate) {
      void this.renderMarkdown(entry);
    } else {
      dom.renderTimer = window.setTimeout(() => {
        dom.renderTimer = null;
        void this.renderMarkdown(entry);
      }, 90);
    }
  }

  private async renderMarkdown(entry: IChatEntry): Promise<void> {
    const dom = entry.dom;
    if (!dom) {
      return;
    }
    this.updateAssistantMetaDom(entry);
    const md = defangRemoteImages(entry.text);
    if (!md.trim()) {
      dom.body.textContent = '';
      return;
    }
    const seq = ++dom.renderSeq;
    const rm = this.host.rendermime;
    if (rm && rm.getFactory('text/markdown')) {
      try {
        const renderer = rm.createRenderer('text/markdown');
        const model = rm.createModel({ data: { 'text/markdown': md } });
        await renderer.renderModel(model);
        if (seq !== dom.renderSeq) {
          renderer.dispose();
          return;
        }
        dom.body.textContent = '';
        while (renderer.node.firstChild) {
          dom.body.append(renderer.node.firstChild);
        }
        if (rm.latexTypesetter) {
          rm.latexTypesetter.typeset(dom.body);
        }
        renderer.dispose();
        this.decorateCodeBlocks(dom.body);
        return;
      } catch (e) {
        console.warn('cellmate chat markdown render fallback', e);
      }
    }
    this.renderFallbackMarkdown(dom.body, md);
    this.decorateCodeBlocks(dom.body);
  }

  private renderFallbackMarkdown(host: HTMLElement, md: string): void {
    host.textContent = '';
    const parts = md.split(/```(\w*)\n([\s\S]*?)```/g);
    for (let i = 0; i < parts.length; i += 3) {
      const prose = parts[i];
      if (prose && prose.trim()) {
        for (const para of prose.trim().split(/\n{2,}/)) {
          host.append(el('p', '', para));
        }
      }
      if (i + 2 < parts.length) {
        const lang = parts[i + 1];
        const codeText = parts[i + 2];
        const pre = document.createElement('pre');
        const code = document.createElement('code');
        if (lang) {
          code.className = `language-${lang}`;
        }
        code.textContent = codeText;
        pre.append(code);
        host.append(pre);
      }
    }
  }

  private decorateCodeBlocks(container: HTMLElement): void {
    const pres = Array.from(container.querySelectorAll('pre'));
    for (const pre of pres) {
      if (pre.parentElement?.classList.contains('mate-chat-codewrap')) {
        continue;
      }
      const codeEl = pre.querySelector('code');
      const rawCode = (codeEl ? codeEl.textContent : pre.textContent) || '';
      const code = rawCode.replace(/\n$/, '');
      if (!code.trim()) {
        continue;
      }
      let lang = '';
      if (codeEl) {
        const m = /language-([\w+-]+)/.exec(codeEl.className || '');
        if (m) {
          lang = m[1];
        }
      }

      const wrap = el('div', 'mate-chat-codewrap');
      const bar = el('div', 'mate-chat-codebar');
      bar.append(el('span', 'mate-chat-codelang', lang || 'code'));

      const btns = el('div', 'mate-chat-codebtns');
      const copyBtn = el('button', 'mate-link', 'Copy');
      copyBtn.type = 'button';
      copyBtn.addEventListener('click', () => {
        void navigator.clipboard?.writeText(code);
        copyBtn.textContent = 'Copied';
        window.setTimeout(() => {
          copyBtn.textContent = 'Copy';
        }, 1400);
      });

      const insertBtn = el('button', 'mate-link', 'Insert cell');
      insertBtn.type = 'button';
      insertBtn.title = 'Insert below the active cell without running';
      insertBtn.addEventListener('click', () => {
        const nb = this.host.activeNotebook();
        if (!nb) {
          Notification.info('Open a notebook first to insert this code cell.', { autoClose: 3500 });
          return;
        }
        void nb.insertFromChat(code, 'code', false);
      });

      const runBtn = el('button', 'mate-link mate-link-strong', 'Run in notebook');
      runBtn.type = 'button';
      runBtn.title = 'Insert below the active cell and execute in the notebook kernel';
      runBtn.addEventListener('click', () => {
        const nb = this.host.activeNotebook();
        if (!nb) {
          Notification.info('Open a notebook first to run this code cell.', { autoClose: 3500 });
          return;
        }
        void nb.insertFromChat(code, 'code', true);
      });

      btns.append(copyBtn, insertBtn, runBtn);
      bar.append(btns);

      pre.parentNode?.insertBefore(wrap, pre);
      wrap.append(bar, pre);
    }
  }
}
