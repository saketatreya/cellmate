/**
 * Plans and predictions: the card an agent shows before expensive or open-ended work
 * (propose_plan), and the verdict it records once results are in (resolve_prediction).
 * Both are kept in the request cell's metadata (`cellmate.plan`).
 */
import { el } from './util';

export interface IPlan {
  goal?: string;
  steps: string[];
  estimate?: string;
  prediction: string;
  /** approved: the researcher said Go; changed: they asked for a different plan. */
  status: 'approved' | 'changed';
  feedback?: string;
  verdict?: { outcome: 'held' | 'failed' | 'inconclusive'; evidence: string };
}

export const VERDICT_LABEL: Record<string, string> = {
  held: 'Prediction held',
  failed: 'Prediction failed',
  inconclusive: 'Inconclusive'
};

/** Steps, estimate, prediction and (if resolved) the verdict. */
export function planBody(p: IPlan, title?: string): HTMLElement {
  const box = el('div', 'mate-plan-body');
  if (title || p.goal) {
    box.append(el('div', 'mate-plan-title', [title, p.goal].filter(Boolean).join(': ')));
  }
  const ol = el('ol', 'mate-plan-steps');
  for (const s of p.steps) {
    ol.append(el('li', '', s));
  }
  box.append(ol);
  const row = (label: string, text: string, cls = '') => {
    const r = el('div', `mate-plan-row ${cls}`.trim());
    r.append(el('span', 'mate-plan-label', label), el('span', '', text));
    box.append(r);
  };
  if (p.estimate) {
    row('Estimate', p.estimate);
  }
  row('Prediction', p.prediction, 'mate-plan-prediction');
  if (p.verdict) {
    row(VERDICT_LABEL[p.verdict.outcome] || p.verdict.outcome, p.verdict.evidence, `mate-verdict-${p.verdict.outcome}`);
  }
  return box;
}

/** The one-line summary under an approved plan's request, which expands to the full plan. */
export function planSummary(p: IPlan, expanded: boolean, toggle: () => void): HTMLElement {
  const wrap = el('div', 'mate-plan');
  const line = el('button', 'mate-plan-line');
  line.type = 'button';
  line.title = expanded ? 'Hide the plan' : 'Show the plan';
  const pred = p.prediction.length > 90 ? p.prediction.slice(0, 89) + '…' : p.prediction;
  line.append(el('span', 'mate-plan-label', `Plan · ${p.steps.length} step${p.steps.length === 1 ? '' : 's'}`));
  line.append(el('span', 'mate-plan-pred', `Predicts: ${pred}`));
  const badge = p.verdict
    ? el('span', `mate-verdict mate-verdict-${p.verdict.outcome}`, VERDICT_LABEL[p.verdict.outcome])
    : el('span', 'mate-verdict mate-verdict-open', 'Not resolved yet');
  line.append(badge);
  line.addEventListener('click', e => {
    e.stopPropagation();
    toggle();
  });
  wrap.append(line);
  if (expanded) {
    wrap.append(planBody(p));
  }
  return wrap;
}
