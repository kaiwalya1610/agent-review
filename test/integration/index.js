'use strict';
// Runs inside Cursor (extensionTestsPath). Writes results to $AR_OUT.
const vscode = require('vscode'), fs = require('fs'), path = require('path'), assert = require('assert');
const sleep = ms => new Promise(r => setTimeout(r, ms));
async function until(fn, what, ms = 8000) {
  const end = Date.now() + ms; let last;
  while (Date.now() < end) { try { last = await fn(); if (last) return last; } catch (e) { last = e; } await sleep(50); }
  throw new Error(`timed out: ${what} (${last && last.message || last})`);
}
async function main(results) {
  const root = vscode.workspace.workspaceFolders[0].uri.fsPath, P = p => path.join(root, p), U = p => vscode.Uri.file(P(p));
  const w = (p, t) => fs.writeFileSync(P(p), t), rd = p => fs.readFileSync(P(p), 'utf8');
  const cmd = (c, ...a) => vscode.commands.executeCommand(c, ...a);
  const pkg = require('../../package.json'), ext = vscode.extensions.getExtension(`${pkg.publisher}.${pkg.name}`);
  const r = await ext.activate();
  assert.ok(r, 'extension returned nothing, active=' + ext.isActive);
  const t = r.folders.get(root).tracker; t.remove = p => fs.promises.unlink(p);
  const pend = () => t.pendingPaths().join();
  // The Accept and Reject lenses of each change in the file, top to bottom.
  const lenses = async p => {
    const all = (await cmd('vscode.executeCodeLensProvider', U(p))).filter(l => l.command), of = c => all.filter(l => l.command.command === `agentReview.${c}`).sort((x, y) => x.range.start.line - y.range.start.line);
    return { accept: of('acceptChange'), reject: of('rejectChange') };
  };
  const press = l => cmd(l.command.command, ...l.command.arguments);
  const tab = () => vscode.window.tabGroups.activeTabGroup.activeTab;
  const isDiff = () => tab() && tab().input instanceof vscode.TabInputTextDiff;
  const base = 'l1\nl2\nl3\nl4\nl5\nl6\nl7\nl8\n';
  const reset = async () => {
    await cmd('workbench.action.closeAllEditors'); r.plain.clear();
    await t.decide('accept'); w('a.txt', base); w('b.txt', 'b\n'); fs.rmSync(P('new.txt'), { force: true }); fs.rmSync(P('d'), { recursive: true, force: true });
    await t.changed(['a.txt', 'b.txt', 'new.txt', 'd/x.txt', 'd/y.txt']); await t.decide('accept'); await sleep(500);
    assert.equal(pend(), '');
  };
  const step = async (name, fn) => {
    try { await reset(); await fn(); results.push(['pass', name]); } catch (e) { results.push(['FAIL', name, e.stack.split('\n').slice(0, 4).join(' | ')]); }
  };

  await step('starts clean in the git repo', async () => assert.ok(t.isRepo));
  await step('watcher picks up an agent edit and status bar shows it', async () => {
    w('a.txt', base.replace('l2', 'A').replace('l7', 'B'));
    await until(() => pend() === 'a.txt', 'pending'); await until(() => /1 file · 2 changes/.test(r.status.text), 'status');
  });
  await step('opening a pending file shows the inline diff; lens accept and reject; returns to plain file', async () => {
    w('a.txt', base.replace('l2', 'A').replace('l7', 'B')); await until(() => pend(), 'pending');
    await vscode.window.showTextDocument(U('a.txt')); await until(isDiff, 'diff opens');
    let ls = await until(async () => { const l = await lenses('a.txt'); return l.accept.length === 2 && l; }, 'lenses on both changes');
    assert.deepEqual(ls.accept.map(l => l.range.start.line), [1, 6]); assert.deepEqual(ls.reject.map(l => l.range.start.line), [1, 6]);
    const left = await vscode.workspace.openTextDocument(tab().input.original); assert.equal(left.getText(), base);
    await press(ls.accept[0]);
    await until(() => left.getText() === base.replace('l2', 'A'), 'left side follows accept');
    ls = await until(async () => { const l = await lenses('a.txt'); return l.accept.length === 1 && l; }, 'lenses on the change left');
    await press(ls.reject[0]);
    assert.equal(rd('a.txt'), base.replace('l2', 'A'));
    await until(() => !isDiff() && tab().input.uri.fsPath === P('a.txt'), 'plain file again');
    await until(() => vscode.window.activeTextEditor.document.getText() === rd('a.txt'), 'editor shows result');
    assert.equal(vscode.window.tabGroups.all.flatMap(g => g.tabs).length, 1);
  });
  await step('undo brings the rejected change back', async () => {
    w('a.txt', base.replace('l2', 'A')); await until(() => pend(), 'pending');
    await cmd('agentReview.rejectFile', U('a.txt')); assert.equal(rd('a.txt'), base);
    await cmd('agentReview.undo'); assert.equal(rd('a.txt'), base.replace('l2', 'A')); assert.equal(pend(), 'a.txt');
  });
  await step('typing and saving in the editor is not an agent change', async () => {
    const ed = await vscode.window.showTextDocument(U('a.txt'));
    await ed.edit(b => b.insert(new vscode.Position(3, 0), 'mine\n')); await ed.document.save(); await sleep(1200);
    assert.equal(pend(), '');
  });
  await step('agent edit to an open clean file, then user saves: only the agent part is pending', async () => {
    const ed = await vscode.window.showTextDocument(U('a.txt'));
    w('a.txt', base.replace('l7', 'B')); await until(() => /B/.test(ed.document.getText()), 'reload');
    await ed.edit(b => b.insert(new vscode.Position(0, 0), 'mine\n')); await ed.document.save();
    await until(() => pend() === 'a.txt', 'pending'); await sleep(800);
    assert.deepEqual((await t.hunks('a.txt')).map(h => h.newText), ['B\n']);
  });
  await step('rejecting with unsaved typing keeps the typing', async () => {
    await vscode.window.showTextDocument(U('a.txt'));
    w('a.txt', base.replace('l7', 'B')); await until(() => pend() && isDiff(), 'the open file turns into the diff');
    const ed = await until(() => vscode.window.visibleTextEditors.find(e => e.document.uri.scheme === 'file' && e.document.uri.fsPath === P('a.txt') && /B/.test(e.document.getText())), 'editor in the diff');
    await ed.edit(b => b.insert(new vscode.Position(0, 0), 'mine\n')); assert.ok(ed.document.isDirty);
    const ls = await until(async () => { const l = await lenses('a.txt'); return l.reject.length === 1 && l; }, 'lenses while dirty');
    assert.equal(ls.reject[0].range.start.line, 7);
    await press(ls.reject[0]); assert.equal(rd('a.txt'), 'mine\n' + base);
  });
  await step('accept change at cursor', async () => {
    w('a.txt', base.replace('l2', 'A').replace('l7', 'B')); await until(() => pend(), 'pending');
    await cmd('agentReview.open', U('a.txt')); await until(isDiff, 'diff');
    const ed = await until(() => vscode.window.visibleTextEditors.find(e => e.document.uri.fsPath === P('a.txt') && e.document.uri.scheme === 'file'), 'editor');
    ed.selection = new vscode.Selection(6, 0, 6, 0); await sleep(200);
    await cmd('agentReview.acceptChange'); assert.deepEqual((await t.hunks('a.txt')).map(h => h.newText), ['A\n']);
  });
  await step('created and deleted files', async () => {
    w('new.txt', 'n\n'); fs.unlinkSync(P('b.txt')); await until(() => pend() === 'b.txt,new.txt', 'both');
    await cmd('agentReview.open', U('b.txt')); await until(isDiff, 'diff of deleted file');
    await cmd('agentReview.rejectFile', U('b.txt')); assert.equal(rd('b.txt'), 'b\n');
    await cmd('agentReview.open', U('new.txt')); await until(() => isDiff() && /new\.txt/.test(tab().label), 'diff of new file');
    await cmd('agentReview.rejectFile', U('new.txt')); assert.ok(!fs.existsSync(P('new.txt'))); assert.equal(pend(), '');
    await until(() => !isDiff(), 'diff of removed file closes');
  });
  await step('deleting a whole folder from a terminal', async () => {
    fs.mkdirSync(P('d')); w('d/x.txt', 'x\n'); w('d/y.txt', 'y\n'); await until(() => pend() === 'd/x.txt,d/y.txt', 'created'); await t.decide('accept');
    fs.rmSync(P('d'), { recursive: true }); await until(() => pend() === 'd/x.txt,d/y.txt', 'deleted');
    await t.decide('reject'); assert.equal(rd('d/x.txt'), 'x\n'); assert.equal(rd('d/y.txt'), 'y\n');
  });
  await step('show plain file stays plain', async () => {
    w('a.txt', base.replace('l2', 'A')); await until(() => pend(), 'pending');
    await cmd('agentReview.open', U('a.txt')); await until(isDiff, 'diff');
    await cmd('agentReview.openPlain', U('a.txt')); await sleep(800); assert.ok(!isDiff());
  });
  await step('next moves across files', async () => {
    w('a.txt', base.replace('l2', 'A')); w('b.txt', 'B\n'); await until(() => pend() === 'a.txt,b.txt', 'pending');
    await until(() => r.summary.length === 2, 'summary');
    await cmd('agentReview.next'); await until(() => isDiff() && /a\.txt/.test(tab().label), 'first');
    await cmd('agentReview.next'); await until(() => isDiff() && /b\.txt/.test(tab().label), 'second');
    await cmd('agentReview.rejectFile', U('b.txt'));
  });
  await step('git branch switch does not show as agent changes', async () => {
    const g = (...a) => require('child_process').execFileSync('git', ['-C', root, '-c', 'user.name=t', '-c', 'user.email=t@t', '-c', 'core.hooksPath=/dev/null', ...a], { stdio: 'pipe' });
    g('add', '-A'); g('commit', '-qm', 'x', '--allow-empty'); g('checkout', '-qb', 'f' + Date.now()); w('a.txt', 'branch\n'); g('commit', '-qam', 'y');
    await until(() => pend() === 'a.txt', 'commit alone leaves it pending'); await t.decide('accept');
    g('checkout', '-q', 'main'); await until(() => rd('a.txt') === base, 'switched'); await until(() => pend() === '', 'no pending', 6000); await sleep(1500); assert.equal(pend(), '');
  });
  await step('guided review: card explains a threshold change and accept targets the displayed change', async () => {
    w('a.txt', 'l1\nif (amount >= 500) {\nl3\nl4\nl5\nl6\nl7\nconsole.log(1)\n'); await t.changed(['a.txt']);
    await until(() => r.changes.length === 2, 'two changes');
    await r.act({ type: 'guidedStart' });
    const s = r.state(); assert.ok(s.guide.active && s.card, 'card shown'); assert.equal(s.card.position.index, 0);
    const c = s.card, other = r.changes.find(x => x.cid !== c.cid);
    assert.ok(c.what && c.lines && Array.isArray(c.checks), 'card has explanation');
    await r.act({ type: 'changeAccept', cid: c.cid, at: c.at });
    await until(() => r.changes.length === 1 && r.changes[0].cid === other.cid, 'only the displayed change decided');
    await r.act({ type: 'guidedExit' });
  });
  await step('reading beside the code: lens and thread show the explanation, and it follows to the next change', async () => {
    fs.mkdirSync(P('.vetted'), { recursive: true }); w('.vetted/why.jsonl', JSON.stringify({ file: 'a.txt', line: 'A', why: 'the server asked for it' }) + '\n');
    w('a.txt', base.replace('l2', 'A').replace('l7', 'B')); await until(() => r.changes.length === 2, 'two changes');
    const [one, two] = r.changes.slice().sort((x, y) => x.hunk.newStart - y.hunk.newStart);
    for (const c of [one, two]) r.cacheExplanation(r.explanationKey(c), {
      cid: c.cid, at: c.hunk.newStart, status: 'ready', requiresExplanation: true, quiz: [], steps: ['First', 'Then'], followUps: [],
      sections: [{ title: `Headline ${c.hunk.newText.trim()}`, text: 'What is different.' }, { title: 'Why it matters', text: 'Someone notices.' }],
    });
    await vscode.window.showTextDocument(U('a.txt')); await until(isDiff, 'diff');
    const all = await until(async () => { const l = (await cmd('vscode.executeCodeLensProvider', U('a.txt'))).filter(x => x.command); return l.filter(x => x.command.command === 'agentReview.readHere').length === 2 && l; }, 'read lenses');
    assert.ok(all.some(l => l.command.title.includes('Headline A')), all.map(l => l.command.title).join());
    await press(all.filter(l => l.command.command === 'agentReview.readHere').sort((x, y) => x.range.start.line - y.range.start.line)[0]);
    const thread = await until(() => r.readingThread, 'thread');
    assert.deepEqual(thread.comments.slice(0, -1).map(c => c.body), ['the server asked for it', 'What is different.', 'Someone notices.', '1. First\n2. Then']);
    await press((await lenses('a.txt')).accept[0]); await until(() => r.changes.length === 1, 'accepted'); assert.equal(r.readingThread, null);
    await r.act({ type: 'openChange', cid: two.cid }); await until(() => r.readingThread?.comments[0].author.name === 'Headline B', 'follows');
    await cmd('agentReview.closeReading'); assert.equal(r.readingThread, null); assert.equal(r.reading, null);
    fs.rmSync(P('.vetted'), { recursive: true });
  });
  await step('storage: usage, clean unused and clear history keep pending changes', async () => {
    w('a.txt', 'l1\nX\nl3\nl4\nl5\nl6\nl7\nY\n'); await t.changed(['a.txt']);
    await until(() => t.pendingPaths().length === 1, 'pending');
    const h = (await t.hunks('a.txt'))[0]; await t.decide('accept', [{ path: 'a.txt', key: h }]);
    const before = JSON.stringify(await t.pending());
    const u = await t.usage(); assert.ok(!u.skipped && u.accepted.count > 0, 'usage measured');
    await t.cleanUnused(); assert.equal(JSON.stringify(await t.pending()), before);
    const c = await t.clearHistory(); assert.ok(!c.skipped); assert.equal(t.undoStack.length, 0);
    assert.equal(JSON.stringify(await t.pending()), before);
  });
  await cmd('workbench.action.closeAllEditors');
}
exports.run = async () => {
  const results = [], save = () => fs.writeFileSync(process.env.AR_OUT, results.map(x => x.join('  ')).join('\n') + '\n');
  const keep = setInterval(save, 200); // keep partial results if the window closes
  try { await main(results); results.push(['done']); } catch (e) { results.push(['FAIL', 'setup', e.stack]); }
  clearInterval(keep); save();
};
