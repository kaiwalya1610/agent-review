'use strict';
// Run as --extensionTestsPath in a disposable workspace containing entry.js and double.js, on macOS.
// Speaks through the real `say`, and watches it with pgrep.
const vscode = require('vscode'), assert = require('node:assert/strict'), http = require('node:http');
const { execFileSync } = require('node:child_process');

const sleep = ms => new Promise(r => setTimeout(r, ms));
const saying = () => { try { return execFileSync('pgrep', ['-x', 'say'], { encoding: 'utf8' }).trim().split('\n').filter(Boolean); } catch { return []; } };
async function until(fn, what, ms = 15000) {
  const end = Date.now() + ms;
  while (Date.now() < end) { if (fn()) return; await sleep(50); }
  throw new Error('timed out: ' + what);
}

exports.run = async () => {
  const r = await vscode.extensions.getExtension('kaiwalya1610.vetted').activate();
  const cmd = name => vscode.commands.executeCommand('agentReview.' + name);
  const conf = vscode.workspace.getConfiguration('agentReview');
  const server = http.createServer(async (req, res) => {
    let body = '';
    for await (const chunk of req) body += chunk;
    const packet = JSON.parse(JSON.parse(body).messages.at(-1).content);
    const stops = ['entry.js', 'double.js'].map((rel, i) => ({
      anchor: packet.evidence.find(e => e.rel === rel)?.id, startLine: i + 1, endLine: i + 1,
      title: i ? 'Double' : 'Call',
      explanation: i ? 'Return **six**.' : 'This line passes three to the double function, and then prints whatever comes back from it, so it is the start of the whole program.',
    }));
    const content = JSON.stringify({ stops, sections: stops.map(s => ({ title: s.title, text: s.explanation })) });
    res.end(JSON.stringify({ choices: [{ message: { content } }] }));
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const config = r.explanationConfig;
  r.explanationConfig = () => ({ ...config.call(r), chain: ['openai'], authorized: true, endpoint: 'http://127.0.0.1:' + server.address().port, model: 'fixture' });
  const log = [];
  const ok = m => { log.push(m); console.log('ok - ' + m); };
  try {
    assert.equal(conf.get('voice.enabled'), true, 'voice is on by default');
    assert.equal(conf.get('voice.engine'), 'local');
    assert.deepEqual(saying(), [], 'no say running before the tour');

    await r.handleWalkthrough({ action: 'explore', question: 'double' });
    await until(() => saying().length === 1, 'say starts for stop 1');
    const first = saying()[0];
    assert.equal(r.activeTour.index, 0);
    assert.match(r.tourThread.comments[1].body.value, /Pause\]\(command:agentReview\.tourPause\)/);
    ok(`stop 1 is spoken (say pid ${first})`);

    await cmd('tourNext');
    await until(() => saying().length === 1 && saying()[0] !== first, 'say restarts for stop 2');
    ok('Next cuts stop 1 and speaks stop 2');
    await cmd('tourPrevious');
    await until(() => saying().length === 1, 'say runs for stop 1 again');

    await cmd('tourPause');
    await until(() => saying().length === 0, 'pause kills say');
    assert.equal(r.activeTour.paused, true);
    assert.match(r.tourThread.comments[1].body.value, /Resume\]/);
    ok('Pause kills the audio and the link becomes Resume');

    // Look around: open the other file and scroll. The tour must not pull back.
    const other = await vscode.window.showTextDocument(vscode.Uri.joinPath(vscode.workspace.workspaceFolders[0].uri, 'double.js'));
    other.selection = new vscode.Selection(2, 0, 2, 0);
    await sleep(1500);
    assert.ok(vscode.window.activeTextEditor.document.uri.fsPath.endsWith('/double.js'));
    assert.equal(vscode.window.activeTextEditor.selection.active.line, 2);
    assert.equal(r.activeTour.index, 0);
    assert.deepEqual(saying(), []);
    ok('while paused, moving to double.js stays there and stays silent');
    await r.handleWalkthrough({ action: 'showStop' });
    await sleep(500);
    assert.deepEqual([r.activeTour.paused, saying().length], [true, 0]);
    ok('while paused, the sidebar link shows the stop silently');
    await vscode.window.showTextDocument(other.document);

    await cmd('tourPause');
    await until(() => saying().length === 1, 'resume speaks again');
    const back = vscode.window.visibleTextEditors.find(e => e.document.uri.fsPath.endsWith('/entry.js'));
    console.log('after resume: active=' + (vscode.window.activeTextEditor?.document.uri.fsPath || 'none') + ' visible=' + vscode.window.visibleTextEditors.map(e => e.document.uri.fsPath.split('/').pop()).join(','));
    assert.ok(back, 'resume reopens the stop file');
    assert.equal(back.selection.active.line, 0);
    assert.equal(r.runtime.highlighter.rangesFor(back.document.uri)[0].start, 1);
    assert.equal(r.activeTour.index, 0);
    assert.equal(r.activeTour.paused, false);
    ok('Resume reopens entry.js at the stop and replays its narration');

    await cmd('tourEnd');
    await until(() => saying().length === 0, 'end kills say');
    ok('End kills the audio');

    // Autoplay: stop 1 is read to the end, then the tour moves on by itself.
    await conf.update('voice.autoplay', true, vscode.ConfigurationTarget.Global);
    await r.handleWalkthrough({ action: 'explore', question: 'double' });
    await until(() => saying().length === 1, 'say starts for autoplay');
    await until(() => r.activeTour && r.activeTour.index === 1, 'autoplay advances to stop 2', 30000);
    await until(() => saying().length === 0, 'stop 2 finishes', 15000);
    await sleep(1000);
    assert.equal(r.activeTour.index, 1, 'the last stop stays');
    ok('Autoplay advances after the clip ends and rests on the last stop');
    await cmd('tourEnd');
    await conf.update('voice.autoplay', undefined, vscode.ConfigurationTarget.Global);

    // A change of speed while a stop is read starts it over at that speed.
    await r.handleWalkthrough({ action: 'explore', question: 'double' });
    await until(() => saying().length === 1, 'say starts at normal speed');
    const normal = saying()[0];
    await conf.update('voice.speed', 1.5, vscode.ConfigurationTarget.Global);
    await until(() => saying().length === 1 && saying()[0] !== normal, 'say restarts at 1.5x');
    assert.equal(execFileSync('ps', ['-o', 'args=', '-p', saying()[0]], { encoding: 'utf8' }).trim(), 'say -r 263 -f -');
    assert.match(r.tourThread.comments[1].body.value, /1\.5x\]/);
    assert.equal(r.activeTour.index, 0);
    ok('changing the speed to 1.5x re-reads the stop at that speed');
    await cmd('tourEnd');
    await conf.update('voice.speed', undefined, vscode.ConfigurationTarget.Global);

    // Voice off: nothing is spoken and there is no Pause link.
    await conf.update('voice.enabled', false, vscode.ConfigurationTarget.Global);
    await r.handleWalkthrough({ action: 'explore', question: 'double' });
    await sleep(1500);
    assert.deepEqual(saying(), []);
    assert.doesNotMatch(r.tourThread.comments[1].body.value, /tourPause/);
    ok('Voice off is silent');
    await cmd('tourEnd');
    await conf.update('voice.enabled', undefined, vscode.ConfigurationTarget.Global);

    // The voice card of the AI tab: a real voice from the list, saved and heard.
    const { voice } = await r.getAiState();
    assert.ok(voice.localVoices.some(v => v.name === 'Samantha'), voice.localVoices.length + ' voices');
    const sample = r.handleAi({ action: 'playVoice', engine: 'local', localVoice: 'Samantha', model: voice.model, voice: voice.voice });
    await until(() => saying().length === 1, 'the sample is spoken');
    assert.equal(vscode.workspace.getConfiguration('agentReview').get('voice.localVoice'), 'Samantha');
    assert.equal(execFileSync('ps', ['-o', 'args=', '-p', saying()[0]], { encoding: 'utf8' }).trim(), 'say -v Samantha -f -');
    await r.handleAi({ action: 'stopVoice' });
    await sample;
    assert.deepEqual(saying(), []);
    await r.handleAi({ action: 'saveVoice', engine: 'local', localVoice: '', model: voice.model, voice: voice.voice });
    assert.equal(vscode.workspace.getConfiguration('agentReview').inspect('voice.localVoice').globalValue, undefined);
    ok('the AI tab lists ' + voice.localVoices.length + ' voices, and saves, plays and stops a sample');

    console.log('PASS voice narration in Cursor: ' + log.length + ' checks');
  } finally {
    r.explanationConfig = config;
    server.close();
  }
};
