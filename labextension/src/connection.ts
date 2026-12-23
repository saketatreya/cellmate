/**
 * One WebSocket per JupyterLab window to the cellmate server extension.
 * Messages for a notebook carry its `nb` id; messages for a chat tab carry
 * `chat`; the rest are window-wide.
 */
import { URLExt } from '@jupyterlab/coreutils';
import { ServerConnection } from '@jupyterlab/services';

import { IAgentInfo } from './catalog';
import type { IMemory } from './memory';

export type Msg = { type: string; [key: string]: any };

export interface IPaper {
  path: string;
  title: string;
  authors?: string;
  year?: string;
  pages?: number;
  arxiv?: string;
  url?: string;
}
type Handler = (m: Msg) => void;

export interface IProjectNotebook {
  path: string;
  mtime: number;
  cells: number;
  summary: string;
  open: boolean;
}

export interface IChatTabMeta {
  id: string;
  title: string;
  count: number;
  busy: boolean;
}

export interface IProjectSymbol {
  name: string;
  kind: 'class' | 'function';
  signature: string;
  line: number;
  end_line: number;
}

export interface IProjectModule {
  path: string;
  module: string;
  mtime: number;
  lines: number;
  symbols: IProjectSymbol[];
}

export interface IHardwareGpu {
  index: number;
  name: string;
  util_pct: number;
  vram_used_gb: number;
  vram_total_gb: number;
  vram_pct: number;
}

export interface IHardwareInfo {
  ram_used_gb?: number;
  ram_total_gb?: number;
  ram_pct?: number;
  gpus?: IHardwareGpu[];
}

export class Connection {
  agents: IAgentInfo[] = [];
  usage: Record<string, Msg> = {};
  hardware: IHardwareInfo = {};
  root = '';
  files: string[] = [];
  notebooks: IProjectNotebook[] = [];
  modules: IProjectModule[] = [];
  defaultPkg = 'src';
  notes: { path: string; text: string } = { path: '.cellmate/notes.md', text: '' };
  /** The project's run registry and findings (server/memory.py). */
  memory: IMemory = { runs: [], findings: [] };
  /** PDFs under papers/ with what the index knows (server/papers.py). */
  papers: IPaper[] = [];
  chatTabs: { active: string; tabs: IChatTabMeta[] } = { active: 'main', tabs: [] };

  constructor() {
    this.connect();
    window.addEventListener('focus', () => this.send({ type: 'focus' }));
  }

  get connected(): boolean {
    return this.ws !== null && this.ws.readyState === WebSocket.OPEN;
  }

  send(m: Msg): boolean {
    if (!this.connected) {
      return false;
    }
    this.ws!.send(JSON.stringify(m));
    return true;
  }

  /** Send a message and wait for the server's reply carrying the same `req`. */
  request(m: Msg, timeoutMs = 120000): Promise<Msg> {
    const req = `r${++this.reqSeq}`;
    return new Promise((resolve, reject) => {
      const timer = window.setTimeout(() => {
        this.replies.delete(req);
        reject(new Error('the server did not answer'));
      }, timeoutMs);
      this.replies.set(req, r => {
        window.clearTimeout(timer);
        resolve(r);
      });
      if (!this.send({ ...m, req })) {
        window.clearTimeout(timer);
        this.replies.delete(req);
        reject(new Error('not connected to the notebook server'));
      }
    });
  }

  /** Ask the server for project files (cached briefly for fast @-mentions). */
  requestFiles(force = false): Promise<string[]> {
    const now = Date.now();
    if (!force && this.files.length && now - this.filesAt < 15000) {
      return Promise.resolve(this.files);
    }
    if (!this.connected) {
      return Promise.resolve(this.files);
    }
    return new Promise(resolve => {
      const timer = window.setTimeout(() => resolve(this.files), 1500);
      this.fileWaiters.push(list => {
        window.clearTimeout(timer);
        resolve(list);
      });
      this.send({ type: 'files' });
    });
  }

  /** Messages for one notebook; returns an unsubscribe function. */
  onNotebook(nb: string, h: Handler): () => void {
    this.nbHandlers.set(nb, h);
    return () => {
      this.nbHandlers.delete(nb);
      this.nbUsage.delete(nb);
    };
  }

  /** Subscribe to all Research Chat messages (multi-tab events + hello/agents/disconnected). */
  onChatStream(h: Handler): () => void {
    this.chatListeners.push(h);
    return () => {
      const i = this.chatListeners.indexOf(h);
      if (i >= 0) {
        this.chatListeners.splice(i, 1);
      }
    };
  }

  /** Combined global usage (Claude + Antigravity account quota) + a specific notebook's usage (Antigravity context). */
  usageFor(nb?: string): Record<string, Msg> {
    const local = nb ? this.nbUsage.get(nb) : undefined;
    return local ? { ...this.usage, ...local } : { ...this.usage };
  }

  /** Window-wide messages (hello, agents, usage, notes, notebooks, open) and connection changes. */
  onGlobal(h: Handler): void {
    this.globalHandlers.push(h);
  }

  private connect(): void {
    const s = ServerConnection.makeSettings();
    let url = URLExt.join(s.wsUrl, 'cellmate', 'ws');
    if (s.token) {
      url += `?token=${encodeURIComponent(s.token)}`;
    }
    const ws = new WebSocket(url);
    this.ws = ws;
    ws.onopen = () => {
      this.retry = 0;
    };
    ws.onmessage = ev => {
      let m: Msg;
      try {
        m = JSON.parse(ev.data);
      } catch {
        return;
      }
      if (m.type === 'hello') {
        this.agents = m.agents || [];
        this.root = m.root || '';
        for (const u of m.usage || []) {
          this.usage[u.agent] = u;
        }
        if (m.notes) {
          this.notes = { path: m.notes.path || '.cellmate/notes.md', text: m.notes.text ?? '' };
        }
        if (Array.isArray(m.notebooks)) {
          this.notebooks = m.notebooks;
        }
        if (m.hardware) {
          this.hardware = m.hardware;
        }
        if (m.chat_tabs) {
          this.chatTabs = { active: m.chat_tabs.active || 'main', tabs: m.chat_tabs.tabs || [] };
        }
        if (Array.isArray(m.modules)) {
          this.modules = m.modules;
        }
        if (typeof m.default_pkg === 'string' && m.default_pkg) {
          this.defaultPkg = m.default_pkg;
        }
      } else if (m.type === 'modules') {
        this.modules = m.modules || [];
        if (typeof m.default_pkg === 'string' && m.default_pkg) {
          this.defaultPkg = m.default_pkg;
        }
      } else if (m.type === 'chat_tabs') {
        this.chatTabs = { active: m.active || 'main', tabs: m.tabs || [] };
      } else if (m.type === 'hardware') {
        this.hardware = m as IHardwareInfo;
      } else if (m.type === 'agents') {
        this.agents = m.agents || [];
      } else if (m.type === 'files') {
        this.files = m.files || [];
        this.filesAt = Date.now();
        while (this.fileWaiters.length) {
          this.fileWaiters.shift()!(this.files);
        }
      } else if (m.type === 'notebooks') {
        this.notebooks = m.notebooks || [];
      } else if (m.type === 'papers') {
        this.papers = m.papers || [];
      } else if (m.type === 'memory') {
        this.memory = { runs: m.runs || [], findings: m.findings || [] };
      } else if (m.type === 'notes') {
        this.notes = { path: m.path || this.notes.path, text: m.text ?? '' };
      } else if (m.type === 'usage') {
        if (m.nb) {
          const cur = { ...(this.nbUsage.get(m.nb) || {}) };
          if (m.agent === 'agy' && !m.context_used) {
            delete cur[m.agent];
          } else {
            cur[m.agent] = m;
          }
          this.nbUsage.set(m.nb, cur);
          for (const h of this.globalHandlers) {
            h(m);
          }
        } else {
          this.usage[m.agent] = m;
        }
      }

      if (typeof m.req === 'string' && this.replies.has(m.req)) {
        const done = this.replies.get(m.req)!;
        this.replies.delete(m.req);
        done(m);
      }
      if (m.nb) {
        this.nbHandlers.get(m.nb)?.(m);
      } else if (m.chat || m.type === 'chat_tabs') {
        for (const h of this.chatListeners) {
          h(m);
        }
      } else {
        for (const h of this.globalHandlers) {
          h(m);
        }
        if (m.type === 'hello' || m.type === 'agents' || m.type === 'module_changed') {
          for (const h of this.nbHandlers.values()) {
            h(m);
          }
          if (m.type !== 'module_changed') {
            for (const h of this.chatListeners) {
              h(m);
            }
          }
        }
      }
    };
    ws.onclose = () => {
      this.ws = null;
      const down = { type: 'disconnected' };
      for (const h of this.globalHandlers) {
        h(down);
      }
      for (const h of this.nbHandlers.values()) {
        h(down);
      }
      for (const h of this.chatListeners) {
        h(down);
      }
      const delay = Math.min(10000, 500 * 2 ** this.retry++);
      setTimeout(() => this.connect(), delay);
    };
  }

  private ws: WebSocket | null = null;
  private reqSeq = 0;
  private replies = new Map<string, (m: Msg) => void>();
  private retry = 0;
  private filesAt = 0;
  private fileWaiters: ((files: string[]) => void)[] = [];
  private nbHandlers = new Map<string, Handler>();
  private chatListeners: Handler[] = [];
  private nbUsage = new Map<string, Record<string, Msg>>();
  private globalHandlers: Handler[] = [];
}
