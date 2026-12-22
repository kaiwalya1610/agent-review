import * as crypto from 'crypto';
import * as vscode from 'vscode';
import { Actions, dryRunOf } from './actions';
import { DryRunView } from './dryRun';
import { Highlighter } from './highlights';
import { ArchitectureMap } from './mapPanel';
import { watchCaches } from './paths';
import { REV_SCHEME, RevisionProvider } from './revisions';

export interface EmbeddedEvent {
  type: 'tour' | 'dryRun' | 'map' | 'error';
  windowId: string;
  tour?: ReturnType<Actions['tour']['summary']>;
  dryRun?: unknown;
  map?: unknown;
  error?: string;
}

export interface EmbeddedOptions {
  context?: vscode.ExtensionContext;
  windowId?: string;
  publish?: (ev: EmbeddedEvent) => void;
}

export interface EmbeddedRuntime {
  readonly windowId: string;
  readonly actions: Actions;
  readonly highlighter: Highlighter;
  readonly map: ArchitectureMap;
  readonly dryRun: DryRunView;
  startManualSelectionStop(opts: {
    path: string;
    startLine: number;
    endLine: number;
    title?: string;
    note?: string;
    uri?: string;
  }): Promise<unknown>;
  next(): Promise<unknown>;
  prev(): Promise<unknown>;
  goto(step: number): Promise<unknown>;
  reveal(): boolean;
  endTour(): void;
  callMethod(method: string, params: Record<string, unknown>): Promise<unknown>;
  dispose(): void;
}

export function createEmbeddedRuntime(opts: EmbeddedOptions = {}): EmbeddedRuntime {
  const windowId = opts.windowId || crypto.randomBytes(8).toString('hex');
  const publish = opts.publish ?? (() => {});

  const highlighter = new Highlighter();
  let disposed = false;

  const publishTour = () => {
    publish({ type: 'tour', windowId, tour: actions.tour.summary() });
  };

  const actions = new Actions(highlighter, publishTour);
  const map = new ArchitectureMap(actions, highlighter, {
    embedded: true,
    onUpdate: (snapshot) => publish({ type: 'map', windowId, map: snapshot }),
  });
  const dryRun = new DryRunView(actions, highlighter, {
    embedded: true,
    onUpdate: (snapshot) => publish({ type: 'dryRun', windowId, dryRun: snapshot }),
  });
  actions.onSpotlight = () => dryRun.clear();
  actions.getDryRunState = () => dryRun.snapshot();
  actions.onDryRunReplaced = (step) => {
    const run = dryRunOf(step);
    if (!run) return;
    void actions.resolve(step.path).then(
      (r) => dryRun.play(step.uri ? vscode.Uri.parse(step.uri) : r.uri, step.path, step.start, step.end, { ...run, progressive: true }),
      () => {},
    );
  };

  const subs: vscode.Disposable[] = [watchCaches(), highlighter, map, dryRun];
  if (typeof vscode.workspace.registerTextDocumentContentProvider === 'function') {
    subs.push(vscode.workspace.registerTextDocumentContentProvider(REV_SCHEME, new RevisionProvider()));
  }

  const editorMethods: Record<string, (p: Record<string, unknown>) => Promise<unknown>> = {
    showArchitectureMap: (p) => map.show(p),
    showDryRun: (p) => dryRun.start(p),
    dryRunStep: (p) => dryRun.step(p),
  };

  const callMethod = async (method: string, params: Record<string, unknown>): Promise<unknown> => {
    if (!Object.prototype.hasOwnProperty.call(actions.methods, method) && !Object.prototype.hasOwnProperty.call(editorMethods, method)) {
      throw new Error(`Unknown method "${method}"`);
    }
    const fn = Object.prototype.hasOwnProperty.call(actions.methods, method)
      ? actions.methods[method]
      : editorMethods[method];
    return fn(params ?? {});
  };

  const runtime: EmbeddedRuntime = {
    windowId,
    actions,
    highlighter,
    map,
    dryRun,
    async startManualSelectionStop(stop) {
      actions.tour.start(
        stop.title || 'Selected code',
        [
          {
            path: stop.path,
            start: stop.startLine,
            end: stop.endLine,
            title: stop.title || `${stop.path}:${stop.startLine}`,
            note: stop.note,
            uri: stop.uri,
          },
        ],
        'manual',
      );
      await actions.goToStep(0);
      return actions.tour.summary();
    },
    async next() {
      if (!actions.tour.active) return null;
      if (actions.tour.reveal()) return actions.tour.summary();
      if (actions.tour.index >= actions.tour.steps.length - 1) return actions.tour.summary();
      await actions.goToStep(actions.tour.index + 1);
      return actions.tour.summary();
    },
    async prev() {
      if (!actions.tour.active || actions.tour.index <= 0) return actions.tour.summary();
      await actions.goToStep(actions.tour.index - 1);
      return actions.tour.summary();
    },
    async goto(step: number) {
      if (!actions.tour.active) return null;
      const idx = Math.max(0, Math.min(step, actions.tour.steps.length - 1));
      await actions.goToStep(idx);
      return actions.tour.summary();
    },
    reveal() {
      return actions.tour.reveal();
    },
    endTour() {
      actions.tour.stop();
      highlighter.clear();
      dryRun.clear();
    },
    callMethod,
    dispose() {
      if (disposed) return;
      disposed = true;
      actions.tour.stop();
      for (const s of subs) {
        try {
          s.dispose();
        } catch {
          /* ignore */
        }
      }
    },
  };

  if (opts.context) opts.context.subscriptions.push(runtime);
  return runtime;
}

export { dryRunOf };
