/** Small helpers shared by the notebook agent. */
import { Cell, ICellModel } from '@jupyterlab/cells';

export const KEY = 'cellmate';

/** What cellmate keeps in a cell's metadata. */
export interface ICCMeta {
  role?: 'prompt' | 'agent';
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
  note?: boolean;
  warnings?: string[];
  error?: string;
}

/** Python run silently (no history, no cell) to list the kernel's variables. */
export const VARS_CODE = `
def __cc_vars():
    import types
    ns = get_ipython().user_ns
    hidden = {"In", "Out", "exit", "quit", "get_ipython", "open"}
    out = []
    for name, val in list(ns.items()):
        if name.startswith("_") or name in hidden or isinstance(val, (types.ModuleType, type)):
            continue
        if type(val).__name__ == "builtin_function_or_method":
            continue
        try:
            d = type(val).__name__
            shape = getattr(val, "shape", None)
            if shape is not None and not callable(shape):
                d += f" shape={tuple(shape)}"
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
__cc_vars()
del __cc_vars
`;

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
    } else if (o.data?.['image/png']) {
      parts.push('[figure]');
    } else if (o.data?.['text/plain']) {
      const t = o.data['text/plain'];
      parts.push(Array.isArray(t) ? t.join('') : t);
    }
  }
  const s = parts.join('\n').trim();
  return s.length > 3000 ? s.slice(0, 3000) + '\n…' : s;
}

export function slugify(text: string): string {
  // data/sales_2025.csv -> sales 2025
  const plain = text
    .toLowerCase()
    .replace(/[\w./~-]*\/([\w-]+)\.\w+/g, ' $1 ')
    .replace(/([\w-]+)\.(csv|tsv|json|parquet|xlsx?|txt|pkl|npy|npz|h5|nc|zarr)\b/g, ' $1 ')
    .replace(/_/g, ' ');
  const words = (plain.match(/[a-z0-9]+/g) || []).filter(
    w => !STOPWORDS.has(w) && w.length > 1
  );
  return words.slice(0, 4).join('-');
}

