/**
 * The agents and the models they offer, as their CLIs report them (see the
 * server's catalog.py), and the researcher's choice for a notebook.
 */

export interface IModel {
  id: string;
  label: string;
  description: string;
  efforts: string[];
  /** Older or less common models, kept in a submenu. */
  more: boolean;
  resolved?: string;
}

export interface IAgentInfo {
  id: string;
  label: string;
  available: boolean;
  /** Empty until the agent's CLI has been asked. */
  models: IModel[];
  default: { model?: string; effort?: string };
  /** What the agent calls its effort setting ("Effort", "Thinking"). */
  effort_label: string;
  /** False while the list is the one remembered from an earlier run. */
  fresh?: boolean;
}

export interface IChoice {
  agent: string;
  /** '' means the agent's default. */
  model: string;
  effort: string;
}

/** `wanted`, unless its CLI isn't installed here and another agent's is (an Antigravity-only
 *  machine, or a notebook last used with an agent this machine doesn't have). */
export function usableAgent(agents: IAgentInfo[], wanted: string): string {
  const info = agents.find(a => a.id === wanted);
  if (!info || info.available) {
    return wanted;
  }
  return agents.find(a => a.available)?.id ?? wanted;
}

export function agentOf(agents: IAgentInfo[], id: string): IAgentInfo | undefined {
  return agents.find(a => a.id === id);
}

export function modelOf(agents: IAgentInfo[], c: IChoice): IModel | undefined {
  const a = agentOf(agents, c.agent);
  if (!a) {
    return undefined;
  }
  const id = c.model || a.default?.model || '';
  return (a.models || []).find(m => m.id === id);
}

/** Short name for the chip: "Opus 5.5", "Gemini Neon". */
export function modelName(agents: IAgentInfo[], c: IChoice): string {
  const m = modelOf(agents, c);
  if (!m) {
    return c.model || 'Default model';
  }
  // "Default (Opus 5.5)" -> "Opus 5.5"
  const inner = /^Default \((.+)\)$/.exec(m.label);
  return inner ? inner[1] : m.label;
}

/** Efforts the chosen model supports; [] if it has no such setting. */
export function effortsOf(agents: IAgentInfo[], c: IChoice): string[] {
  return modelOf(agents, c)?.efforts ?? [];
}

export function agentLabel(agents: IAgentInfo[], id: string): string {
  return agentOf(agents, id)?.label ?? (id === 'agy' ? 'Antigravity' : 'Claude');
}
