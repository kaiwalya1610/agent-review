import * as vscode from 'vscode';
import { Actions, dryRunOf } from './actions';
import { BridgeServer, Registry } from './bridge';
import { DryRunView } from './dryRun';
import { Highlighter } from './highlights';
import { ArchitectureMap } from './mapPanel';
import { watchCaches } from './paths';
import { REV_SCHEME, RevisionProvider } from './revisions';

let cleanup: (() => void) | undefined;

export async function activate(context: vscode.ExtensionContext): Promise<void> {
  const out = vscode.window.createOutputChannel('Cursor Walkthrough');
  const log = (msg: string) => out.appendLine(`[${new Date().toISOString().slice(11, 19)}] ${msg}`);

  const highlighter = new Highlighter();
  const status = vscode.window.createStatusBarItem(vscode.StatusBarAlignment.Left, 50);

  const actions = new Actions(highlighter, () => {
    const s = actions.tour.summary();
    void vscode.commands.executeCommand('setContext', 'cursorWalkthrough.tourActive', !!s);
    if (s && s.step > 0) {
      const step = actions.tour.steps[s.step - 1];
      const label = step.title ?? step.path;
      status.text = `$(debug-step-over) ${s.step}/${s.total} · ${label.length > 40 ? label.slice(0, 39) + '…' : label}`;
      const tip = new vscode.MarkdownString(
        [
          `**${s.title || 'Walkthrough'}**: step ${s.step} of ${s.total}`,
          `${label} · \`${step.path}:${step.start}-${step.end}\``,
          [
            '[$(arrow-left) Previous](command:cursorWalkthrough.prev)',
            '[$(arrow-right) Next](command:cursorWalkthrough.next)',
            '[$(play) Dry run](command:cursorWalkthrough.dryRun)',
            '[$(close) End tour](command:cursorWalkthrough.stopTour)',
          ].join(' · '),
          '*Ctrl+Alt+→ next · Ctrl+Alt+← previous*',
        ].join('\n\n'),
        true,
      );
      tip.isTrusted = { enabledCommands: ['cursorWalkthrough.prev', 'cursorWalkthrough.next', 'cursorWalkthrough.dryRun', 'cursorWalkthrough.stopTour'] };
      status.tooltip = tip;
      status.command = 'cursorWalkthrough.next';
      status.backgroundColor = new vscode.ThemeColor('statusBarItem.warningBackground');
    } else {
      status.text = '$(broadcast) Walkthrough';
      status.tooltip = 'Cursor Walkthrough bridge is listening. Click for connection info.';
      status.command = 'cursorWalkthrough.showConnectionInfo';
      status.backgroundColor = undefined;
    }
    status.show();
  });

  const map = new ArchitectureMap(actions, highlighter);
  const dryRun = new DryRunView(actions, highlighter);
  actions.onSpotlight = () => dryRun.clear();
  const panels: Record<string, (p: Record<string, unknown>) => Promise<unknown>> = {
    showArchitectureMap: (p) => map.show(p),
    showDryRun: (p) => dryRun.start(p),
    dryRunStep: (p) => dryRun.step(p),
  };

  const bridge = new BridgeServer(async (method, params) => {
    const fn = actions.methods[method] ?? panels[method];
    if (!fn) throw new Error(`Unknown method "${method}"`);
    return fn(params);
  }, log);
  const port = await bridge.start();

  const registry = new Registry();
  const folders = () => (vscode.workspace.workspaceFolders ?? []).map((f) => f.uri.fsPath);
  registry.write({
    pid: process.pid,
    port,
    token: bridge.token,
    app: vscode.env.appName,
    workspaceFolders: folders(),
    startedAt: Date.now(),
    focusedAt: vscode.window.state.focused ? Date.now() : 0,
  });
  log(`Bridge listening on 127.0.0.1:${port} (registry: ${registry.path})`);

  actions.tour.changed();

  const endTour = () => {
    const title = actions.tour.title;
    actions.tour.stop();
    highlighter.clear();
    dryRun.clear();
    vscode.window.setStatusBarMessage(`$(check) Walkthrough ended${title ? `: ${title}` : ''}`, 4000);
  };

  const step = (delta: number) => async () => {
    if (!actions.tour.active) return;
    const t = actions.tour;
    if (delta > 0 && (await actions.reveal())) return;
    if (delta > 0 && t.index >= t.steps.length - 1) {
      const pick = await vscode.window.showInformationMessage(`That was the last step of "${t.title || 'the tour'}".`, 'End tour', 'Back to step 1');
      if (pick === 'End tour') endTour();
      else if (pick === 'Back to step 1') await actions.goToStep(0).catch((e) => vscode.window.showErrorMessage((e as Error).message));
      return;
    }
    if (delta < 0 && t.index <= 0) return;
    const i = Math.min(Math.max(t.index + delta, 0), t.steps.length - 1);
    try {
      await actions.goToStep(i);
    } catch (e) {
      void vscode.window.showErrorMessage((e as Error).message);
    }
  };

  context.subscriptions.push(
    watchCaches(),
    out,
    highlighter,
    map,
    dryRun,
    vscode.workspace.registerTextDocumentContentProvider(REV_SCHEME, new RevisionProvider()),
    status,
    vscode.window.onDidChangeWindowState((s) => {
      if (s.focused) registry.update({ focusedAt: Date.now() });
    }),
    vscode.workspace.onDidChangeWorkspaceFolders(() => registry.update({ workspaceFolders: folders() })),
    vscode.commands.registerCommand('cursorWalkthrough.next', step(1)),
    vscode.commands.registerCommand('cursorWalkthrough.prev', step(-1)),
    vscode.commands.registerCommand('cursorWalkthrough.dryRun', async () => {
      const s = actions.tour.steps[actions.tour.index];
      if (!s) return;
      await actions.reveal();
      const run = dryRunOf(s);
      if (!run) {
        void vscode.window.showInformationMessage('This step has no prepared dry run. Ask the assistant: "dry run this step".');
        return;
      }
      try {
        const uri = s.diff ? vscode.Uri.parse(s.diff.right) : s.uri ? vscode.Uri.parse(s.uri) : (await actions.resolve(s.path)).uri;
        await dryRun.play(uri, s.path, s.start, s.end, { ...run, title: `Dry run of step ${actions.tour.index + 1}: ${s.title ?? s.path}` });
      } catch (e) {
        void vscode.window.showErrorMessage((e as Error).message);
      }
    }),
    vscode.commands.registerCommand('cursorWalkthrough.stopTour', endTour),
    vscode.commands.registerCommand('cursorWalkthrough.clearHighlights', () => {
      highlighter.clear();
      dryRun.clear();
    }),
    vscode.commands.registerCommand('cursorWalkthrough.showArchitectureMap', async () => {
      try {
        await map.show({});
      } catch (e) {
        void vscode.window.showErrorMessage((e as Error).message);
      }
    }),
    vscode.commands.registerCommand('cursorWalkthrough.showConnectionInfo', () => {
      out.show(true);
      void vscode.window.showInformationMessage(
        `Walkthrough bridge on 127.0.0.1:${port} for ${folders().join(', ') || '(no folder)'}. Registry: ${registry.path}`,
      );
    }),
  );

  cleanup = () => {
    bridge.stop();
    registry.remove();
  };
}

export function deactivate(): void {
  cleanup?.();
}
