/**
 * cellmate: a coding agent that works in your notebooks.
 *
 * Ask on the line at the end of a notebook, or on any cell with Ctrl/Cmd+K. The
 * agent's code and notes arrive as ordinary cells; its changes to your cells
 * show as diffs inside them.
 */
import { JupyterFrontEnd, JupyterFrontEndPlugin } from '@jupyterlab/application';
import { INotebookTracker, NotebookPanel } from '@jupyterlab/notebook';
import { ISettingRegistry } from '@jupyterlab/settingregistry';
import { IStatusBar } from '@jupyterlab/statusbar';
import { Widget } from '@lumino/widgets';

import { DEFAULT_SETTINGS, ISettings, NotebookAgent } from './agent';
import { Connection, Msg } from './connection';

const PLUGIN = 'cellmate:plugin';

class UsageItem extends Widget {
  constructor() {
    super();
    this.addClass('mate-usage');
  }
  setUsage(usage: Record<string, Msg>): void {
    const parts: string[] = [];
    let warn = false;
    const c = usage['claude'];
    if (c && typeof c.five_hour === 'number') {
      const five = Math.round(c.five_hour * 100);
      const week = typeof c.seven_day === 'number' ? Math.round(c.seven_day * 100) : null;
      parts.push(`Claude ${five}% of 5-hour limit${week !== null ? `, ${week}% of week` : ''}`);
      warn = warn || c.five_hour >= 0.8 || (c.seven_day ?? 0) >= 0.9 || (c.status && c.status !== 'allowed');
      this.node.title = c.resets_at
        ? `Claude subscription usage. The 5-hour window resets at ${new Date(c.resets_at * 1000).toLocaleTimeString()}.`
        : 'Claude subscription usage';
    }
    const a = usage['agy'];
    if (a && a.context_used && a.context_size) {
      parts.push(`Antigravity ${Math.round((100 * a.context_used) / a.context_size)}% of context`);
    }
    this.node.textContent = parts.join('    ');
    this.node.classList.toggle('mate-warn', !!warn);
  }
}

const plugin: JupyterFrontEndPlugin<void> = {
  id: PLUGIN,
  description: 'Claude Code and Antigravity agents that work in your notebooks.',
  autoStart: true,
  requires: [INotebookTracker],
  optional: [ISettingRegistry, IStatusBar],
  activate: (
    app: JupyterFrontEnd,
    tracker: INotebookTracker,
    registry: ISettingRegistry | null,
    statusBar: IStatusBar | null
  ) => {
    let settings: ISettings = { ...DEFAULT_SETTINGS };
    if (registry) {
      void registry.load(PLUGIN).then(s => {
        const read = () => {
          settings = { ...DEFAULT_SETTINGS, ...(s.composite as any) };
          settings.askBefore = { ...DEFAULT_SETTINGS.askBefore, ...(settings.askBefore || {}) };
        };
        read();
        s.changed.connect(read);
      }, e => console.warn('cellmate settings', e));
    }

    const conn = new Connection();
    const agents = new WeakMap<NotebookPanel, NotebookAgent>();
    tracker.widgetAdded.connect((_, panel) => {
      agents.set(panel, new NotebookAgent(panel, conn, () => settings));
    });
    const current = () => (tracker.currentWidget ? agents.get(tracker.currentWidget) : undefined);

    let usage: UsageItem | null = null;
    if (statusBar) {
      usage = new UsageItem();
      statusBar.registerStatusItem('cellmate:usage', { item: usage, align: 'left', rank: 50 });
    }

    conn.onGlobal(m => {
      if (m.type === 'usage' || m.type === 'hello') {
        usage?.setUsage(conn.usage);
      } else if (m.type === 'open') {
        // `cm` ran while this window is open: open the notebook here if the
        // tab is in front, otherwise let cm open a browser tab (which also
        // raises the browser).
        const visible = document.visibilityState === 'visible';
        if (visible) {
          void app.commands.execute('docmanager:open', { path: m.path });
        }
        conn.send({ type: 'opened', req: m.req, opened: visible });
      }
    });

    app.commands.addCommand('cellmate:ask', {
      label: 'Ask the agent about this cell',
      execute: () => current()?.openInline(),
      isEnabled: () => !!current()
    });
    app.commands.addCommand('cellmate:to-prompt', {
      label: 'Turn this cell into a request to the agent',
      execute: () => current()?.toPrompt(),
      isEnabled: () => !!current()
    });
    app.commands.addCommand('cellmate:focus', {
      label: 'Ask the agent for the next step',
      execute: () => current()?.focusEnd(),
      isEnabled: () => !!current()
    });
    app.commands.addCommand('cellmate:stop', {
      label: 'Stop the agent',
      execute: () => current()?.stop(),
      isEnabled: () => !!current()?.running
    });

    // The notebook's own interrupt (the toolbar's stop button, I I) also stops the agent.
    app.commands.commandExecuted.connect((_, args) => {
      if (args.id === 'notebook:interrupt-kernel' || args.id === 'kernelmenu:interrupt') {
        const a = current();
        if (a?.running) {
          a.stop();
        }
      }
    });
  }
};

export default plugin;
