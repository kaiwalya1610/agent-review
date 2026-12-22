'use strict';
// Run as --extensionTestsPath in a disposable workspace containing entry.js and double.js.
const vscode = require('vscode'), assert = require('node:assert/strict'), http = require('node:http');

exports.run = async () => {
  const r = await vscode.extensions.getExtension('kaiwalya1610.vetted').activate();
  const cmd = name => vscode.commands.executeCommand('agentReview.' + name);
  const packets = [];
  const server = http.createServer(async (req, res) => {
    let body = '';
    for await (const chunk of req) body += chunk;
    const packet = JSON.parse(JSON.parse(body).messages.at(-1).content);
    if (packet.map) packets.push(packet);
    if (packet.map && !packet.evidence.length) {
      return res.end(JSON.stringify({ choices: [{ message: { content: '{"read":[{"file":"entry.js"},{"file":"double.js"},{"file":".env"}]}' } }] }));
    }
    const stops = ['entry.js', 'double.js'].map((rel, i) => ({
      anchor: packet.evidence.find(e => e.rel === rel)?.id, startLine: i + 1, endLine: i + 1,
      title: i ? 'Double' : 'Call', explanation: i ? 'Return 6.' : 'Pass 3.',
    }));
    const content = JSON.stringify({ stops, sections: stops.map(s => ({ title: s.title, text: s.explanation })) });
    res.end(JSON.stringify({ choices: [{ message: { content } }] }));
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const config = r.explanationConfig;
  r.explanationConfig = () => ({ chain: ['openai'], authorized: true, endpoint: 'http://127.0.0.1:' + server.address().port, model: 'fixture' });
  try {
    await r.handleWalkthrough({ action: 'explore', question: 'double' });
    const check = (file, line, index) => {
      assert.equal(r.wt.view.location, file + ':' + line, JSON.stringify(r.wt.view));
      assert.equal(r.wt.view.stopIndex, index);
      const ed = vscode.window.visibleTextEditors.find(e => e.document.uri.fsPath.endsWith('/' + file));
      assert.ok(ed);
      assert.equal(ed.selection.active.line, line - 1);
      assert.equal(r.runtime.highlighter.rangesFor(ed.document.uri)[0].start, line);
      assert.equal(r.runtime.actions.tour.index, index);
      assert.equal(r.tourThread.comments[0].body, index ? 'Return 6.' : 'Pass 3.');
      assert.equal(r.tourThread.uri.toString(), ed.document.uri.toString());
    };
    check('entry.js', 1, 0);
    await cmd('tourNext');
    check('double.js', 2, 1);
    await r.handleWalkthrough({ action: 'answerStep', delta: -1 });
    check('entry.js', 1, 0);
    await cmd('tourEnd');
    assert.deepEqual(r.runtime.highlighter.files(), []);
    assert.equal(r.wt.mode, 'inbox');
    assert.equal(r.tourThread, null);
    const selected = await vscode.window.showTextDocument(vscode.Uri.joinPath(vscode.workspace.workspaceFolders[0].uri, 'double.js'));
    selected.selection = new vscode.Selection(1, 2, 2, 0);
    await cmd('exploreSelection');
    await r.handleWalkthrough({ action: 'explore', question: 'Explain this selection.' });
    assert.equal(r.wt.view.stopTotal, 1);
    assert.equal(r.wt.view.location, 'double.js:2');
    assert.equal(r.tourThread.comments[0].body, 'Return 6.');
    await cmd('tourEnd');
    assert.equal(r.wt.target, null);
    await r.handleWalkthrough({ action: 'explore', question: 'double' });
    check('entry.js', 1, 0);
    await cmd('tourEnd');
    // Whole project: names first, then only the files asked for, and a tour across unchanged code.
    await r.handleWalkthrough({ action: 'explore', question: 'How does it work?', scope: 'project' });
    check('entry.js', 1, 0);
    assert.match(packets[0].map, /double\.js/);
    assert.doesNotMatch(JSON.stringify(packets[0]), /return n \* 2/);
    assert.deepEqual(packets[1].evidence.map(e => e.rel), ['entry.js', 'double.js']);
    assert.equal(r.wt.view.filesRead.length, 2);
    await cmd('tourNext');
    check('double.js', 2, 1);
    await r.handleWalkthrough({ action: 'openRead', index: 0 });
    assert.ok(vscode.window.activeTextEditor.document.uri.fsPath.endsWith('/entry.js'));
    await cmd('tourEnd');
    await r.handleWalkthrough({ action: 'explore', question: 'double' });
    check('entry.js', 1, 0);
    const edit = new vscode.WorkspaceEdit();
    edit.insert(r.tourThread.uri, new vscode.Position(0, 0), '// changed\n');
    await vscode.workspace.applyEdit(edit);
    assert.equal(r.wt.status, 'stale');
    assert.deepEqual(r.runtime.highlighter.files(), []);
    assert.equal(r.tourThread, null);
    await vscode.commands.executeCommand('workbench.action.revertAndCloseActiveEditor');
    console.log('PASS Cursor inline explanation, stale cleanup,  Ask, source highlights, command and sidebar navigation, cleanup');
  } finally {
    r.explanationConfig = config;
    server.close();
  }
};
