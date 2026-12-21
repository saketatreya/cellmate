/**
 * Visual A/B Figure Comparator for Pinned Plots:
 *  - Swipe (split-curtain slider)
 *  - Blend (opacity cross-fade slider)
 *  - Diff (pixel-level difference heatmap + % changed pixels)
 *  - Full-resolution Expand lightbox + 1-click "Ask about A vs B"
 */
import { IPinnedItem, el } from './util.js';

export type CompareMode = 'swipe' | 'blend' | 'diff';

export interface IComparatorOpts {
  expanded?: boolean;
  initialA?: string;
  initialB?: string;
  initialMode?: CompareMode;
  onExpand?: (pinAId: string, pinBId: string, mode: CompareMode) => void;
  onAskCompare?: (pinA: IPinnedItem, pinB: IPinnedItem, where: 'notebook' | 'chat') => void;
}

function pinSrc(pin: IPinnedItem): string {
  if (pin.kind === 'svg') {
    return `data:image/svg+xml;utf8,${encodeURIComponent(pin.content)}`;
  }
  return `data:${pin.mime};base64,${pin.content}`;
}

export function visualPins(pins: IPinnedItem[]): IPinnedItem[] {
  return pins.filter(p => p.kind === 'image' || p.kind === 'svg');
}

export function renderFigureComparator(allPins: IPinnedItem[], opts: IComparatorOpts = {}): HTMLDivElement | null {
  const pins = visualPins(allPins);
  if (pins.length < 2) {
    return null;
  }

  let idA = opts.initialA && pins.some(p => p.id === opts.initialA) ? opts.initialA : pins[pins.length - 2].id;
  let idB = opts.initialB && pins.some(p => p.id === opts.initialB) ? opts.initialB : pins[pins.length - 1].id;
  if (idA === idB && pins.length >= 2) {
    idB = pins.find(p => p.id !== idA)!.id;
  }
  let mode: CompareMode = opts.initialMode || 'swipe';
  let sliderVal = 50;

  const root = el('div', 'mate-ab-box' + (opts.expanded ? ' mate-ab-expanded' : ''));

  // Selector row: A vs B + Swap
  const selRow = el('div', 'mate-ab-selectors');
  const selA = document.createElement('select');
  selA.className = 'mate-ab-select';
  selA.title = 'Baseline figure (A)';
  const selB = document.createElement('select');
  selB.className = 'mate-ab-select';
  selB.title = 'Comparison figure (B)';

  for (const p of pins) {
    const oA = document.createElement('option');
    oA.value = p.id;
    oA.textContent = `A: ${p.label}`;
    selA.append(oA);

    const oB = document.createElement('option');
    oB.value = p.id;
    oB.textContent = `B: ${p.label}`;
    selB.append(oB);
  }
  selA.value = idA;
  selB.value = idB;

  const swapBtn = el('button', 'mate-btn', 'A↔B');
  swapBtn.type = 'button';
  swapBtn.title = 'Swap Figure A and Figure B';

  selRow.append(selA, swapBtn, selB);

  // Mode bar: Swipe / Blend / Diff + Expand
  const modeRow = el('div', 'mate-ab-modes');
  const modeGroup = el('div', 'mate-ab-seg');
  const modeBtns: Record<CompareMode, HTMLButtonElement> = {
    swipe: el('button', 'mate-ab-mode-btn', 'Swipe'),
    blend: el('button', 'mate-ab-mode-btn', 'Blend'),
    diff: el('button', 'mate-ab-mode-btn', 'Diff')
  };
  (Object.keys(modeBtns) as CompareMode[]).forEach(m => {
    modeBtns[m].type = 'button';
    modeBtns[m].addEventListener('click', () => {
      mode = m;
      renderStage();
    });
    modeGroup.append(modeBtns[m]);
  });
  modeRow.append(modeGroup);

  if (!opts.expanded && opts.onExpand) {
    const expBtn = el('button', 'mate-link mate-link-strong', 'Expand');
    expBtn.type = 'button';
    expBtn.title = 'Open full-resolution A/B figure comparator';
    expBtn.addEventListener('click', () => opts.onExpand?.(idA, idB, mode));
    modeRow.append(expBtn);
  }

  // Stage container + slider + footer actions
  const stage = el('div', 'mate-ab-stage');
  const sliderRow = el('div', 'mate-ab-slider-row');
  const sliderLbl = el('span', 'mate-ab-slider-lbl', 'Split 50%');
  const slider = document.createElement('input');
  slider.type = 'range';
  slider.min = '0';
  slider.max = '100';
  slider.value = String(sliderVal);
  slider.className = 'mate-ab-slider';
  sliderRow.append(sliderLbl, slider);

  const footRow = el('div', 'mate-ab-foot');
  const diffStat = el('span', 'mate-ab-stat', '');
  footRow.append(diffStat);
  if (opts.onAskCompare) {
    const askNb = el('button', 'mate-link mate-link-strong', 'Compare inline');
    askNb.type = 'button';
    askNb.addEventListener('click', () => {
      const pA = pins.find(p => p.id === idA);
      const pB = pins.find(p => p.id === idB);
      if (pA && pB) {
        opts.onAskCompare?.(pA, pB, 'notebook');
      }
    });
    const askChat = el('button', 'mate-link', 'Compare in Chat');
    askChat.type = 'button';
    askChat.addEventListener('click', () => {
      const pA = pins.find(p => p.id === idA);
      const pB = pins.find(p => p.id === idB);
      if (pA && pB) {
        opts.onAskCompare?.(pA, pB, 'chat');
      }
    });
    footRow.append(askNb, askChat);
  }

  let imgBRef: HTMLImageElement | null = null;
  let dividerRef: HTMLDivElement | null = null;

  const applySlider = () => {
    if (mode === 'swipe') {
      sliderLbl.textContent = `Curtain ${sliderVal}%`;
      if (imgBRef) {
        imgBRef.style.clipPath = `inset(0 0 0 ${sliderVal}%)`;
        imgBRef.style.opacity = '1';
      }
      if (dividerRef) {
        dividerRef.style.left = `${sliderVal}%`;
      }
    } else if (mode === 'blend') {
      sliderLbl.textContent = `B opacity ${sliderVal}%`;
      if (imgBRef) {
        imgBRef.style.clipPath = 'none';
        imgBRef.style.opacity = String(sliderVal / 100);
      }
    }
  };

  slider.addEventListener('input', () => {
    sliderVal = Number(slider.value);
    applySlider();
  });

  const renderDiffCanvas = (pA: IPinnedItem, pB: IPinnedItem) => {
    const canvas = document.createElement('canvas');
    canvas.className = 'mate-ab-canvas';
    stage.append(canvas);
    diffStat.textContent = 'Computing pixel diff…';

    const im1 = new Image();
    const im2 = new Image();
    let loaded = 0;
    const onReady = () => {
      loaded++;
      if (loaded < 2) {
        return;
      }
      const w = Math.max(1, Math.min(1200, Math.max(im1.naturalWidth || 400, im2.naturalWidth || 400)));
      const h = Math.max(1, Math.min(900, Math.max(im1.naturalHeight || 300, im2.naturalHeight || 300)));
      canvas.width = w;
      canvas.height = h;

      const c1 = document.createElement('canvas');
      c1.width = w;
      c1.height = h;
      const c2 = document.createElement('canvas');
      c2.width = w;
      c2.height = h;
      const g1 = c1.getContext('2d');
      const g2 = c2.getContext('2d');
      const out = canvas.getContext('2d');
      if (!g1 || !g2 || !out) {
        diffStat.textContent = '';
        return;
      }
      g1.drawImage(im1, 0, 0, w, h);
      g2.drawImage(im2, 0, 0, w, h);
      const d1 = g1.getImageData(0, 0, w, h).data;
      const d2 = g2.getImageData(0, 0, w, h).data;
      const dest = out.createImageData(w, h);
      const dd = dest.data;
      let changed = 0;
      const totalPx = w * h;

      for (let i = 0; i < d1.length; i += 4) {
        const dr = Math.abs(d1[i] - d2[i]);
        const dg = Math.abs(d1[i + 1] - d2[i + 1]);
        const db = Math.abs(d1[i + 2] - d2[i + 2]);
        const delta = Math.max(dr, dg, db);
        if (delta > 12) {
          changed++;
          const amp = Math.min(1, delta / 120);
          // Highlight differences in vivid amber/crimson over dimmed base image
          dd[i] = Math.round(235 * amp + d2[i] * 0.15);
          dd[i + 1] = Math.round(85 * amp + d2[i + 1] * 0.15);
          dd[i + 2] = Math.round(30 * (1 - amp) + d2[i + 2] * 0.15);
          dd[i + 3] = 255;
        } else {
          // Unchanged regions rendered faded grayscale so axes/labels remain legible
          const gray = Math.round((d1[i] + d1[i + 1] + d1[i + 2]) / 3);
          const muted = Math.round(245 - (255 - gray) * 0.22);
          dd[i] = muted;
          dd[i + 1] = muted;
          dd[i + 2] = muted;
          dd[i + 3] = 255;
        }
      }
      out.putImageData(dest, 0, 0);
      const pct = ((100 * changed) / totalPx).toFixed(1);
      diffStat.textContent = `${pct}% pixels differ`;
    };
    im1.onload = onReady;
    im2.onload = onReady;
    im1.src = pinSrc(pA);
    im2.src = pinSrc(pB);
  };

  const renderStage = () => {
    (Object.keys(modeBtns) as CompareMode[]).forEach(m => {
      modeBtns[m].classList.toggle('mate-active', m === mode);
    });
    stage.textContent = '';
    imgBRef = null;
    dividerRef = null;
    diffStat.textContent = '';

    const pA = pins.find(p => p.id === idA) || pins[0];
    const pB = pins.find(p => p.id === idB) || pins[1];
    sliderRow.hidden = mode === 'diff';

    if (mode === 'diff') {
      renderDiffCanvas(pA, pB);
      return;
    }

    const imA = document.createElement('img');
    imA.className = 'mate-ab-img mate-ab-img-a';
    imA.src = pinSrc(pA);
    imA.alt = pA.label;

    const imB = document.createElement('img');
    imB.className = 'mate-ab-img mate-ab-img-b';
    imB.src = pinSrc(pB);
    imB.alt = pB.label;
    imgBRef = imB;

    stage.append(imA, imB);
    if (mode === 'swipe') {
      const div = el('div', 'mate-ab-divider');
      dividerRef = div;
      stage.append(div);
    }
    applySlider();
  };

  selA.addEventListener('change', () => {
    idA = selA.value;
    renderStage();
  });
  selB.addEventListener('change', () => {
    idB = selB.value;
    renderStage();
  });
  swapBtn.addEventListener('click', () => {
    const tmp = idA;
    idA = idB;
    idB = tmp;
    selA.value = idA;
    selB.value = idB;
    renderStage();
  });

  root.append(selRow, modeRow, stage, sliderRow, footRow);
  renderStage();
  return root;
}

export function openComparatorLightbox(
  pins: IPinnedItem[],
  opts: {
    initialA?: string;
    initialB?: string;
    initialMode?: CompareMode;
    onAskCompare?: (pinA: IPinnedItem, pinB: IPinnedItem, where: 'notebook' | 'chat') => void;
  }
): void {
  const backdrop = el('div', 'mate-lightbox-backdrop');
  backdrop.setAttribute('data-lm-suppress-shortcuts', '');
  const modal = el('div', 'mate-lightbox-modal');
  const hdr = el('div', 'mate-lightbox-hdr');
  hdr.append(el('span', 'mate-lightbox-title', 'Pinned Figure Comparator (A vs B)'));
  const closeBtn = el('button', 'mate-btn', 'Close (Esc)');
  closeBtn.type = 'button';
  hdr.append(closeBtn);

  const close = () => {
    document.removeEventListener('keydown', onKey, true);
    backdrop.remove();
  };
  const onKey = (e: KeyboardEvent) => {
    if (e.key === 'Escape') {
      e.preventDefault();
      close();
    }
  };
  closeBtn.addEventListener('click', close);
  backdrop.addEventListener('click', e => {
    if (e.target === backdrop) {
      close();
    }
  });
  document.addEventListener('keydown', onKey, true);

  const body = renderFigureComparator(pins, {
    expanded: true,
    initialA: opts.initialA,
    initialB: opts.initialB,
    initialMode: opts.initialMode,
    onAskCompare: opts.onAskCompare
      ? (a, b, where) => {
          close();
          opts.onAskCompare?.(a, b, where);
        }
      : undefined
  });
  if (!body) {
    return;
  }
  modal.append(hdr, body);
  backdrop.append(modal);
  document.body.append(backdrop);
}
