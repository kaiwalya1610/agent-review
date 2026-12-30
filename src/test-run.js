'use strict';
// Which command runs this project's tests, and one run of it in a terminal the reader can open.
const fs = require('fs/promises'), path = require('path');

const text = file => fs.readFile(file, 'utf8').catch(() => ''); // a missing file means another kind of project
const has = file => fs.access(file).then(() => true, () => false);

async function findTestCommand(root, chosen = '') {
  if (chosen.trim()) return { root, command: chosen.trim(), runs: '' };
  const pkg = await text(path.join(root, 'package.json'));
  // The agent may be halfway through writing package.json.
  let scripts;
  try { scripts = JSON.parse(pkg || '{}').scripts; } catch { return null; }
  const script = scripts?.test;
  if (typeof script === 'string' && script && !/no test specified/.test(script)) {
    const locks = [['pnpm-lock.yaml', 'pnpm'], ['yarn.lock', 'yarn'], ['bun.lock', 'bun run'], ['bun.lockb', 'bun run']];
    const found = await Promise.all(locks.map(([file]) => has(path.join(root, file))));
    return { root, command: `${locks[found.indexOf(true)]?.[1] || 'npm'} test`, runs: [scripts.pretest, script, scripts.posttest].filter(Boolean).join(' && ') }; // npm runs all three
  }
  if (await has(path.join(root, 'Cargo.toml'))) return { root, command: 'cargo test', runs: '' };
  if (await has(path.join(root, 'go.mod'))) return { root, command: 'go test ./...', runs: '' };
  if (await has(path.join(root, 'pytest.ini')) || /pytest/.test(await text(path.join(root, 'pyproject.toml')))) return { root, command: 'python3 -m pytest', runs: '' };
  return null;
}

// Resolves with the exit code, or undefined when the run was stopped.
async function runTests(vscode, { root, command }) {
  // CI=1 keeps test runners such as Vitest and Jest from staying open to watch.
  const task = new vscode.Task({ type: 'vetted', task: 'tests' }, vscode.TaskScope.Workspace, 'Tests', 'Vetted', new vscode.ShellExecution(command, { cwd: root, env: { CI: '1' } }));
  task.presentationOptions = { reveal: vscode.TaskRevealKind.Silent, clear: true };
  return new Promise((resolve, reject) => {
    let run = null;
    const early = new Map(); // a quick command may end before executeTask has answered
    const finish = code => { ended.dispose(); stopped.dispose(); resolve(code); };
    const settle = (execution, code) => { if (execution === run) finish(code); else early.set(execution, code); };
    const ended = vscode.tasks.onDidEndTaskProcess(e => settle(e.execution, e.exitCode));
    const stopped = vscode.tasks.onDidEndTask(e => setTimeout(() => settle(e.execution, undefined), 200)); // comes without a code when the run was killed
    vscode.tasks.executeTask(task).then(execution => { run = execution; if (early.has(execution)) finish(early.get(execution)); }, e => { ended.dispose(); stopped.dispose(); reject(e); });
  });
}

module.exports = { findTestCommand, runTests };
