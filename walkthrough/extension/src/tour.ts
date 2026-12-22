import { text, type Example } from './example';
import type { HighlightStyle } from './highlights';

/** An extra highlighted line inside (or near) a step's spotlight, e.g. the exact frame of a stack trace. */
export interface StepMark {
  /** 1-based. */
  line: number;
  style: HighlightStyle;
  note?: string;
}

export interface TourStep {
  /** Workspace-relative path shown to the assistant (for history steps: the file at that commit). */
  path: string;
  /** 1-based, inclusive. */
  start: number;
  end: number;
  title?: string;
  note?: string;
  from?: string;
  ask?: string;
  revealed?: boolean;
  /** Short plain-language explanation shown in a panel right above the code. */
  explain?: string[];
  /** Optional example values; summarized above the code only if no explanation is present, and available to Dry run. */
  example?: Example;
  /**
   * What a generated tour knows about the step on its own (a diff step: what changed). Shown in the
   * panel until the assistant writes explain or example, so the panel is there when the user clicks Next.
   */
  summary?: { heading: string; bullets: string[] };
  /** Style of the main spotlight (default focus). */
  style?: HighlightStyle;
  marks?: StepMark[];
  /** Document to spotlight when it is not the working-tree file (e.g. a file at an older commit). */
  uri?: string;
  /** Open a side-by-side diff (left/right URIs) instead of a plain editor; the spotlight goes on the right side. */
  diff?: { left: string; right: string; title: string };
  /** Extra context returned to the assistant with the step: commit message, error text, data-flow stage. */
  detail?: string;
  /** Unified-diff text of the change this step is about. */
  patch?: string;
  /** A dry run the assistant prepared for this step; the Dry run button under the code plays it. */
  dryRun?: StepDryRun;
}

export interface StepDryRun {
  inputs: unknown;
  steps: { line: number; values: Record<string, unknown>; note?: string }[];
  output?: unknown;
}

export const isHidden = (s: TourStep): boolean => !!s.ask && !s.revealed;

export const canAsk = (s: TourStep): boolean => !!s.example || !!s.explain?.length;

export function story(p: Record<string, unknown>): { from?: string; ask?: string } {
  const from = text(p.from, 200);
  const ask = text(p.ask, 200);
  return { ...(from ? { from } : {}), ...(ask ? { ask } : {}) };
}

export class Tour {
  title = '';
  scenario = '';
  kind = 'manual';
  steps: TourStep[] = [];
  index = -1;

  constructor(private readonly onChange: () => void) {}

  get active(): boolean {
    return this.steps.length > 0;
  }

  start(title: string, steps: TourStep[], kind = 'manual', scenario = ''): void {
    this.title = title;
    this.scenario = scenario;
    this.kind = kind;
    this.steps = steps;
    this.index = -1;
    this.onChange();
  }

  stop(): void {
    this.title = '';
    this.scenario = '';
    this.kind = 'manual';
    this.steps = [];
    this.index = -1;
    this.onChange();
  }

  changed(): void {
    this.onChange();
  }

  reveal(): boolean {
    const s = this.steps[this.index];
    if (!s || !isHidden(s)) return false;
    s.revealed = true;
    this.onChange();
    return true;
  }

  summary() {
    if (!this.active) return null;
    return {
      title: this.title,
      ...(this.scenario ? { scenario: this.scenario } : {}),
      kind: this.kind,
      step: this.index + 1,
      total: this.steps.length,
      steps: this.steps.map((s, i) => `${i + 1}. ${s.title ?? s.path} (${s.path}:${s.start}-${s.end})`),
    };
  }
}
