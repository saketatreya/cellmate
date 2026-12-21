/**
 * The agent and model menu behind the ask line's chip: a native JupyterLab
 * menu, filled from what each agent's CLI says it offers.
 */
import { MenuSvg } from '@jupyterlab/ui-components';
import { CommandRegistry } from '@lumino/commands';

import { IAgentInfo, IChoice } from './catalog';

export interface IMenuOptions {
  agents: IAgentInfo[];
  current: IChoice;
  /** The last model and effort used with each agent in this notebook. */
  remembered: Record<string, { model: string; effort: string }>;
  pick(c: IChoice): void;
  /** Called for agents whose models aren't known yet (so they can be started). */
  needModels(agent: string): void;
  /** True when this notebook has an active conversation that can be reset. */
  hasSession?: boolean;
  /** Start a fresh conversation in this notebook. */
  reset?(): void;
}

export function openModelMenu(anchor: HTMLElement, o: IMenuOptions): void {
  const commands = new CommandRegistry();
  const menus: MenuSvg[] = [];
  const menu = (title = ''): MenuSvg => {
    const m = new MenuSvg({ commands });
    m.addClass('mate-menu');
    m.title.label = title;
    menus.push(m);
    return m;
  };
  const choiceFor = (agent: string) =>
    o.current.agent === agent ? o.current : { agent, ...(o.remembered[agent] ?? { model: '', effort: '' }) };

  commands.addCommand('header', {
    label: args => String(args.label),
    className: 'mate-menu-header',
    isEnabled: () => false,
    execute: () => undefined
  });
  commands.addCommand('note', {
    label: args => String(args.label),
    className: 'mate-menu-note',
    isEnabled: () => false,
    execute: () => undefined
  });
  commands.addCommand('model', {
    label: args => String(args.label),
    caption: args => String(args.caption || ''),
    isToggled: args => {
      if (o.current.agent !== args.agent) {
        return false;
      }
      const a = o.agents.find(x => x.id === args.agent);
      return (o.current.model || a?.default?.model || '') === args.model;
    },
    execute: args => {
      const agent = String(args.agent);
      const model = String(args.model);
      const prev = choiceFor(agent);
      const a = o.agents.find(x => x.id === agent);
      const m = a?.models.find(x => x.id === model);
      // keep the effort if the new model has it
      const effort = prev.effort && m?.efforts.includes(prev.effort) ? prev.effort : '';
      o.pick({ agent, model, effort });
    }
  });
  commands.addCommand('effort', {
    label: args => String(args.label),
    isToggled: args => o.current.agent === args.agent && o.current.effort === args.effort,
    execute: args => {
      const c = choiceFor(String(args.agent));
      o.pick({ agent: c.agent, model: c.model, effort: String(args.effort) });
    }
  });
  commands.addCommand('reset', {
    label: 'New conversation',
    caption: 'Start fresh in this notebook (keeps cells and kernel state)',
    isEnabled: () => !!o.hasSession,
    execute: () => o.reset?.()
  });

  const root = menu();
  o.agents.forEach((a, i) => {
    if (i > 0) {
      root.addItem({ type: 'separator' });
    }
    root.addItem({ command: 'header', args: { label: a.label } });
    if (!a.available) {
      root.addItem({ command: 'note', args: { label: `${a.label} isn't installed on this machine` } });
      return;
    }
    a.models = (a.models || []).map(m => ({ ...m, efforts: m.efforts || [], more: !!m.more }));
    if (a.fresh === false) {
      o.needModels(a.id); // remembered from an earlier run: ask again, for next time
    }
    if (!a.models.length) {
      root.addItem({ command: 'model', args: { agent: a.id, model: '', label: 'Default model' } });
      root.addItem({ command: 'note', args: { label: `Listing ${a.label}'s models…` } });
      if (a.fresh !== false) {
        o.needModels(a.id);
      }
      return;
    }
    for (const m of a.models.filter(x => !x.more)) {
      root.addItem({ command: 'model', args: { agent: a.id, model: m.id, label: m.label, caption: m.description } });
    }
    const older = a.models.filter(x => x.more);
    if (older.length) {
      const sub = menu('Other models');
      for (const m of older) {
        sub.addItem({ command: 'model', args: { agent: a.id, model: m.id, label: m.label, caption: m.description } });
      }
      root.addItem({ type: 'submenu', submenu: sub });
    }
    const c = choiceFor(a.id);
    const model = a.models.find(x => x.id === (c.model || a.default?.model));
    if (model?.efforts.length) {
      const cap = (e: string) => e[0].toUpperCase() + e.slice(1);
      const sub = menu(c.effort && model.efforts.includes(c.effort) ? `${a.effort_label}: ${cap(c.effort)}` : a.effort_label);
      sub.addItem({ command: 'effort', args: { agent: a.id, effort: '', label: 'Default' } });
      for (const e of model.efforts) {
        sub.addItem({ command: 'effort', args: { agent: a.id, effort: e, label: cap(e) } });
      }
      root.addItem({ type: 'submenu', submenu: sub });
    }
  });

  if (o.reset) {
    root.addItem({ type: 'separator' });
    root.addItem({ command: 'reset' });
  }

  root.aboutToClose.connect(() => {
    window.setTimeout(() => menus.forEach(m => m.dispose()), 0);
  });
  const r = anchor.getBoundingClientRect();
  root.open(r.right, r.bottom + 2, { horizontalAlignment: 'right' });
}
