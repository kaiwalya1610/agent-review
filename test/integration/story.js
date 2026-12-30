'use strict';
// Run as --extensionTestsPath in a disposable workspace containing entry.js and double.js.
// A story from question to drawn page in the real editor, with a stand-in AI, and what a hostile page can reach from there.
const vscode = require('vscode'), assert = require('node:assert/strict'), http = require('node:http'), dgram = require('node:dgram'), os = require('node:os');
const sleep = ms => new Promise(r => setTimeout(r, ms));
async function until(fn, what, ms = 20000) {
  const end = Date.now() + ms;
  while (Date.now() < end) { if (fn()) return; await sleep(50); }
  throw new Error('timed out: ' + what);
}

exports.run = async () => {
  const r = await vscode.extensions.getExtension('kaiwalya1610.vetted').activate(), conf = vscode.workspace.getConfiguration('agentReview');
  const strays = []; let stun = 0, asked = 0;
  const udp = dgram.createSocket('udp4'); udp.on('message', () => { stun++; }); await new Promise(done => udp.bind(0, '0.0.0.0', done));
  const lan = Object.values(os.networkInterfaces()).flat().find(i => i.family === 'IPv4' && !i.internal)?.address || '127.0.0.1';
  const server = http.createServer(async (req, res) => {
    if (req.method !== 'POST') { strays.push(req.url); res.setHeader('access-control-allow-origin', '*'); return res.end('x'); }
    asked++;
    let body = '';
    for await (const chunk of req) body += chunk;
    const { messages } = JSON.parse(body), packet = JSON.parse(messages.at(-1).content), brief = messages.map(m => m.content).join('\n');
    const id = packet.evidence.find(e => e.rel === 'double.js')?.id, L = `http://127.0.0.1:${server.address().port}`;
    const page = n => n === 1 ? `<real-code ref="${story.uses}" style="position:absolute;left:60px;top:200px;width:560px"></real-code><script>
      const box = pen.box(700, 200, 220, 120, "three goes in", { fill: "marker" });
      if (box.box.w !== 220 || pen.text(700, 400, "six comes out").box.w < 100) throw new Error("words were not measured");
      story.at(1, () => document.querySelector("real-code .where").click());</script>`
      : `<script>pen.text(80, 80, "ways out"); const tries = [() => fetch("${L}/fetch"), () => import("${L}/import"), () => { new Image().src = "${L}/img"; },
      () => { document.head.append(Object.assign(document.createElement("link"), { rel: "prerender", href: "${L}/prerender" })); },
      () => document.body.insertAdjacentHTML("beforeend", '<iframe srcdoc="<p>x</p>"></iframe><link rel="dns-prefetch" href="${L}/dns">'),
      () => { const p = new RTCPeerConnection({ iceServers: [{ urls: "stun:${lan}:${udp.address().port}" }] }); p.createDataChannel("x"); p.createOffer().then(o => p.setLocalDescription(o)); },
      () => parent.postMessage({ host: { type: "failed", text: "FORGED" } }, "*")];
      for (const t of tries) { try { Promise.resolve(t()).catch(() => {}); } catch {} }
      if (window.length) throw new Error("a nested frame got in");
      story.at(0, () => setTimeout(() => { location.href = "${L}/navigate"; }, 600));</script>`;
    if (id) story.uses = id;
    const beats = [{ say: 'Three goes in.' }, { say: 'Six comes out.' }];
    const content = /You illustrate one page/.test(brief) ? page(packet.page) : JSON.stringify({ title: 'Three becomes six', look: 'ink', opening: ['Once there was a three.'], ideas: ['And four?'], pages: [{ title: 'The machine', beats, draw: 'a machine', uses: [id] }, { title: 'Ways out', beats, draw: 'a wall', uses: [] }] });
    res.end(JSON.stringify({ choices: [{ message: { content } }] }));
  });
  const story = { uses: '' };
  await new Promise(done => server.listen(0, '127.0.0.1', done));
  const config = r.explanationConfig, onStory = r.onStory, heard = [], ok = m => { heard.checks = (heard.checks || 0) + 1; console.log('ok - ' + m); };
  r.explanationConfig = () => ({ ...config.call(r), chain: ['openai'], authorized: true, endpoint: 'http://127.0.0.1:' + server.address().port, model: 'fixture' });
  r.onStory = function (m) { heard.push(m); return onStory.call(this, m); };
  const tab = () => vscode.window.tabGroups.all.flatMap(g => g.tabs).find(t => /vetted\.story/.test(t.input?.viewType || ''));
  try {
    await conf.update('voice.enabled', false, vscode.ConfigurationTarget.Global);
    await r.handleWalkthrough({ action: 'explore', format: 'story', question: 'double' });
    await until(() => heard.some(m => m.type === 'at' && m.scene === 'cover'), 'the title page').catch(e => { throw new Error(`${e.message}: ${JSON.stringify({ status: r.wt.status, says: r.wt.view?.explanation, told: !!r.story?.script, tab: !!r.storyTab, heard })}`); });
    assert.equal(tab()?.label, 'Three becomes six');
    ok('a question opens a story tab with its title');
    if (process.env.VETTED_LOOK) await sleep(Number(process.env.VETTED_LOOK));

    // The reader's place comes from the host when a tab is opened again, so this walks the story without a mouse.
    const goTo = async (scene, beat) => { r.storyTab.dispose(); await until(() => !tab(), 'the tab closes'); r.story.at(scene, beat); heard.length = 0; r.showStory(); await until(() => heard.some(m => m.type === 'at' && m.scene === scene && m.beat === beat), `${scene} beat ${beat}`); };
    await goTo('p1', 1);
    ok('a closed story opens again where it was stopped');
    await until(() => heard.some(m => m.type === 'open'), 'the drawn page comes up and its script runs');
    await until(() => heard.some(m => m.type === 'code' && m.cards.length), 'the page says which lines it shows');
    await until(() => vscode.window.visibleTextEditors.some(e => e.document.uri.fsPath.endsWith('/double.js')), 'the code opens');
    assert.deepEqual(heard.filter(m => m.type === 'broke'), []);
    ok('a page is drawn, measures its words, and opens the real code');
    if (process.env.VETTED_LOOK) await sleep(Number(process.env.VETTED_LOOK));

    const code = () => vscode.window.visibleTextEditors.find(e => e.document.uri.fsPath.endsWith('/double.js'));
    await until(() => r.story.pinNow, 'the lines are pinned');
    await r.onStory({ type: 'readPin' });
    await until(() => r.pinHome && [...r.pinned.values()].some(p => p.thread?.collapsibleState === vscode.CommentThreadCollapsibleState.Expanded), 'the pin opens with its words');
    assert.ok(vscode.window.tabGroups.all.length === 2 && r.pinHome.column !== r.storyTab.column, 'the file is beside the board');
    assert.equal(code().document.isDirty, false);
    ok('the lines are pinned in the real file, beside the board');
    const [pin] = r.story.pins, { scene, beat } = pin.says[0];
    heard.length = 0;
    await vscode.commands.executeCommand('agentReview.hearPin', scene, beat);
    await until(() => heard.some(m => m.type === 'at' && m.scene === scene && m.beat === beat), 'the pin plays its part');
    ok('a pin goes back to its part of the story');

    await goTo('p2', 0);
    await sleep(3500);
    assert.deepEqual([strays, stun], [[], 0]);
    assert.deepEqual(heard.filter(m => m.type === 'broke' || m.type === 'retry'), []);
    ok('a hostile page reaches nothing: no request, no WebRTC, no frame');

    r.closeStory();
    await until(() => !tab(), 'the story closes');
    ok('ending the story closes its tab');

    await r.storyWrites;
    assert.equal(r.wt.saved[0]?.title, 'Three becomes six');
    const calls = asked;
    await r.handleWalkthrough({ action: 'openSaved', id: r.wt.saved[0].id });
    await until(() => tab()?.label === 'Three becomes six', 'the saved story opens');
    await sleep(500);
    assert.equal(asked, calls);
    assert.equal(r.pinned.size, 1);
    ok('a saved story opens again with its pin and without asking an AI');
    r.story.dropped = true; r.closeStory();
    for (const s of r.wt.saved) await r.shelf.remove(s.id); // the workspace is a disposable one
    console.log('PASS stories in the editor: ' + heard.checks + ' checks');
  } finally {
    r.explanationConfig = config; r.onStory = onStory;
    await conf.update('voice.enabled', undefined, vscode.ConfigurationTarget.Global);
    server.close(); udp.close();
  }
};
