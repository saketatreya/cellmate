/**
 * Status-bar telemetry & clickable Quota + System Usage popover.
 *
 * Displays concise GPU/RAM, Claude Code rate limits, and Antigravity 5-hour /
 * weekly subscription quota (+ active notebook context) in JupyterLab's status
 * bar. Clicking opens a detailed breakdown with progress bars, reset times,
 * subscription tier, and a 1-click Refresh button.
 */
import { Widget } from '@lumino/widgets';

import { Connection, IHardwareInfo, Msg } from './connection';
import { el } from './util';

export function formatResetTime(raw: unknown): string | null {
  if (raw === null || raw === undefined || raw === '') {
    return null;
  }
  const d =
    typeof raw === 'number'
      ? new Date(raw < 1e12 ? raw * 1000 : raw)
      : typeof raw === 'string'
        ? new Date(raw)
        : null;
  if (!d || Number.isNaN(d.getTime())) {
    return null;
  }
  const diffMs = d.getTime() - Date.now();
  if (diffMs > 0 && diffMs < 24 * 3600 * 1000) {
    const mins = Math.round(diffMs / 60000);
    const rel = mins >= 60 ? `${Math.floor(mins / 60)}h ${mins % 60}m` : `${mins}m`;
    return `resets in ${rel} (${d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })})`;
  }
  if (diffMs > 0 && diffMs < 10 * 24 * 3600 * 1000) {
    return `resets ${d.toLocaleDateString([], { weekday: 'short', month: 'short', day: 'numeric' })}`;
  }
  return `resets ${d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}`;
}

export class UsageItem extends Widget {
  private usage: Record<string, Msg> = {};
  private hw: IHardwareInfo = {};
  private popover: HTMLDivElement | null = null;
  private refreshing = false;
  private onOutsideDown: (e: MouseEvent) => void;
  private onEscapeKey: (e: KeyboardEvent) => void;

  constructor(private conn: Connection) {
    super();
    this.addClass('mate-usage');
    this.node.setAttribute('role', 'button');
    this.node.tabIndex = 0;
    this.node.addEventListener('click', e => {
      e.stopPropagation();
      this.togglePopover();
    });
    this.node.addEventListener('keydown', e => {
      if (e.key === 'Enter' || e.key === ' ') {
        e.preventDefault();
        this.togglePopover();
      }
    });
    this.onOutsideDown = (e: MouseEvent) => {
      const target = e.target as Node | null;
      if (this.popover && target && !this.popover.contains(target) && !this.node.contains(target)) {
        this.closePopover();
      }
    };
    this.onEscapeKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && this.popover) {
        this.closePopover();
      }
    };
  }

  setUsage(usage: Record<string, Msg>, hw: IHardwareInfo = {}): void {
    this.usage = usage;
    this.hw = hw;
    this.refreshing = false;
    const parts: string[] = [];
    const tips: string[] = [];
    let warn = false;

    if (hw.gpus && hw.gpus.length) {
      const g = hw.gpus[0];
      const prefix = hw.gpus.length > 1 ? `${hw.gpus.length}×GPU ` : 'GPU ';
      parts.push(`${prefix}${g.util_pct}% · ${g.vram_used_gb}/${g.vram_total_gb} GB`);
      warn = warn || hw.gpus.some(x => x.vram_pct >= 90);
      for (const x of hw.gpus) {
        tips.push(
          `GPU ${x.index} (${x.name}): ${x.util_pct}% util, ${x.vram_used_gb}/${x.vram_total_gb} GB VRAM (${x.vram_pct}%)`
        );
      }
      if (hw.ram_total_gb) {
        tips.push(`System RAM: ${hw.ram_used_gb}/${hw.ram_total_gb} GB (${hw.ram_pct}%)`);
      }
    } else if (hw.ram_total_gb) {
      parts.push(`RAM ${hw.ram_used_gb}/${hw.ram_total_gb} GB`);
      warn = warn || (hw.ram_pct ?? 0) >= 92;
      tips.push(`System RAM: ${hw.ram_used_gb}/${hw.ram_total_gb} GB (${hw.ram_pct}%)`);
    }

    const c = usage['claude'];
    if (c && typeof c.five_hour === 'number') {
      const five = Math.round(c.five_hour * 100);
      const week = typeof c.seven_day === 'number' ? Math.round(c.seven_day * 100) : null;
      parts.push(`Claude ${five}% 5h${week !== null ? ` · ${week}% wk` : ''}`);
      warn = warn || c.five_hour >= 0.8 || (c.seven_day ?? 0) >= 0.9 || (c.status && c.status !== 'allowed');
      const resets = formatResetTime(c.resets_at);
      tips.push(`Claude Code quota${resets ? ` (${resets})` : ''}`);
    }

    const aq = usage['agy_quota'];
    const ac = usage['agy'];
    const agParts: string[] = [];
    if (aq && typeof aq.five_hour === 'number') {
      agParts.push(`${Math.round(aq.five_hour * 100)}% 5h`);
      warn = warn || aq.five_hour >= 0.8;
    }
    if (aq && typeof aq.weekly === 'number') {
      agParts.push(`${Math.round(aq.weekly * 100)}% wk`);
      warn = warn || aq.weekly >= 0.9;
    }
    if (ac && ac.context_used && ac.context_size) {
      agParts.push(`${Math.round((100 * ac.context_used) / ac.context_size)}% ctx`);
    }
    if (agParts.length) {
      parts.push(`Antigravity ${agParts.join(' · ')}`);
      const resets = aq ? formatResetTime(aq.resets_at) : null;
      tips.push(
        `Antigravity${aq?.tier ? ` (${aq.tier})` : ''} quota${resets ? ` — ${resets}` : ''}`
      );
    }

    tips.push('Click for detailed quota & hardware meters');
    this.node.textContent = '';
    for (const part of parts) {
      this.node.append(el('span', 'mate-usage-seg', part));
    }
    this.node.title = tips.join('\n');
    this.node.classList.toggle('mate-warn', !!warn);

    if (this.popover) {
      this.renderPopover();
    }
  }

  togglePopover(): void {
    if (this.popover) {
      this.closePopover();
    } else {
      this.openPopover();
    }
  }

  openPopover(): void {
    if (!this.popover) {
      const pop = el('div', 'mate-usage-popover');
      pop.setAttribute('data-lm-suppress-shortcuts', '');
      document.body.append(pop);
      this.popover = pop;
      document.addEventListener('mousedown', this.onOutsideDown, true);
      document.addEventListener('keydown', this.onEscapeKey, true);
    }
    this.conn.send({ type: 'usage_refresh' });
    this.renderPopover();
    this.positionPopover();
  }

  closePopover(): void {
    if (!this.popover) {
      return;
    }
    this.popover.remove();
    this.popover = null;
    document.removeEventListener('mousedown', this.onOutsideDown, true);
    document.removeEventListener('keydown', this.onEscapeKey, true);
  }

  override dispose(): void {
    this.closePopover();
    super.dispose();
  }

  private positionPopover(): void {
    if (!this.popover) {
      return;
    }
    const rect = this.node.getBoundingClientRect();
    const bottom = Math.max(28, window.innerHeight - rect.top + 6);
    const left = Math.max(8, Math.min(rect.left, window.innerWidth - 356));
    this.popover.style.bottom = `${bottom}px`;
    this.popover.style.left = `${left}px`;
  }

  private meterRow(label: string, fraction: number, rightText: string, subText?: string): HTMLDivElement {
    const pct = Math.max(0, Math.min(100, Math.round(fraction * 100)));
    const wrap = el('div', 'mate-meter-row');
    const top = el('div', 'mate-meter-hdr');
    top.append(el('span', 'mate-meter-lbl', label), el('span', 'mate-meter-val', rightText));
    const track = el('div', 'mate-meter-track');
    const fill = el('div', 'mate-meter-fill');
    if (pct >= 92) {
      fill.classList.add('mate-danger');
    } else if (pct >= 80) {
      fill.classList.add('mate-warn');
    }
    fill.style.width = `${pct}%`;
    track.append(fill);
    wrap.append(top, track);
    if (subText) {
      wrap.append(el('div', 'mate-meter-sub', subText));
    }
    return wrap;
  }

  private renderPopover(): void {
    const pop = this.popover;
    if (!pop) {
      return;
    }
    pop.textContent = '';

    const hdr = el('div', 'mate-usage-pop-hdr');
    hdr.append(el('span', 'mate-usage-pop-title', 'Quota & System Usage'));
    const actions = el('div', 'mate-usage-pop-actions');
    const refreshBtn = el('button', 'mate-btn', this.refreshing ? 'Refreshing…' : 'Refresh');
    refreshBtn.type = 'button';
    refreshBtn.disabled = this.refreshing;
    refreshBtn.addEventListener('click', () => {
      this.refreshing = true;
      this.renderPopover();
      this.conn.send({ type: 'usage_refresh' });
      window.setTimeout(() => {
        if (this.refreshing) {
          this.refreshing = false;
          if (this.popover) {
            this.renderPopover();
          }
        }
      }, 2500);
    });
    const closeBtn = el('button', 'mate-link', '×');
    closeBtn.type = 'button';
    closeBtn.title = 'Close';
    closeBtn.style.fontSize = '15px';
    closeBtn.addEventListener('click', () => this.closePopover());
    actions.append(refreshBtn, closeBtn);
    hdr.append(actions);
    pop.append(hdr);

    // 1. Antigravity section
    const agSec = el('div', 'mate-usage-pop-sec');
    const agHdr = el('div', 'mate-usage-sec-hdr');
    agHdr.append(el('span', 'mate-usage-sec-title', 'Antigravity'));
    const aq = this.usage['agy_quota'];
    const ac = this.usage['agy'];
    if (aq?.tier) {
      agHdr.append(el('span', 'mate-drawer-badge', String(aq.tier)));
    }
    agSec.append(agHdr);

    if (aq && Array.isArray(aq.groups) && aq.groups.length) {
      for (const g of aq.groups) {
        agSec.append(el('div', 'mate-usage-group-name', String(g.name || 'Models')));
        if (g.five_hour && typeof g.five_hour.used === 'number') {
          const usedPct = Math.round(g.five_hour.used * 100);
          const remPct = Math.round((g.five_hour.remaining ?? 1 - g.five_hour.used) * 100);
          agSec.append(
            this.meterRow(
              '5-hour window',
              g.five_hour.used,
              `${usedPct}% used · ${remPct}% left`,
              formatResetTime(g.five_hour.reset_time) || undefined
            )
          );
        }
        if (g.weekly && typeof g.weekly.used === 'number') {
          const usedPct = Math.round(g.weekly.used * 100);
          const remPct = Math.round((g.weekly.remaining ?? 1 - g.weekly.used) * 100);
          agSec.append(
            this.meterRow(
              'Weekly window',
              g.weekly.used,
              `${usedPct}% used · ${remPct}% left`,
              formatResetTime(g.weekly.reset_time) || undefined
            )
          );
        }
      }
    } else if (!ac?.context_used) {
      const agAvail = this.conn.agents.find(a => a.id === 'agy')?.available;
      agSec.append(
        el(
          'div',
          'mate-drawer-empty',
          agAvail === false
            ? 'Antigravity CLI (agy) not detected on PATH.'
            : 'Click Refresh to query Antigravity account quota.'
        )
      );
    }

    if (ac && ac.context_used && ac.context_size) {
      const frac = ac.context_used / ac.context_size;
      const usedK = Math.round(ac.context_used / 1000);
      const totK = Math.round(ac.context_size / 1000);
      agSec.append(
        this.meterRow(
          'Active notebook context',
          frac,
          `${usedK}k / ${totK}k tok (${Math.round(frac * 100)}%)`
        )
      );
    }
    pop.append(agSec);

    // 2. Claude Code section
    const clSec = el('div', 'mate-usage-pop-sec');
    const clHdr = el('div', 'mate-usage-sec-hdr');
    clHdr.append(el('span', 'mate-usage-sec-title', 'Claude Code'));
    const c = this.usage['claude'];
    if (c?.status) {
      clHdr.append(el('span', 'mate-drawer-badge', String(c.status)));
    }
    clSec.append(clHdr);
    if (c && typeof c.five_hour === 'number') {
      clSec.append(
        this.meterRow(
          '5-hour window',
          c.five_hour,
          `${Math.round(c.five_hour * 100)}% used`,
          formatResetTime(c.resets_at) || undefined
        )
      );
      if (typeof c.seven_day === 'number') {
        clSec.append(
          this.meterRow('7-day window', c.seven_day, `${Math.round(c.seven_day * 100)}% used`)
        );
      }
    } else {
      clSec.append(
        el('div', 'mate-drawer-empty', 'Rate-limit utilization appears after a Claude Code turn.')
      );
    }
    pop.append(clSec);

    // 3. Hardware section
    if ((this.hw.gpus && this.hw.gpus.length) || this.hw.ram_total_gb) {
      const hwSec = el('div', 'mate-usage-pop-sec');
      const hwHdr = el('div', 'mate-usage-sec-hdr');
      hwHdr.append(el('span', 'mate-usage-sec-title', 'Compute & Memory'));
      hwSec.append(hwHdr);
      for (const g of this.hw.gpus || []) {
        hwSec.append(
          this.meterRow(
            `GPU ${g.index} (${g.name})`,
            (g.vram_pct || 0) / 100,
            `${g.vram_used_gb}/${g.vram_total_gb} GB VRAM`,
            `Compute utilization: ${g.util_pct}%`
          )
        );
      }
      if (this.hw.ram_total_gb) {
        hwSec.append(
          this.meterRow(
            'System RAM',
            (this.hw.ram_pct || 0) / 100,
            `${this.hw.ram_used_gb}/${this.hw.ram_total_gb} GB (${this.hw.ram_pct}%)`
          )
        );
      }
      pop.append(hwSec);
    }
  }
}
