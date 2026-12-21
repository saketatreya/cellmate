/**
 * One WebSocket per JupyterLab window to the claude-cell server extension.
 * Messages for a notebook carry its `nb` id; the rest are window-wide.
 */
import { URLExt } from '@jupyterlab/coreutils';
import { ServerConnection } from '@jupyterlab/services';

export type Msg = { type: string; [key: string]: any };
type Handler = (m: Msg) => void;

export interface IAgentInfo {
  id: string;
  label: string;
  available: boolean;
  models: { id: string; label: string }[];
  models_known?: boolean;
}

export class Connection {
  agents: IAgentInfo[] = [];
  usage: Record<string, Msg> = {};
  root = '';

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

  /** Messages for one notebook; returns an unsubscribe function. */
  onNotebook(nb: string, h: Handler): () => void {
    this.nbHandlers.set(nb, h);
    return () => this.nbHandlers.delete(nb);
  }

  /** Window-wide messages (hello, agents, usage, open) and connection changes. */
  onGlobal(h: Handler): void {
    this.globalHandlers.push(h);
  }

  private connect(): void {
    const s = ServerConnection.makeSettings();
    let url = URLExt.join(s.wsUrl, 'claude-cell', 'ws');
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
      } else if (m.type === 'agents') {
        this.agents = m.agents || [];
      } else if (m.type === 'usage') {
        this.usage[m.agent] = m;
      }
      if (m.nb) {
        this.nbHandlers.get(m.nb)?.(m);
      } else {
        for (const h of this.globalHandlers) {
          h(m);
        }
        if (m.type === 'hello' || m.type === 'agents') {
          for (const h of this.nbHandlers.values()) {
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
      const delay = Math.min(10000, 500 * 2 ** this.retry++);
      setTimeout(() => this.connect(), delay);
    };
  }

  private ws: WebSocket | null = null;
  private retry = 0;
  private nbHandlers = new Map<string, Handler>();
  private globalHandlers: Handler[] = [];
}
