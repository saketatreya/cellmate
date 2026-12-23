/**
 * Shared types and constants for a notebook's agent: settings, the Turn being run,
 * and the small records the feature modules pass around.
 */
import { Cell } from '@jupyterlab/cells';

import { IDeletedCell, IImageAttachment, IModuleEditRecord, IMovedCell } from './util';

export interface ISettings {
  agent: string;
  claudeModel: string;
  claudeEffort: string;
  agyModel: string;
  agyEffort: string;
  askBefore: Record<string, boolean>;
  suggestRename: boolean;
  notifyLongRunsSeconds: number;
  /** When the agent proposes a plan first: auto (expensive or open-ended work), always, never. */
  planFirst: 'auto' | 'always' | 'never';
}

export const DEFAULT_SETTINGS: ISettings = {
  agent: 'claude',
  claudeModel: '',
  claudeEffort: '',
  agyModel: '',
  agyEffort: '',
  askBefore: {
    shell: true,
    delete: true,
    install: true,
    overwrite: true,
    editMyCells: true,
    editProjectFiles: true
  },
  suggestRename: true,
  notifyLongRunsSeconds: 20,
  planFirst: 'auto'
};

export const CUDA_PEAK_CODE = `
def __cc_cuda_mem():
    import sys
    torch = sys.modules.get("torch")
    if torch is not None:
        try:
            if torch.cuda.is_available():
                idx = torch.cuda.current_device()
                cur = torch.cuda.memory_allocated(idx) / (1024 ** 3)
                peak = torch.cuda.max_memory_allocated(idx) / (1024 ** 3)
                torch.cuda.reset_peak_memory_stats(idx)
                print(f"__CC_VRAM__:{cur:.3f},{peak:.3f}")
        except Exception:
            pass
try:
    __cc_cuda_mem()
finally:
    globals().pop("__cc_cuda_mem", None)
`;

export const RISK: Record<string, string> = {
  shell: 'runs a shell command',
  delete: 'deletes or moves files',
  install: 'installs packages',
  overwrite: 'overwrites a file'
};

export const TAB_PREFIX_RE = /^(?:[●?✓!]\s+)/;

export interface IActivity {
  title: string;
  warn?: boolean;
  code?: string;
  output?: string;
}

export interface IToolResult {
  status: string;
  [key: string]: any;
}

export interface IDecision {
  ok: boolean;
  reason: string;
}

export interface IAskOpts {
  target?: string;
  attached?: string[];
  fromCell?: Cell;
  images?: IImageAttachment[];
  agentOverride?: string;
  afterCellId?: string;
  verify?: boolean;
  /** /clean: tidy the notebook in place, then drop request cells (see cleanUp). */
  cleanup?: boolean;
  /** /plan: propose a plan first, whatever the planFirst setting says. */
  plan?: 'always' | 'never';
}

/** Something the turn is waiting on the researcher for: an approval bar or a question. */
export interface IWait {
  /** Status line text, e.g. "Waiting for your OK to run a cell". */
  what: string;
  cellId: string;
  bar: HTMLElement;
}

export interface IQueuedPrompt {
  text: string;
  images: IImageAttachment[];
  opts: IAskOpts;
}

export class Turn {
  constructor(
    readonly id: string,
    readonly agent: string,
    readonly text: string,
    /** Asked from this cell (Ctrl/Cmd+K). */
    readonly target: string | null,
    /** The request cell; for a cell's request, made only once the agent adds cells. */
    public promptId: string | null,
    readonly images: IImageAttachment[] = [],
    readonly verify = false
  ) {
    this.cursorId = promptId ?? target ?? '';
  }
  cursorId: string;
  created: string[] = [];
  edits: Record<string, string> = {};
  deleted: IDeletedCell[] = [];
  moved: IMovedCell[] = [];
  modules: IModuleEditRecord[] = [];
  noteId: string | null = null;
  noteText = '';
  noteTimer: number | null = null;
  thought = '';
  /** A cell's request: the agent's words before it's clear where they belong. */
  pending = '';
  /** ...which explain its change to that cell, if that's what it did. */
  explanation = '';
  changedTarget = false;
  activity: IActivity[] = [];
  live = '';
  started = Date.now();
  stopping = false;
  executing = false;
  waiting = false;
  autoCheckpointed = false;
  /** Open approvals and questions: cancel function -> what it is and where its bar is. */
  approvals = new Map<() => void, IWait>();
  tools: Promise<void> = Promise.resolve();
  /** A clean-up turn: no per-cell confirmations, no note cells, flattened when done. */
  cleanup = false;
  /** Clean-up: the agent's last words, shown in the closing toast instead of a note cell. */
  summary = '';
  /** Clean-up: puts back the exact notebook from before it. */
  undoCleanup: (() => void) | null = null;
  cellsBefore = 0;
}

export function secs(ms: number): string {
  const s = Math.round(ms / 1000);
  return s < 60 ? `${s} s` : `${Math.floor(s / 60)} min ${s % 60} s`;
}

export function latestThoughtLine(raw: string): string {
  const lines = raw
    .split('\n')
    .map(l => l.replace(/^[#>*\-\s]+/, '').trim())
    .filter(Boolean);
  if (!lines.length) {
    return '';
  }
  const last = lines[lines.length - 1];
  return last.length > 72 ? last.slice(0, 71) + '…' : last;
}

export interface IHostHooks {
  openDoc?: (path: string, opts?: { split?: boolean; line?: number }) => void;
  toggleDrawer?: () => void;
  openChat?: (initialPrompt?: string) => void;
  prefillChat?: (text: string, images?: IImageAttachment[]) => void;
  scheduleModularizeOnOpen?: (path: string, pkgDir: string) => void;
}
