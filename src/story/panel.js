'use strict';
// The editor tab a story is told in. The policy below also binds the locked page inside it: no network, no frames, no forms.
const fs = require('fs'), path = require('path'), crypto = require('crypto');
const DIR = path.join(__dirname, '../../media/story');
const read = (name, as = 'utf8') => fs.readFileSync(path.join(DIR, name), as);

// The locked page has no origin, so it cannot load files: libraries and fonts travel inside it.
let kit = null;
const face = (file, range) => `@font-face{font-family:'Shantell Sans';font-weight:300 800;font-display:block;src:url(data:font/woff2;base64,${read(`vendor/${file}`, 'base64')}) format('woff2');unicode-range:${range}}`;
// Short sounds by name, as plain Uint8Arrays like the clips: a Buffer has its own JSON form.
const sounds = () => Object.fromEntries((fs.existsSync(path.join(DIR, 'sounds')) ? fs.readdirSync(path.join(DIR, 'sounds')) : [])
  .filter(f => f.endsWith('.flac')).map(f => [f.slice(0, -5), new Uint8Array(read(`sounds/${f}`, null))]));
const loadKit = () => (kit ||= {
  type: 'kit', js: read('kit.js'), css: read('kit.css'), rough: read('vendor/rough.js'), d3: read('vendor/d3.min.js'), sounds: sounds(),
  fonts: [face('shantell-sans.woff2', 'U+20-FF,U+2013-2014,U+2018-201E,U+2022,U+2026,U+20AC,U+2191,U+2193,U+2212'),
    face('shantell-sans-ext.woff2', 'U+100-24F,U+20A0-20AB,U+20AD-20C0,U+2113'), face('shantell-sans-extra.woff2', 'U+3A9,U+3C0,U+2070-2089,U+2190,U+2192,U+2194-2199,U+2202-222B,U+2248-2265,U+25A0-25FF,U+2713-2714')].join('\n'),
});

function pageHtml({ nonce, asset, source }) {
  const icon = d => `<svg viewBox="0 0 24 24" aria-hidden="true">${d}</svg>`;
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>Vetted story</title>
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; script-src 'nonce-${nonce}'; style-src ${source} 'unsafe-inline'; font-src data:; img-src data: blob:; media-src blob:; connect-src 'none'; frame-src 'none'; form-action 'none'; base-uri 'none'">
<meta name="viewport" content="width=device-width, initial-scale=1">
<style id="fonts"></style><link rel="stylesheet" href="${asset('kit.css')}"><link rel="stylesheet" href="${asset('notebook.css')}"></head>
<body>
<main id="stage" aria-label="Story">
  <div id="sheet"><svg id="scribbles" viewBox="0 0 1280 720" aria-hidden="true"></svg></div>
  <section id="cover" class="sheet" hidden><div class="in">
    <p id="asked" class="asked"></p><h1 id="coverTitle"></h1><p id="opening" class="opening"></p>
    <div id="begin" class="begin"><button id="start" type="button">Tell me the story</button>
      <p class="hint"><label><input id="aloud" type="checkbox">Read it aloud</label> <span id="reader"></span> <button id="otherVoice" class="bare" type="button">Change the voice</button></p></div>
  </div></section>
  <section id="wait" class="sheet waiting"><div class="in">
    <p id="asked2" class="asked" style="margin:0 auto 18px"></p>
    <svg viewBox="0 0 210 96" aria-hidden="true"><path class="loop" d="M8 66 C30 10 58 12 52 48 C46 84 24 74 40 46 C58 14 96 12 92 48 C88 84 66 74 82 46 C100 14 138 12 134 48 C130 84 108 74 124 46 C142 16 172 20 202 58"/></svg>
    <h2 id="waitTitle">Reading before the story starts</h2><p id="waitText" role="status"></p>
    <button id="waitSkip" type="button" hidden>Go on without the drawing</button><button id="giveUp" type="button">Never mind</button><button id="retry" type="button" hidden>Try again</button>
  </div></section>
</main>
<footer id="foot">
  <div id="failed" role="status" hidden><span id="failedText"></span><button id="redraw" type="button">Draw again</button></div>
  <div id="caption" role="group" aria-label="What is being said"></div>
  <div id="turn" role="status"></div>
  <div id="reply" role="status"></div>
  <div id="line" role="group" aria-label="Story timeline"></div>
  <div id="circled" hidden><span>You marked</span><b id="circledText"></b><button id="uncircle" class="bare" type="button">Clear</button></div>
  <div id="tools">
    <button id="prev" class="icon" type="button" aria-label="Back one step" title="Back (Left arrow, Shift for a page)">${icon('<path d="M15 5 L7 12 L15 19"/>')}</button>
    <button id="play" class="icon" type="button">${icon('')}</button>
    <button id="next" class="icon" type="button" aria-label="Forward one step" title="Next (Right arrow, Shift for a page)">${icon('<path d="M9 5 L17 12 L9 19"/>')}</button>
    <span id="where"></span>
    <select id="rate" aria-label="Reading speed" title="Reading speed"></select>
    <button id="voice" class="icon" type="button" aria-label="Voice">${icon('<path d="M4 9 V15 H8 L13 19 V5 L8 9 Z"/><path d="M16.5 9 C18 10.5 18 13.5 16.5 15"/>')}</button>
    <button id="pen" type="button" aria-pressed="false" title="Draw on the page. Circle something to ask about it (D)">Scribble</button>
    <button id="pinned" type="button" hidden title="Stop here and read these lines in the file (F)">${icon('<path d="M9 3 H15 L14 10 L18 14 H6 L10 10 Z"/><path d="M12 14 V21"/>')}<span class="sr">Stop and read </span><span id="pinnedAt"></span></button>
    <button id="erase" type="button" hidden>Undo</button>
    <form id="ask"><label class="sr" for="question">Ask about this</label><input id="question" type="text" maxlength="600" autocomplete="off" placeholder="Stop me and ask"><button id="sendAsk">Ask</button></form>
  </div>
</footer>
<script nonce="${nonce}" src="${asset('cutout.js')}"></script>
<script nonce="${nonce}" src="${asset('notebook.js')}"></script></body></html>`;
}

// on(message) gets what the notebook reports; closed() runs once when the tab goes away.
function openPanel(vscode, { on, closed }) {
  const panel = vscode.window.createWebviewPanel('vetted.story', 'Story', vscode.ViewColumn.Active, {
    enableScripts: true, retainContextWhenHidden: true, localResourceRoots: [vscode.Uri.file(DIR)],
  });
  const web = panel.webview, asset = name => String(web.asWebviewUri(vscode.Uri.file(path.join(DIR, name))));
  let held = [], ready = false;
  const send = m => { if (ready) void web.postMessage({ host: m }); else held.push(m); };
  // An empty notebook for the next story. Messages wait until its page has loaded.
  const fresh = () => {
    ready = false; held = [];
    panel.title = 'Story';
    web.html = pageHtml({ nonce: crypto.randomBytes(18).toString('base64url'), source: web.cspSource, asset });
  };
  web.onDidReceiveMessage(m => {
    if (m?.type !== 'ready') return on(m);
    const again = ready; // the editor loaded the page a second time, so it is empty
    ready = true;
    send(loadKit());
    held.splice(0).forEach(send);
    if (again) on({ type: 'again' });
  });
  panel.onDidDispose(closed);
  fresh();
  return { send, fresh, rename: title => { panel.title = title; }, reveal: () => panel.reveal(), get column() { return panel.viewColumn; }, dispose: () => panel.dispose() };
}

module.exports = { openPanel, pageHtml, loadKit };
