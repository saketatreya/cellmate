/**
 * cellmate: a coding and research agent that works in your notebooks.
 *
 * Ask on the line at the end of a notebook, or on any cell with Ctrl/Cmd+K. The
 * agent's code and notes arrive as ordinary cells; its changes to your cells
 * show as diffs inside them; a toggleable Research Drawer (Ctrl/Cmd+Shift+L)
 * holds the turn outline, pinned comparison figures, and shared project notes.
 */
import { ILabShell, JupyterFrontEnd, JupyterFrontEndPlugin } from '@jupyterlab/application';
import { INotebookTracker, NotebookPanel } from '@jupyterlab/notebook';
import { ISettingRegistry } from '@jupyterlab/settingregistry';
import { IStatusBar } from '@jupyterlab/statusbar';
import { Widget } from '@lumino/widgets';

import { DEFAULT_SETTINGS, ISettings, NotebookAgent } from './agent';
import { Connection, Msg } from './connection';
import { ResearchDrawer, drawerIcon } from './drawer';

const PLUGIN = 'cellmate:plugin';

function formatResetTime(raw: unknown): string | null {
  if (raw === null || raw === undefined || raw === '') {
    return null;
  }
  const d =
    typeof raw === 'number'
      ? new Date(raw < 1e12 ? raw * 1000 : raw)
      : typeof raw === 'string'
        ? new Date(raw)
        : null;
  return d && !Number.isNaN(d.getTime()) ? d.toLocaleTimeString() : null;
}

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
      const resets = formatResetTime(c.resets_at);
      this.node.title = resets
        ? `Claude subscription usage. The 5-hour window resets at ${resets}.`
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
  description: 'Claude Code and Antigravity research agents that work in your notebooks.',
  autoStart: true,
  requires: [INotebookTracker],
  optional: [ISettingRegistry, IStatusBar, ILabShell],
  activate: (
    app: JupyterFrontEnd,
    tracker: INotebookTracker,
    registry: ISettingRegistry | null,
    statusBar: IStatusBar | null,
    labShell: ILabShell | null
  ) => {
    let settings: ISettings = { ...DEFAULT_SETTINGS };
    if (registry) {
      void registry.load(PLUGIN).then(
        s => {
          const read = () => {
            settings = { ...DEFAULT_SETTINGS, ...(s.composite as any) };
            settings.askBefore = { ...DEFAULT_SETTINGS.askBefore, ...(settings.askBefore || {}) };
          };
          read();
          s.changed.connect(read);
        },
        e => console.warn('cellmate settings', e)
      );
    }

    const conn = new Connection();
    const agents = new WeakMap<NotebookPanel, NotebookAgent>();
    const current = () => (tracker.currentWidget ? agents.get(tracker.currentWidget) : undefined);

    let drawer: ResearchDrawer | null = null;
    if (labShell) {
      drawer = new ResearchDrawer(conn, path => {
        void app.commands.execute('docmanager:open', { path });
      });
      labShell.add(drawer, 'right', { rank: 200 });
      // Keep the right sidebar collapsed on startup unless something else already opened it
      if (labShell.rightCollapsed) {
        labShell.collapseRight();
      }
    }

    tracker.widgetAdded.connect((_, panel) => {
      const nbAgent = new NotebookAgent(panel, conn, () => settings, () => {
        if (tracker.currentWidget === panel) {
          drawer?.refreshNotebook();
        }
      });
      agents.set(panel, nbAgent);
      if (tracker.currentWidget === panel) {
        drawer?.setNotebook(nbAgent);
      }
    });

    let usage: UsageItem | null = null;
    if (statusBar) {
      usage = new UsageItem();
      statusBar.registerStatusItem('cellmate:usage', { item: usage, align: 'left', rank: 50 });
    }

    const refreshActive = () => {
      const cur = current();
      usage?.setUsage(conn.usageFor(cur?.nbid));
      drawer?.setNotebook(cur ?? null);
    };
    tracker.currentChanged.connect(refreshActive);

    conn.onGlobal(m => {
      if (m.type === 'usage' || m.type === 'hello') {
        usage?.setUsage(conn.usageFor(current()?.nbid));
      }
      if (m.type === 'hello' || m.type === 'notes' || m.type === 'notebooks') {
        drawer?.refresh();
      }
      if (m.type === 'open') {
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
    app.commands.addCommand('cellmate:reset', {
      label: 'Start a new agent conversation',
      execute: () => current()?.resetConversation(),
      isEnabled: () => !!current()?.canReset
    });
    app.commands.addCommand('cellmate:drawer', {
      label: 'Toggle Cellmate Research Drawer',
      icon: drawerIcon,
      execute: () => {
        if (!labShell || !drawer) {
          return;
        }
        if (!labShell.rightCollapsed && !drawer.isHidden) {
          labShell.collapseRight();
        } else {
          conn.send({ type: 'notebooks' });
          conn.send({ type: 'notes_get' });
          drawer.setNotebook(current() ?? null);
          labShell.activateById(drawer.id);
        }
      },
      isEnabled: () => !!drawer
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
