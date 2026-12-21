/**
 * One WebSocket per JupyterLab window to the cellmate server extension.
 * Messages for a notebook carry its `nb` id; the rest are window-wide.
 */
import { URLExt } from '@jupyterlab/coreutils';
import { ServerConnection } from '@jupyterlab/services';

import { IAgentInfo } from './catalog';

export type Msg = { type: string; [key: string]: any };
type Handler = (m: Msg) => void;

export interface IProjectNotebook {
  path: string;
  mtime: number;
  cells: number;
  summary: string;
  open: boolean;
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
  notes: { path: string; text: string } = { path: '.cellmate/notes.md', text: '' };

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

  /** Messages for a general chat panel; returns an unsubscribe function. */
  onChat(chatId: string, h: Handler): () => void {
    this.chatHandlers.set(chatId, h);
    return () => {
      this.chatHandlers.delete(chatId);
    };
  }

  /** Combined global usage (Claude rate limits) + a specific notebook's usage (Antigravity context). */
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
      if (m.nb) {
        this.nbHandlers.get(m.nb)?.(m);
      } else if (m.chat) {
        this.chatHandlers.get(m.chat)?.(m);
      } else {
        for (const h of this.globalHandlers) {
          h(m);
        }
        if (m.type === 'hello' || m.type === 'agents') {
          for (const h of this.nbHandlers.values()) {
            h(m);
          }
          for (const h of this.chatHandlers.values()) {
            h(m);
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
      for (const h of this.chatHandlers.values()) {
        h(down);
      }
      const delay = Math.min(10000, 500 * 2 ** this.retry++);
      setTimeout(() => this.connect(), delay);
    };
  }

  private ws: WebSocket | null = null;
  private retry = 0;
  private filesAt = 0;
  private fileWaiters: ((files: string[]) => void)[] = [];
  private nbHandlers = new Map<string, Handler>();
  private chatHandlers = new Map<string, Handler>();
  private nbUsage = new Map<string, Record<string, Msg>>();
  private globalHandlers: Handler[] = [];
}
