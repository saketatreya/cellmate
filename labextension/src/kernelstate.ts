/**
 * What the kernel holds and how long cells take: variables, inspection, run timing, notifications.
 *
 * Part of one notebook's NotebookAgent (agent.ts), which owns the shared state.
 */
import { Cell, CodeCell } from '@jupyterlab/cells';
import { Kernel } from '@jupyterlab/services';

import { IVarInspection, buildInspectVarCode, parseInspectOutput } from './inspector';
import { ICellTelemetry, IVarEntry, VARS_CODE, formatDuration, parseVarsOutput, setMeta } from './util';
import { CUDA_PEAK_CODE } from './turn';
import type { NotebookAgent } from './agent';

export class KernelState {
  constructor(private readonly agent: NotebookAgent) {}

  private execStarts = new Map<string, { t0: number; baseVramGb?: number }>();

  private notificationAsked = false;

  variables(k: Kernel.IKernelConnection): Promise<string | null> {
    return new Promise(resolve => {
      let text = '';
      const timer = window.setTimeout(() => resolve(null), 4000);
      try {
        const f = k.requestExecute({ code: VARS_CODE, silent: false, store_history: false, allow_stdin: false });
        f.onIOPub = msg => {
          if (msg.header.msg_type === 'stream') {
            text += (msg.content as any).text;
          }
        };
        void f.done.then(
          () => {
            window.clearTimeout(timer);
            resolve(text);
          },
          () => {
            window.clearTimeout(timer);
            resolve(null);
          }
        );
      } catch {
        window.clearTimeout(timer);
        resolve(null);
      }
    });
  }

  liveVars(): IVarEntry[] {
    return this.agent.cachedVars;
  }

  refreshVars(): void {
    void this.refreshVarsAsync(true);
  }

  scheduleVarsRefresh(): void {
    if (this.agent.varsRefreshTimer !== null) {
      window.clearTimeout(this.agent.varsRefreshTimer);
    }
    this.agent.varsRefreshTimer = window.setTimeout(() => {
      this.agent.varsRefreshTimer = null;
      void this.refreshVarsAsync(true);
    }, 350);
  }

  async refreshVarsAsync(force = false): Promise<void> {
    const k = this.agent.panel.sessionContext.session?.kernel ?? null;
    if (!k || k.status !== 'idle') {
      return;
    }
    if (!force && Date.now() - this.agent.varsCachedAt < 2500) {
      return;
    }
    const raw = await this.variables(k);
    if (raw !== null) {
      this.agent.cachedVars = parseVarsOutput(raw).vars;
      this.agent.varsCachedAt = Date.now();
      this.agent.onChanged();
    }
  }

  async inspectVar(name: string): Promise<IVarInspection | null> {
    const cached = this.agent.inspectCache.get(name);
    if (cached) {
      return cached;
    }
    const k = this.agent.panel.sessionContext.session?.kernel ?? null;
    if (!k || this.agent.turn?.executing) {
      return null;
    }
    const code = buildInspectVarCode(name);
    const out = await this.silentExecText(k, code, 3500);
    if (!out) {
      return null;
    }
    const parsed = parseInspectOutput(out);
    if (parsed) {
      this.agent.inspectCache.set(name, parsed);
    }
    return parsed;
  }

  mentionVar(name: string, where: 'notebook' | 'chat'): void {
    if (where === 'chat') {
      this.agent.hooks.prefillChat?.(`@${name} `);
      return;
    }
    const cur = this.agent.askLine.text;
    const token = `@${name} `;
    if (!cur.includes(`@${name}`)) {
      this.agent.askLine.setText((cur ? `${cur} ` : '') + token);
    }
    this.agent.focusEnd();
  }

  mentionSymbol(path: string, symbol: string): void {
    const token = `@${path}:${symbol} `;
    const cur = this.agent.askLine.text;
    if (!cur.includes(`@${path}:${symbol}`)) {
      this.agent.askLine.setText((cur ? `${cur} ` : '') + token);
    }
    this.agent.focusEnd();
  }

  silentExecText(k: Kernel.IKernelConnection, code: string, timeoutMs = 3000): Promise<string | null> {
    return new Promise(resolve => {
      let text = '';
      const timer = window.setTimeout(() => resolve(null), timeoutMs);
      try {
        const f = k.requestExecute({ code, silent: false, store_history: false, allow_stdin: false });
        f.onIOPub = msg => {
          if (msg.header.msg_type === 'stream') {
            text += (msg.content as any).text;
          }
        };
        void f.done.then(
          () => {
            window.clearTimeout(timer);
            resolve(text);
          },
          () => {
            window.clearTimeout(timer);
            resolve(null);
          }
        );
      } catch {
        window.clearTimeout(timer);
        resolve(null);
      }
    });
  }

  startCellTiming(cellId: string): void {
    if (!this.execStarts.has(cellId)) {
      this.execStarts.set(cellId, {
        t0: performance.now(),
        baseVramGb: this.agent.conn.hardware.gpus?.[0]?.vram_used_gb
      });
    }
    const thresh = this.agent.settings().notifyLongRunsSeconds;
    if (
      thresh > 0 &&
      !this.notificationAsked &&
      typeof window.Notification !== 'undefined' &&
      window.Notification.permission === 'default'
    ) {
      this.notificationAsked = true;
      try {
        void window.Notification.requestPermission();
      } catch {
        // ignore headless / denied environments
      }
    }
  }

  async finishCellTiming(cell: CodeCell, notifyIfLong: boolean): Promise<void> {
    const start = this.execStarts.get(cell.model.id);
    if (!start) {
      return;
    }
    this.execStarts.delete(cell.model.id);
    const duration_ms = Math.max(1, Math.round(performance.now() - start.t0));
    const telemetry: ICellTelemetry = { duration_ms };

    const k = this.agent.panel.sessionContext.session?.kernel ?? null;
    if (k && k.status === 'idle') {
      const out = await this.silentExecText(k, CUDA_PEAK_CODE, 1500);
      if (out) {
        const m = /__CC_VRAM__:([\d.]+),([\d.]+)/.exec(out);
        if (m) {
          const curGb = Number(m[1]);
          const peakGb = Number(m[2]);
          if (peakGb > 0.01) {
            telemetry.peak_vram_gb = Math.round(peakGb * 10) / 10;
            if (typeof start.baseVramGb === 'number') {
              telemetry.delta_vram_gb = Math.round((curGb - start.baseVramGb) * 10) / 10;
            }
          }
        }
      }
    }
    if (telemetry.peak_vram_gb === undefined && this.agent.conn.hardware.gpus?.length) {
      const nowVram = this.agent.conn.hardware.gpus[0].vram_used_gb;
      if (typeof start.baseVramGb === 'number' && Math.abs(nowVram - start.baseVramGb) >= 0.1) {
        telemetry.peak_vram_gb = Math.max(nowVram, start.baseVramGb);
        telemetry.delta_vram_gb = Math.round((nowVram - start.baseVramGb) * 10) / 10;
      }
    }

    if (!cell.isDisposed) {
      setMeta(cell, { telemetry });
      this.agent.decor.updateOutputActions(cell);
    }

    if (notifyIfLong && (document.visibilityState !== 'visible' || !document.hasFocus())) {
      const num = cell.model.executionCount ?? '';
      this.maybeDesktopNotify(
        `Cell [${num}] finished (${formatDuration(duration_ms)})`,
        `${this.agent.title}: ${cell.model.sharedModel.getSource().trim().split('\n')[0].slice(0, 80)}`,
        duration_ms,
        cell
      );
    }
  }

  maybeDesktopNotify(title: string, body: string, durationMs: number, targetCell?: Cell): void {
    const thresh = this.agent.settings().notifyLongRunsSeconds;
    if (!thresh || thresh <= 0 || durationMs < thresh * 1000) {
      return;
    }
    if (typeof window.Notification === 'undefined' || window.Notification.permission !== 'granted') {
      return;
    }
    try {
      const n = new window.Notification(title, { body, tag: `cellmate-${this.agent.nbid}` });
      n.onclick = () => {
        window.focus();
        if (targetCell && !targetCell.isDisposed) {
          this.agent.scrollTo(targetCell);
        }
        n.close();
      };
    } catch {
      // ignore environments blocking Notification constructor
    }
  }
}
