/**
 * Deep live variable inspection (tensors, NumPy arrays, DataFrames, nn.Modules,
 * Python collections), inline SVG histogram sparklines, and ~450ms dwell hover
 * cards over variable tokens in code editors and Markdown notes.
 */
import { el } from './util.js';

export interface IVarStats {
  min: number;
  max: number;
  mean: number;
  std: number;
  p5?: number;
  p50?: number;
  p95?: number;
}

export interface IVarDataFramePreview {
  total_rows: number;
  total_cols: number;
  cols: { name: string; dtype: string; nulls: number }[];
  rows: string[][];
}

export interface IVarModuleInfo {
  params: string;
  trainable: string;
  device: string;
  mode: string;
  children: string[];
}

export interface IVarInspection {
  name: string;
  type: string;
  shape?: string;
  dtype?: string;
  device?: string;
  grad?: boolean;
  mem?: string;
  nan_count?: number;
  inf_count?: number;
  stats?: IVarStats;
  hist?: number[];
  df?: IVarDataFramePreview;
  module?: IVarModuleInfo;
  repr?: string;
}

/** Build zero-import silent kernel inspection snippet for one variable name. */
export function buildInspectVarCode(varName: string): string {
  const safeName = JSON.stringify(varName);
  return `
def __cc_inspect_one(_n):
    import json, math, sys
    ns = get_ipython().user_ns
    if _n not in ns:
        return
    v = ns[_n]
    info = {"name": _n, "type": type(v).__name__}
    def _fmt_bytes(b):
        if not isinstance(b, (int, float)) or b < 0:
            return None
        if b < 1024:
            return f"{int(b)} B"
        if b < 1024 ** 2:
            return f"{b / 1024:.1f} KB"
        if b < 1024 ** 3:
            return f"{b / (1024 ** 2):.1f} MB"
        return f"{b / (1024 ** 3):.2f} GB"
    torch = sys.modules.get("torch")
    np = sys.modules.get("numpy")
    pd = sys.modules.get("pandas")
    try:
        if torch is not None and isinstance(v, getattr(getattr(torch, "nn", None), "Module", ())):
            tot = sum(p.numel() for p in v.parameters())
            trn = sum(p.numel() for p in v.parameters() if getattr(p, "requires_grad", False))
            dev = next((str(p.device) for p in v.parameters()), "cpu")
            kids = [f"{k}: {type(m).__name__}" for k, m in list(v.named_children())[:6]]
            info["module"] = {
                "params": f"{tot / 1e6:.2f}M" if tot >= 1e5 else f"{tot:,}",
                "trainable": f"{trn / 1e6:.2f}M" if trn >= 1e5 else f"{trn:,}",
                "device": dev,
                "mode": "train" if getattr(v, "training", True) else "eval",
                "children": kids,
            }
            print("__CC_INSPECT__:" + json.dumps(info))
            return
        if pd is not None and isinstance(v, pd.DataFrame):
            r, c = v.shape
            info["shape"] = f"({r}, {c})"
            try:
                info["mem"] = _fmt_bytes(int(v.memory_usage(deep=False).sum()))
            except Exception:
                pass
            cols = []
            for col in list(v.columns)[:10]:
                s = v[col]
                cols.append({"name": str(col), "dtype": str(s.dtype), "nulls": int(s.isna().sum())})
            head_df = v.iloc[:3, :min(6, c)]
            rows = [[str(x)[:28] for x in row] for row in head_df.values.tolist()]
            info["df"] = {"total_rows": int(r), "total_cols": int(c), "cols": cols, "rows": rows}
            print("__CC_INSPECT__:" + json.dumps(info))
            return
        shape = getattr(v, "shape", None)
        if shape is not None and not callable(shape):
            info["shape"] = str(tuple(int(x) for x in shape))
            dt = getattr(v, "dtype", None)
            if dt is not None:
                info["dtype"] = str(dt)
            dev = getattr(v, "device", None)
            if dev is not None:
                info["device"] = str(dev)
            if getattr(v, "requires_grad", False) is True:
                info["grad"] = True
            if torch is not None and hasattr(torch, "is_tensor") and torch.is_tensor(v):
                info["mem"] = _fmt_bytes(int(v.element_size() * v.numel()))
                cnt = int(v.numel())
                if 0 < cnt <= 2_000_000 and (v.is_floating_point() or not v.is_complex()):
                    t = v.detach()
                    if cnt > 100_000:
                        t = t.reshape(-1)[:: max(1, cnt // 100_000)]
                    tf = t.float().cpu()
                    nans = int(torch.isnan(tf).sum().item())
                    infs = int(torch.isinf(tf).sum().item())
                    info["nan_count"] = nans
                    info["inf_count"] = infs
                    fin = tf[torch.isfinite(tf)]
                    if fin.numel() > 0:
                        mn = float(fin.min().item())
                        mx = float(fin.max().item())
                        info["stats"] = {
                            "min": round(mn, 5),
                            "max": round(mx, 5),
                            "mean": round(float(fin.mean().item()), 5),
                            "std": round(float(fin.std().item()) if fin.numel() > 1 else 0.0, 5),
                            "p50": round(float(fin.median().item()), 5),
                        }
                        if fin.numel() >= 4 and mx > mn:
                            h = torch.histc(fin, bins=16, min=mn, max=mx)
                            info["hist"] = [int(x) for x in h.tolist()]
                print("__CC_INSPECT__:" + json.dumps(info))
                return
            if np is not None and isinstance(v, np.ndarray):
                info["mem"] = _fmt_bytes(int(v.nbytes))
                cnt = int(v.size)
                if 0 < cnt <= 2_000_000 and np.issubdtype(v.dtype, np.number) and not np.issubdtype(v.dtype, np.complexfloating):
                    flat = v.reshape(-1)
                    if cnt > 100_000:
                        flat = flat[:: max(1, cnt // 100_000)]
                    arr = flat.astype("float64", copy=False)
                    info["nan_count"] = int(np.isnan(arr).sum())
                    info["inf_count"] = int(np.isinf(arr).sum())
                    fin = arr[np.isfinite(arr)]
                    if fin.size > 0:
                        p5, p50, p95 = np.percentile(fin, [5, 50, 95])
                        info["stats"] = {
                            "min": round(float(fin.min()), 5),
                            "max": round(float(fin.max()), 5),
                            "mean": round(float(fin.mean()), 5),
                            "std": round(float(fin.std()), 5),
                            "p5": round(float(p5), 5),
                            "p50": round(float(p50), 5),
                            "p95": round(float(p95), 5),
                        }
                        if fin.size >= 4 and float(fin.max()) > float(fin.min()):
                            counts, _ = np.histogram(fin, bins=16)
                            info["hist"] = [int(x) for x in counts.tolist()]
                print("__CC_INSPECT__:" + json.dumps(info))
                return
        if isinstance(v, (list, tuple, set, dict, str)):
            info["shape"] = f"len={len(v)}"
        info["repr"] = repr(v)[:240]
    except Exception as e:
        info["repr"] = f"<inspect error: {e}>"
    print("__CC_INSPECT__:" + json.dumps(info))
try:
    __cc_inspect_one(${safeName})
finally:
    globals().pop("__cc_inspect_one", None)
`;
}

export function parseInspectOutput(raw: string): IVarInspection | null {
  for (const line of (raw || '').split('\n')) {
    const idx = line.indexOf('__CC_INSPECT__:');
    if (idx >= 0) {
      try {
        return JSON.parse(line.slice(idx + '__CC_INSPECT__:'.length).trim()) as IVarInspection;
      } catch {
        return null;
      }
    }
  }
  return null;
}

export function renderSparklineSvg(hist: number[], width = 160, height = 28): SVGSVGElement {
  const ns = 'http://www.w3.org/2000/svg';
  const svg = document.createElementNS(ns, 'svg');
  svg.setAttribute('viewBox', `0 0 ${width} ${height}`);
  svg.setAttribute('width', String(width));
  svg.setAttribute('height', String(height));
  svg.classList.add('mate-var-spark');
  const max = Math.max(1, ...hist);
  const n = Math.max(1, hist.length);
  const gap = 1.5;
  const barW = Math.max(2, (width - gap * (n - 1)) / n);
  hist.forEach((val, idx) => {
    const h = val > 0 ? Math.max(2, Math.round((val / max) * (height - 2))) : 1;
    const rect = document.createElementNS(ns, 'rect');
    rect.setAttribute('x', String(idx * (barW + gap)));
    rect.setAttribute('y', String(height - h));
    rect.setAttribute('width', String(barW));
    rect.setAttribute('height', String(h));
    rect.setAttribute('rx', '1');
    svg.appendChild(rect);
  });
  return svg;
}

export function renderVarDetailCard(
  info: IVarInspection,
  actions?: { onMention?: () => void; onChat?: () => void }
): HTMLDivElement {
  const card = el('div', 'mate-var-detail');

  const hdr = el('div', 'mate-var-hdr');
  hdr.append(el('span', 'mate-var-name', info.name), el('span', 'mate-var-type', info.type));
  if (info.shape) {
    hdr.append(el('span', 'mate-var-meta', info.shape));
  }
  if (info.dtype) {
    hdr.append(el('span', 'mate-var-meta', info.dtype));
  }
  if (info.device && info.device !== 'cpu') {
    hdr.append(el('span', 'mate-var-badge', info.device));
  }
  if (info.grad) {
    hdr.append(el('span', 'mate-var-badge', 'grad'));
  }
  if (info.mem) {
    hdr.append(el('span', 'mate-var-meta', info.mem));
  }
  card.append(hdr);

  if ((info.nan_count && info.nan_count > 0) || (info.inf_count && info.inf_count > 0)) {
    const flags: string[] = [];
    if (info.nan_count) {
      flags.push(`${info.nan_count} NaN`);
    }
    if (info.inf_count) {
      flags.push(`${info.inf_count} Inf`);
    }
    card.append(el('div', 'mate-var-alert', `⚠ Contains ${flags.join(' · ')}`));
  }

  if (info.stats) {
    const s = info.stats;
    const grid = el('div', 'mate-var-stats');
    const items: [string, number | undefined][] = [
      ['min', s.min],
      ['mean', s.mean],
      ['std', s.std],
      ['p50', s.p50],
      ['max', s.max]
    ];
    for (const [k, v] of items) {
      if (typeof v === 'number') {
        const cell = el('span', 'mate-var-stat');
        cell.append(el('span', 'mate-var-stat-k', `${k} `), el('span', 'mate-var-stat-v', String(v)));
        grid.append(cell);
      }
    }
    card.append(grid);
  }

  if (info.hist && info.hist.length >= 2) {
    card.append(renderSparklineSvg(info.hist));
  }

  if (info.module) {
    const m = info.module;
    card.append(
      el('div', 'mate-var-sub', `${m.params} params (${m.trainable} trainable) · ${m.device} · ${m.mode}`)
    );
    if (m.children.length) {
      card.append(el('pre', 'mate-var-repr', m.children.join('\n')));
    }
  }

  if (info.df) {
    const colsSummary = info.df.cols
      .slice(0, 6)
      .map(c => `${c.name}:${c.dtype}${c.nulls ? ` (${c.nulls} null)` : ''}`)
      .join(', ');
    card.append(el('div', 'mate-var-sub', colsSummary));
    if (info.df.rows.length) {
      const tbl = document.createElement('table');
      tbl.className = 'mate-var-table';
      const thead = document.createElement('thead');
      const hr = document.createElement('tr');
      for (const c of info.df.cols.slice(0, 6)) {
        hr.append(el('th', '', c.name));
      }
      thead.append(hr);
      tbl.append(thead);
      const tbody = document.createElement('tbody');
      for (const r of info.df.rows) {
        const tr = document.createElement('tr');
        for (const val of r) {
          tr.append(el('td', '', val));
        }
        tbody.append(tr);
      }
      tbl.append(tbody);
      card.append(tbl);
    }
  }

  if (info.repr) {
    card.append(el('pre', 'mate-var-repr', info.repr));
  }

  if (actions && (actions.onMention || actions.onChat)) {
    const row = el('div', 'mate-var-actions');
    if (actions.onMention) {
      const mBtn = el('button', 'mate-link mate-link-strong', `@${info.name}`);
      mBtn.type = 'button';
      mBtn.title = 'Insert @mention into the notebook ask line';
      mBtn.addEventListener('click', actions.onMention);
      row.append(mBtn);
    }
    if (actions.onChat) {
      const cBtn = el('button', 'mate-link', 'Ask in Chat');
      cBtn.type = 'button';
      cBtn.addEventListener('click', actions.onChat);
      row.append(cBtn);
    }
    card.append(row);
  }

  return card;
}

const IDENT_RE = /^[A-Za-z_]\w*$/;

export interface IHoverHost {
  knownVarNames: () => Set<string>;
  inspectVar: (name: string) => Promise<IVarInspection | null>;
  mentionInNotebook: (name: string) => void;
  askInChat: (name: string) => void;
}

export class VariableHoverController {
  private popup: HTMLDivElement | null = null;
  private dwellTimer: number | null = null;
  private hideTimer: number | null = null;
  private pendingToken = '';
  private onMove: (e: MouseEvent) => void;
  private onDown: (e: MouseEvent) => void;
  private onKey: () => void;

  constructor(private root: HTMLElement, private host: IHoverHost) {
    this.onMove = (e: MouseEvent) => this.handleMove(e);
    this.onDown = (e: MouseEvent) => {
      if (this.popup && e.target instanceof Node && this.popup.contains(e.target)) {
        return;
      }
      this.clearTimers();
      this.hide();
    };
    this.onKey = () => {
      this.clearTimers();
      this.hide();
    };
    this.root.addEventListener('mousemove', this.onMove);
    document.addEventListener('mousedown', this.onDown, true);
    document.addEventListener('keydown', this.onKey, true);
  }

  dispose(): void {
    this.clearTimers();
    this.hide();
    this.root.removeEventListener('mousemove', this.onMove);
    document.removeEventListener('mousedown', this.onDown, true);
    document.removeEventListener('keydown', this.onKey, true);
  }

  private clearTimers(): void {
    if (this.dwellTimer !== null) {
      window.clearTimeout(this.dwellTimer);
      this.dwellTimer = null;
    }
    if (this.hideTimer !== null) {
      window.clearTimeout(this.hideTimer);
      this.hideTimer = null;
    }
  }

  private extractHoveredIdentifier(target: HTMLElement, clientX: number, clientY: number): { name: string; rect: DOMRect } | null {
    // 1. CodeMirror token spans or inline Markdown <code> tags
    const codeSpan = target.closest('.cm-line span, .jp-RenderedMarkdown code, .jp-MarkdownOutput code') as HTMLElement | null;
    if (codeSpan) {
      const raw = (codeSpan.textContent || '').trim().replace(/^@/, '');
      if (IDENT_RE.test(raw)) {
        return { name: raw, rect: codeSpan.getBoundingClientRect() };
      }
    }
    // 2. Fallback via caretPositionFromPoint / caretRangeFromPoint inside .cm-line
    if (target.closest('.cm-line')) {
      const docAny = document as any;
      let node: Node | null = null;
      let offset = 0;
      if (typeof docAny.caretPositionFromPoint === 'function') {
        const pos = docAny.caretPositionFromPoint(clientX, clientY);
        node = pos?.offsetNode ?? null;
        offset = pos?.offset ?? 0;
      } else if (typeof document.caretRangeFromPoint === 'function') {
        const r = document.caretRangeFromPoint(clientX, clientY);
        node = r?.startContainer ?? null;
        offset = r?.startOffset ?? 0;
      }
      if (node && node.nodeType === Node.TEXT_NODE) {
        const txt = node.textContent || '';
        let s = offset;
        let e = offset;
        while (s > 0 && /\w/.test(txt[s - 1])) {
          s--;
        }
        while (e < txt.length && /\w/.test(txt[e])) {
          e++;
        }
        const word = txt.slice(s, e);
        if (IDENT_RE.test(word)) {
          const range = document.createRange();
          range.setStart(node, s);
          range.setEnd(node, e);
          return { name: word, rect: range.getBoundingClientRect() };
        }
      }
    }
    return null;
  }

  private handleMove(e: MouseEvent): void {
    const target = e.target as HTMLElement | null;
    if (!target) {
      return;
    }
    if (this.popup && this.popup.contains(target)) {
      if (this.hideTimer !== null) {
        window.clearTimeout(this.hideTimer);
        this.hideTimer = null;
      }
      return;
    }
    const known = this.host.knownVarNames();
    if (!known.size) {
      return;
    }
    const hit = this.extractHoveredIdentifier(target, e.clientX, e.clientY);
    if (!hit || !known.has(hit.name)) {
      this.pendingToken = '';
      if (this.dwellTimer !== null) {
        window.clearTimeout(this.dwellTimer);
        this.dwellTimer = null;
      }
      if (this.popup && this.hideTimer === null) {
        this.hideTimer = window.setTimeout(() => this.hide(), 220);
      }
      return;
    }
    if (this.hideTimer !== null) {
      window.clearTimeout(this.hideTimer);
      this.hideTimer = null;
    }
    if (hit.name === this.pendingToken) {
      return;
    }
    this.pendingToken = hit.name;
    if (this.dwellTimer !== null) {
      window.clearTimeout(this.dwellTimer);
    }
    this.dwellTimer = window.setTimeout(() => {
      this.dwellTimer = null;
      void this.showFor(hit.name, hit.rect);
    }, 450);
  }

  private async showFor(name: string, rect: DOMRect): Promise<void> {
    if (this.pendingToken !== name) {
      return;
    }
    const info = await this.host.inspectVar(name);
    if (!info || this.pendingToken !== name) {
      return;
    }
    this.hide();
    const pop = el('div', 'mate-var-hover-card');
    pop.setAttribute('data-lm-suppress-shortcuts', '');
    pop.addEventListener('mouseenter', () => {
      if (this.hideTimer !== null) {
        window.clearTimeout(this.hideTimer);
        this.hideTimer = null;
      }
    });
    pop.addEventListener('mouseleave', () => {
      this.pendingToken = '';
      this.hideTimer = window.setTimeout(() => this.hide(), 180);
    });
    pop.append(
      renderVarDetailCard(info, {
        onMention: () => {
          this.hide();
          this.host.mentionInNotebook(name);
        },
        onChat: () => {
          this.hide();
          this.host.askInChat(name);
        }
      })
    );
    document.body.append(pop);
    this.popup = pop;

    const cardH = pop.offsetHeight || 160;
    const cardW = pop.offsetWidth || 280;
    const above = rect.top - cardH - 8;
    const top = above >= 8 ? above : Math.min(window.innerHeight - cardH - 8, rect.bottom + 6);
    const left = Math.max(8, Math.min(rect.left, window.innerWidth - cardW - 12));
    pop.style.top = `${top}px`;
    pop.style.left = `${left}px`;
  }

  private hide(): void {
    if (this.popup) {
      this.popup.remove();
      this.popup = null;
    }
  }
}
