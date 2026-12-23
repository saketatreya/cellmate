/**
 * cellmate: a coding and research agent that works in your notebooks.
 *
 * Ask on the line at the end of a notebook, or on any cell with Ctrl/Cmd+K. The
 * agent's code and notes arrive as ordinary cells; its changes to your cells
 * show as diffs inside them; a toggleable Research Drawer (Ctrl/Cmd+Shift+Y)
 * holds the turn outline, pinned comparison figures, and shared project notes;
 * and a General Research Chat window (Ctrl/Cmd+Shift+O) lets you brainstorm or
 * inspect the active notebook read-only without adding cells.
 */
import { CommandRegistry } from '@lumino/commands';
import { ILabShell, JupyterFrontEnd, JupyterFrontEndPlugin } from '@jupyterlab/application';
import { ICommandPalette } from '@jupyterlab/apputils';
import { INotebookTracker, NotebookPanel } from '@jupyterlab/notebook';
import { IRenderMimeRegistry } from '@jupyterlab/rendermime';
import { ISettingRegistry } from '@jupyterlab/settingregistry';
import { IStatusBar } from '@jupyterlab/statusbar';

import { DEFAULT_SETTINGS, ISettings, NotebookAgent } from './agent';
import { ChatPanel, chatIcon } from './chat';
import { Connection } from './connection';
import { ResearchDrawer, drawerIcon } from './drawer';
import { UsageItem } from './usage';

const PLUGIN = 'cellmate:plugin';

const plugin: JupyterFrontEndPlugin<void> = {
  id: PLUGIN,
  description: 'Claude Code and Antigravity research agents that work in your notebooks.',
  autoStart: true,
  requires: [INotebookTracker],
  optional: [ISettingRegistry, IStatusBar, ILabShell, IRenderMimeRegistry, ICommandPalette],
  activate: (
    app: JupyterFrontEnd,
    tracker: INotebookTracker,
    registry: ISettingRegistry | null,
    statusBar: IStatusBar | null,
    labShell: ILabShell | null,
    rendermime: IRenderMimeRegistry | null,
    palette: ICommandPalette | null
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

    const pendingModularize = new Map<string, string>();

    const openDoc = (path: string, opts?: { split?: boolean; line?: number }) => {
      void app.commands.execute('docmanager:open', { path }).then((widget: any) => {
        if (!widget) {
          return;
        }
        if (opts?.split && labShell && widget.id) {
          try {
            labShell.add(widget, 'main', { mode: 'split-right' });
            labShell.activateById(widget.id);
          } catch {
            // already in main area
          }
        }
        if (opts?.line && opts.line > 0) {
          const jump = () => {
            const ed = widget.content?.editor;
            if (ed && typeof ed.setCursorPosition === 'function') {
              ed.setCursorPosition({ line: opts.line! - 1, column: 0 });
              ed.revealPosition?.({ line: opts.line! - 1, column: 0 });
              ed.focus?.();
              return;
            }
            const cmView = ed?.editor;
            if (cmView?.state?.doc) {
              const ln = Math.min(opts.line!, cmView.state.doc.lines);
              const pos = cmView.state.doc.line(ln).from;
              cmView.dispatch({ selection: { anchor: pos }, scrollIntoView: true });
              cmView.focus?.();
            }
          };
          if (widget.context?.ready) {
            void widget.context.ready.then(() => window.setTimeout(jump, 60));
          } else {
            window.setTimeout(jump, 80);
          }
        }
      });
    };
    /** Open a notebook (if needed) and scroll to one of its cells. */
    const jumpTo = (path: string, cellId?: string) => {
      openDoc(path);
      if (!cellId) {
        return;
      }
      let tries = 0;
      const attempt = () => {
        const panel = tracker.find(p => p.context.path === path);
        const a = panel ? agents.get(panel) : undefined;
        if (panel && a && panel.context.isReady) {
          window.setTimeout(() => a.jumpToCell(cellId), 250);
        } else if (tries++ < 40) {
          window.setTimeout(attempt, 150);
        }
      };
      attempt();
    };
    const toggleDrawer = () => {
      void app.commands.execute('cellmate:drawer');
    };

    let drawer: ResearchDrawer | null = null;
    let chatPanel: ChatPanel | null = null;
    let chatDockMode: 'sidebar' | 'split' = 'sidebar';

    if (labShell) {
      const wasRightCollapsed = labShell.rightCollapsed;

      const closeSplitToSidebar = () => {
        if (!chatPanel || chatDockMode !== 'split') {
          return;
        }
        chatDockMode = 'sidebar';
        chatPanel.syncDockChrome('sidebar');
        labShell.add(chatPanel, 'right', { rank: 100 });
        labShell.collapseRight();
      };

      const setChatDockMode = (mode: 'sidebar' | 'split') => {
        if (!chatPanel || mode === chatDockMode) {
          return;
        }
        chatDockMode = mode;
        chatPanel.syncDockChrome(mode);
        if (mode === 'split') {
          if (!labShell.rightCollapsed && drawer?.isHidden !== false) {
            labShell.collapseRight();
          }
          labShell.add(chatPanel, 'main', { mode: 'split-right' });
          labShell.activateById(chatPanel.id);
          chatPanel.focusInput();
        } else {
          labShell.add(chatPanel, 'right', { rank: 100 });
          labShell.activateById(chatPanel.id);
          chatPanel.focusInput();
        }
      };

      chatPanel = new ChatPanel({
        conn,
        settings: () => settings,
        rendermime,
        activeNotebook: current,
        openDoc,
        dockMode: () => chatDockMode,
        setDockMode: setChatDockMode,
        closeSplit: closeSplitToSidebar
      });
      labShell.add(chatPanel, 'right', { rank: 100 });

      drawer = new ResearchDrawer(conn, openDoc, jumpTo);
      labShell.add(drawer, 'right', { rank: 200 });
      if (wasRightCollapsed) {
        labShell.collapseRight();
      }
    }

    const openChat = (initialPrompt?: string) => {
      if (!labShell || !chatPanel) {
        return;
      }
      if (!initialPrompt) {
        void app.commands.execute('cellmate:chat');
        return;
      }
      chatPanel.refreshContextPill();
      labShell.activateById(chatPanel.id);
      chatPanel.focusInput();
      void chatPanel.submitPrompt(initialPrompt);
    };

    const prefillChat = (text: string, images?: any[]) => {
      if (!labShell || !chatPanel) {
        return;
      }
      chatPanel.refreshContextPill();
      labShell.activateById(chatPanel.id);
      chatPanel.prefillPrompt(text, images || []);
    };

    const scheduleModularizeOnOpen = (path: string, pkgDir: string) => {
      pendingModularize.set(path, pkgDir);
    };

    tracker.widgetAdded.connect((_, panel) => {
      const nbAgent = new NotebookAgent(
        panel,
        conn,
        () => settings,
        () => {
          if (tracker.currentWidget === panel) {
            drawer?.refreshNotebook();
            chatPanel?.refreshContextPill();
          }
        },
        { openDoc, toggleDrawer, openChat, prefillChat, scheduleModularizeOnOpen }
      );
      agents.set(panel, nbAgent);
      if (tracker.currentWidget === panel) {
        drawer?.setNotebook(nbAgent);
        chatPanel?.refreshContextPill();
      }
      void panel.context.ready.then(() => {
        const modPkg = pendingModularize.get(panel.context.path);
        if (modPkg) {
          pendingModularize.delete(panel.context.path);
          window.setTimeout(() => nbAgent.runModularizeTurn(modPkg), 400);
        }
      });
    });

    let usage: UsageItem | null = null;
    if (statusBar) {
      usage = new UsageItem(conn);
      statusBar.registerStatusItem('cellmate:usage', { item: usage, align: 'left', rank: 50 });
    }

    const refreshActive = () => {
      const cur = current();
      usage?.setUsage(conn.usageFor(cur?.nbid), conn.hardware);
      drawer?.setNotebook(cur ?? null);
      chatPanel?.refreshContextPill();
    };
    tracker.currentChanged.connect(refreshActive);

    conn.onGlobal(m => {
      if (m.type === 'usage' || m.type === 'hello' || m.type === 'hardware') {
        usage?.setUsage(conn.usageFor(current()?.nbid), conn.hardware);
      }
      if (m.type === 'hello') {
        conn.send({ type: 'memory_get' });
        conn.send({ type: 'papers_get' });
      }
      const drawerData = ['hello', 'notes', 'notebooks', 'modules', 'memory', 'papers'];
      if (drawerData.includes(m.type)) {
        drawer?.refresh();
      }
      if (m.type === 'memory') {
        tracker.forEach(p => agents.get(p)?.projectMemory.check());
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
    app.commands.addCommand('cellmate:fork', {
      label: 'Fork notebook from active cell',
      execute: () => current()?.forkHere(),
      isEnabled: () => !!current()
    });
    app.commands.addCommand('cellmate:checkpoint', {
      label: 'Save notebook checkpoint snapshot',
      execute: () => {
        current()?.saveCheckpoint();
        if (labShell && drawer) {
          drawer.activateTab('notebook');
        }
      },
      isEnabled: () => !!current()
    });
    app.commands.addCommand('cellmate:extract', {
      label: 'Extract active cell functions/classes to .py module',
      execute: () => current()?.openExtractForSelection(),
      isEnabled: () => !!current()
    });
    app.commands.addCommand('cellmate:rewind', {
      label: 'Rewind notebook & agent context to active cell',
      execute: () => current()?.rewindToActive(),
      isEnabled: () => !!current() && !current()?.running
    });
    app.commands.addCommand('cellmate:clean-up', {
      label: 'Clean up notebook (remove dead ends, tidy, keep results)',
      execute: () => current()?.cleanUp(),
      isEnabled: () => !!current() && !current()?.running
    });
    app.commands.addCommand('cellmate:audit', {
      label: 'Check notebook reproducibility',
      execute: () => {
        current()?.runAudit();
        if (labShell && drawer && (labShell.rightCollapsed || drawer.isHidden)) {
          labShell.activateById(drawer.id);
        }
      },
      isEnabled: () => !!current()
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
    app.commands.addCommand('cellmate:chat', {
      label: 'Toggle Cellmate Research Chat',
      icon: chatIcon,
      execute: () => {
        if (!labShell || !chatPanel) {
          return;
        }
        chatPanel.refreshContextPill();
        if (chatDockMode === 'sidebar') {
          if (!labShell.rightCollapsed && !chatPanel.isHidden) {
            labShell.collapseRight();
          } else {
            labShell.activateById(chatPanel.id);
            chatPanel.focusInput();
          }
        } else {
          if (!chatPanel.isHidden && chatPanel.node.contains(document.activeElement)) {
            chatDockMode = 'sidebar';
            chatPanel.syncDockChrome('sidebar');
            labShell.add(chatPanel, 'right', { rank: 100 });
            labShell.collapseRight();
          } else {
            labShell.activateById(chatPanel.id);
            chatPanel.focusInput();
          }
        }
      },
      isEnabled: () => !!chatPanel
    });

    if (palette) {
      for (const command of [
        'cellmate:ask',
        'cellmate:to-prompt',
        'cellmate:focus',
        'cellmate:stop',
        'cellmate:reset',
        'cellmate:fork',
        'cellmate:checkpoint',
        'cellmate:extract',
        'cellmate:rewind',
        'cellmate:clean-up',
        'cellmate:audit',
        'cellmate:drawer',
        'cellmate:chat'
      ]) {
        palette.addItem({ command, category: 'Cellmate' });
      }
    }

    // The Drawer and Chat shortcuts also work while focus is inside AskLine, ResearchDrawer
    // or ChatPanel (which set data-lm-suppress-shortcuts). Reads the live key bindings, so
    // shortcuts changed in Settings work there too.
    window.addEventListener(
      'keydown',
      e => {
        if (!(e.target as HTMLElement | null)?.closest?.('[data-lm-suppress-shortcuts]')) {
          return; // JupyterLab handles it
        }
        const stroke = CommandRegistry.keystrokeForKeydownEvent(e);
        const hit = app.commands.keyBindings.find(
          b =>
            (b.command === 'cellmate:drawer' || b.command === 'cellmate:chat') &&
            b.keys.length === 1 &&
            b.keys[0] === stroke
        );
        // a bare key would swallow typing: only take ones with a modifier
        if (hit && (e.ctrlKey || e.metaKey || e.altKey)) {
          e.preventDefault();
          e.stopPropagation();
          void app.commands.execute(hit.command);
        }
      },
      true
    );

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
