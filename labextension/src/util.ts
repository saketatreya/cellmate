/** Small helpers shared by the notebook agent. */
import { Cell, ICellModel } from '@jupyterlab/cells';

export const KEY = 'cellmate';

export interface IImageAttachment {
  name: string;
  media_type: 'image/png' | 'image/jpeg' | 'image/webp';
  /** Raw base64 payload (without data:... prefix). */
  data: string;
}

export interface IPinnedItem {
  id: string;
  cellId: string;
  label: string;
  kind: 'image' | 'svg' | 'html' | 'text';
  mime: string;
  content: string;
  created: number;
}

const REMOTE = String.raw`(?:https?:|ftp:)?\/\/`;
const MD_IMAGE = new RegExp(
  String.raw`!\[([^\]\n]*)\]\(\s*(?:<(${REMOTE}[^>\n]*)>|(${REMOTE}[^)\s]*))(?:\s+(?:"[^"]*"|'[^']*'))?\s*\)`,
  'gi'
);
const REF_DEF = new RegExp(String.raw`^\s{0,3}\[([^\]\n]+)\]:\s*<?${REMOTE}`, 'gim');
const LOADING_TAG = new RegExp(
  String.raw`<(?=(?:img|image|video|audio|source|picture|track|input|embed|object|iframe|link|svg)\b[^>]*${REMOTE})`,
  'gi'
);

/**
 * Markdown an agent wrote, with remote images turned into links. A rendered remote image is
 * fetched with no click, so a prompt injection could send data out in its URL; a link needs
 * the researcher to click it and shows where it goes. Inline (data:) and project images stay.
 */
export function defangRemoteImages(md: string): string {
  if (!md || !/\/\//.test(md)) {
    return md;
  }
  let out = md.replace(MD_IMAGE, (_m, alt: string, angled: string | undefined, bare: string | undefined) =>
    angled ? `[image: ${alt || 'remote'}](<${angled}>)` : `[image: ${alt || 'remote'}](${bare})`
  );
  const remoteRefs = new Set([...out.matchAll(REF_DEF)].map(m => m[1].trim().toLowerCase()));
  if (remoteRefs.size) {
    out = out.replace(/!\[([^\]\n]*)\]\[([^\]\n]*)\]/g, (m, alt: string, ref: string) =>
      remoteRefs.has((ref || alt).trim().toLowerCase()) ? `[image: ${alt || 'remote'}][${ref}]` : m
    );
  }
  return out.replace(LOADING_TAG, '&lt;');
}

export interface IDeletedCell {
  id: string;
  index: number;
  type: 'code' | 'markdown';
  source: string;
  outputs?: any[];
  count?: number | null;
  /** The whole cell as nbformat JSON (metadata, attachments, raw cells), to restore it exactly. */
  cell?: any;
  /** The nearest cell above it that the turn didn't add (null: it was first), and the order of
   *  the change within the turn: undo replays deletions and moves newest first, by anchor. */
  after?: string | null;
  seq?: number;
}

export interface IMovedCell {
  id: string;
  fromIndex: number;
  after?: string | null;
  seq?: number;
}

export interface ICellTelemetry {
  duration_ms: number;
  peak_vram_gb?: number;
  delta_vram_gb?: number;
}

export interface IModuleEditRecord {
  path: string;
  module: string;
  action: 'created' | 'updated';
  existed: boolean;
  before: string;
  after: string;
  symbols?: string[];
  summary?: string;
}

/** What cellmate keeps in a cell's metadata. */
import type { IPlan } from './plan';

export interface ICCMeta {
  role?: 'prompt' | 'agent';
  kind?: 'verify';
  agent?: string;
  model?: string;
  turn?: string;
  /** The request as sent; a request cell whose text differs has been edited. */
  sent?: string;
  /** For requests asked from a cell (Ctrl/Cmd+K): that cell. */
  target?: string;
  status?: string;
  elapsed?: number;
  cells?: string[];
  edits?: Record<string, string>;
  /** On a cell whose change by the agent is waiting for review: its text before the change.
   *  If the page reloads mid-review, the unreviewed change is reverted on load. */
  pending_review?: string;
  deleted?: IDeletedCell[];
  moved?: IMovedCell[];
  modules?: IModuleEditRecord[];
  folded?: boolean;
  helper?: boolean;
  helper_folded?: boolean;
  note?: boolean;
  warnings?: string[];
  thought?: string;
  error?: string;
  telemetry?: ICellTelemetry;
  /** A request's plan and prediction (propose_plan / resolve_prediction). */
  plan?: IPlan;
}

export interface IVarEntry {
  name: string;
  detail: string;
}

export interface IVarsSnapshot {
  summary: string;
  gpu?: string;
  vars: IVarEntry[];
}

/**
 * Python run silently (no history, no cell) to list the kernel's variables and
 * active GPU state without importing heavy libraries if not already loaded.
 */
export const VARS_CODE = `
def __cc_vars():
    import sys, types
    ns = get_ipython().user_ns
    torch = sys.modules.get("torch")
    if torch is not None:
        try:
            if torch.cuda.is_available():
                idx = torch.cuda.current_device()
                props = torch.cuda.get_device_properties(idx)
                alloc = torch.cuda.memory_allocated(idx) / (1024 ** 3)
                total = props.total_memory / (1024 ** 3)
                print(f"__GPU__: {props.name} — {alloc:.1f} / {total:.1f} GB allocated (cuda:{idx})")
        except Exception:
            pass
    nn_mod = getattr(getattr(torch, "nn", None), "Module", ()) if torch is not None else ()
    hidden = {"In", "Out", "exit", "quit", "get_ipython", "open"}
    out = []
    for name, val in list(ns.items()):
        if name.startswith("_") or name in hidden or isinstance(val, (types.ModuleType, type)):
            continue
        if type(val).__name__ == "builtin_function_or_method":
            continue
        try:
            d = type(val).__name__
            if nn_mod and isinstance(val, nn_mod):
                n_params = sum(p.numel() for p in val.parameters())
                p_str = f"{n_params / 1e6:.2f}M" if n_params >= 1e5 else f"{n_params:,}"
                dev = next((str(p.device) for p in val.parameters()), "cpu")
                mode = "train" if getattr(val, "training", True) else "eval"
                d += f" ({p_str} params, {dev}, {mode})"
            else:
                shape = getattr(val, "shape", None)
                if shape is not None and not callable(shape):
                    d += f" shape={tuple(shape)}"
                    dt = getattr(val, "dtype", None)
                    if dt is not None and not hasattr(val, "columns"):
                        d += f" dtype={dt}"
                    dev = getattr(val, "device", None)
                    if dev is not None and str(dev) not in ("cpu", ""):
                        d += f" device={dev}"
                    if getattr(val, "requires_grad", False) is True:
                        d += " grad"
                    numel = getattr(val, "numel", None)
                    cnt = numel() if callable(numel) else getattr(val, "size", None)
                    if isinstance(cnt, int) and 0 < cnt <= 1_000_000 and dt is not None and "float" in str(dt):
                        if torch is not None and hasattr(torch, "is_tensor") and torch.is_tensor(val):
                            if bool(torch.isnan(val).any()):
                                d += " [HAS NaN!]"
                            elif bool(torch.isinf(val).any()):
                                d += " [HAS Inf!]"
                elif isinstance(val, (list, tuple, dict, set, str)):
                    d += f" len={len(val)}"
                cols = getattr(val, "columns", None)
                if cols is not None and not callable(cols):
                    names = [str(c) for c in list(cols)[:15]]
                    d += f" columns={names}" + ("..." if len(cols) > 15 else "")
        except Exception:
            d = type(val).__name__
        out.append(f"- {name}: {d}")
        if len(out) >= 60:
            out.append("- ... (more not shown)")
            break
    print("\\n".join(out))
try:
    __cc_vars()
finally:
    globals().pop("__cc_vars", None)
`;

export function parseVarsOutput(raw: string): IVarsSnapshot {
  let gpu: string | undefined;
  const lines: string[] = [];
  const vars: IVarEntry[] = [];
  for (const line of (raw || '').split('\n')) {
    const trimmed = line.trim();
    if (!trimmed) {
      continue;
    }
    if (trimmed.startsWith('__GPU__:')) {
      gpu = trimmed.slice('__GPU__:'.length).trim();
      continue;
    }
    lines.push(trimmed);
    const m = /^- ([A-Za-z_]\w*): (.+)$/.exec(trimmed);
    if (m) {
      vars.push({ name: m[1], detail: m[2] });
    }
  }
  return { summary: lines.join('\n'), gpu, vars };
}

const STOPWORDS = new Set(
  ('a an the of in on for to and or with me my show load please can you i this that is it ' +
    'from by at as be what how do does per vs into using use make let lets s our we some ' +
    'about all any just also then them its are was were will would could should ' +
    'plot plots chart graph read compute calculate get find which who why when where whether ' +
    'there here look check tell give help need want like sure ok analyze analyse explore quick ' +
    'quickly now again data file files csv tsv json parquet xlsx txt fastest most more best ' +
    'grows grow growing compare see figure out run fix error cell notebook new first').split(' ')
);

export function meta(c: Cell | ICellModel): ICCMeta {
  const model = (c as Cell).model ?? (c as ICellModel);
  return (model.getMetadata(KEY) as ICCMeta) || {};
}

export function setMeta(c: Cell, patch: Partial<ICCMeta>): void {
  const next: any = { ...meta(c), ...patch };
  for (const k of Object.keys(next)) {
    if (next[k] === undefined) {
      delete next[k];
    }
  }
  c.model.setMetadata(KEY, next);
}

/**
 * What a cell keeps of its cellmate metadata once a clean-up turns the notebook into a plain
 * document: helper folding and run telemetry, but no request/turn bookkeeping or agent
 * attribution. Returns null when nothing is left, so the key can be dropped.
 */
export function plainCellMeta(m: ICCMeta): ICCMeta | null {
  const kept: ICCMeta = {};
  if (m.helper) {
    kept.helper = true;
    if (m.helper_folded !== undefined) {
      kept.helper_folded = m.helper_folded;
    }
  }
  if (m.telemetry) {
    kept.telemetry = m.telemetry;
  }
  return Object.keys(kept).length ? kept : null;
}

export function el<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  cls = '',
  text = ''
): HTMLElementTagNameMap[K] {
  const e = document.createElement(tag);
  if (cls) {
    e.className = cls;
  }
  if (text) {
    e.textContent = text;
  }
  return e;
}

export function outputsText(outputs: any[]): string {
  const parts: string[] = [];
  for (const o of outputs) {
    if (o.output_type === 'stream') {
      parts.push(Array.isArray(o.text) ? o.text.join('') : o.text);
    } else if (o.output_type === 'error') {
      parts.push(`${o.ename}: ${o.evalue}`);
    } else if (o.data?.['image/png'] || o.data?.['image/jpeg'] || o.data?.['image/webp']) {
      parts.push('[figure]');
    } else if (o.data?.['text/plain']) {
      const t = o.data['text/plain'];
      parts.push(Array.isArray(t) ? t.join('') : t);
    }
  }
  const s = parts.join('\n').trim();
  return s.length > 3000 ? s.slice(0, 3000) + '\n…' : s;
}

export function formatDuration(ms: number): string {
  if (!Number.isFinite(ms) || ms < 0) {
    return '';
  }
  if (ms < 1000) {
    return `${Math.max(1, Math.round(ms))} ms`;
  }
  const s = ms / 1000;
  if (s < 60) {
    return `${s < 10 ? s.toFixed(2) : s.toFixed(1)} s`;
  }
  const mins = Math.floor(s / 60);
  const rem = Math.round(s % 60);
  return `${mins}m ${rem}s`;
}

export function formatTelemetryPill(t: ICellTelemetry | undefined): string {
  if (!t || typeof t.duration_ms !== 'number') {
    return '';
  }
  const parts = [formatDuration(t.duration_ms)];
  if (typeof t.peak_vram_gb === 'number' && t.peak_vram_gb > 0) {
    let vram = `peak ${t.peak_vram_gb.toFixed(1)} GB`;
    if (typeof t.delta_vram_gb === 'number' && Math.abs(t.delta_vram_gb) >= 0.05) {
      const sign = t.delta_vram_gb > 0 ? '+' : '';
      vram += ` (${sign}${t.delta_vram_gb.toFixed(1)} GB VRAM)`;
    } else {
      vram += ' VRAM';
    }
    parts.push(vram);
  }
  return parts.join(' · ');
}

export function extractPythonSignatures(code: string): {
  signatures: string[];
  lines: number;
  isPureDefinitions: boolean;
} {
  const rawLines = (code || '').split('\n');
  const nonEmpty = rawLines.filter(l => l.trim() && !l.trim().startsWith('#'));
  const signatures: string[] = [];
  let hasTopLevelExec = false;

  for (const line of rawLines) {
    if (!line.trim() || line.trim().startsWith('#')) {
      continue;
    }
    // Top-level (unindented) statements
    if (!/^\s/.test(line)) {
      const fnMatch = /^(async\s+def|def)\s+([A-Za-z_]\w*)\s*\(([^)]*)\)/.exec(line);
      if (fnMatch) {
        const kw = fnMatch[1].replace(/\s+/g, ' ');
        const name = fnMatch[2];
        const params = fnMatch[3]
          .split(',')
          .map(p => p.trim().split(':')[0].split('=')[0].trim())
          .filter(p => p && p !== 'self');
        const shortParams = params.slice(0, 4).join(', ') + (params.length > 4 ? ', …' : '');
        signatures.push(`${kw} ${name}(${shortParams})`);
        continue;
      }
      const clsMatch = /^class\s+([A-Za-z_]\w*)(?:\s*\(([^)]*)\))?/.exec(line);
      if (clsMatch) {
        const bases = (clsMatch[2] || '').trim();
        signatures.push(bases ? `class ${clsMatch[1]}(${bases})` : `class ${clsMatch[1]}`);
        continue;
      }
      if (
        /^(?:import\s+|from\s+\S+\s+import\s+|@[A-Za-z_]|[A-Z][A-Z0-9_]*\s*=|"""|''')/.test(line)
      ) {
        continue;
      }
      if (/^[)}\]]/.test(line)) {
        continue;
      }
      hasTopLevelExec = true;
    }
  }

  return {
    signatures,
    lines: rawLines.length,
    isPureDefinitions: signatures.length > 0 && !hasTopLevelExec && nonEmpty.length >= 4
  };
}

export function companionModuleFor(nbPath: string): string {
  const base = (nbPath.split('/').pop() || 'notebook.ipynb').replace(/\.ipynb$/i, '');
  let ident = base.replace(/[^a-zA-Z0-9_]+/g, '_').replace(/^_+|_+$/g, '') || 'notebook';
  if (/^\d/.test(ident)) {
    ident = `nb_${ident}`;
  }
  if (!ident.endsWith('_helpers')) {
    ident = `${ident}_helpers`;
  }
  return `helpers/${ident}.py`;
}

export function slugify(text: string): string {
  // data/sales_2025.csv -> sales 2025
  const plain = text
    .toLowerCase()
    .replace(/[\w./~-]*\/([\w-]+)\.\w+/g, ' $1 ')
    .replace(/([\w-]+)\.(csv|tsv|json|parquet|xlsx?|txt|pkl|npy|npz|h5|nc|zarr|pt|pth|safetensors)\b/g, ' $1 ')
    .replace(/_/g, ' ');
  const words = (plain.match(/[a-z0-9]+/g) || []).filter(
    w => !STOPWORDS.has(w) && w.length > 1
  );
  return words.slice(0, 4).join('-');
}

/**
 * A fingerprint of what a cell shows: output types and their text and image data, without
 * execution counts or metadata, so re-running a cell that prints the same thing keeps it.
 * FNV-1a, 32 bit, as 8 hex digits.
 */
export function outputHash(outputs: any[]): string {
  const parts: string[] = [];
  for (const o of outputs || []) {
    parts.push(String(o.output_type ?? ''));
    const text = (v: any) => (Array.isArray(v) ? v.join('') : v === undefined || v === null ? '' : String(v));
    if (o.text !== undefined) {
      parts.push(text(o.text));
    }
    if (o.ename !== undefined) {
      parts.push(`${o.ename}: ${o.evalue}`);
    }
    const data = o.data || {};
    for (const mime of ['text/plain', 'text/html', 'text/markdown', 'image/png', 'image/jpeg', 'image/svg+xml']) {
      if (data[mime] !== undefined) {
        parts.push(mime, text(data[mime]));
      }
    }
  }
  let h = 0x811c9dc5;
  const s = parts.join('\u0000');
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return (h >>> 0).toString(16).padStart(8, '0');
}

const LOWER_IS_BETTER = /(loss|err|error|rmse|mse|mae|perplexity|ppl|wer|cer|fid|time|latency)/i;

export function lowerIsBetter(metric: string): boolean {
  return LOWER_IS_BETTER.test(metric);
}

/** Numeric metric names, most used first. */
export function numericMetrics(runs: { metrics?: Record<string, any> }[]): string[] {
  const count = new Map<string, number>();
  for (const r of runs) {
    for (const [k, v] of Object.entries(r.metrics || {})) {
      if (typeof v === 'number' && Number.isFinite(v)) {
        count.set(k, (count.get(k) || 0) + 1);
      }
    }
  }
  return [...count.keys()].sort((a, b) => count.get(b)! - count.get(a)!);
}

/** Config keys whose values differ across the given runs (the ones worth showing). */
export function differingKeys(runs: { config?: Record<string, any> }[]): string[] {
  const keys = new Set<string>();
  for (const r of runs) {
    Object.keys(r.config || {}).forEach(k => keys.add(k));
  }
  return [...keys].filter(k => new Set(runs.map(r => JSON.stringify(r.config?.[k] ?? null))).size > 1).sort();
}
