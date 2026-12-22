/**
 * The architecture map's webview: a flowchart of file (or folder) cards showing what each one does and
 * what it defines, with an inspector, search, folder colours and a guided tour. Plain strings and no
 * vscode import, so the page can also be opened in a browser to check it.
 */
import { NODE_H, NODE_W } from './archgraph';

/** Above this many source files the "Files" view is off: open one folder first. */
export const FILE_CARDS_MAX = 300;
/** How long the tour shows each card before moving on. */
const STEP_MS = 6000;

export const MAP_CSS = `
  [hidden] { display: none !important; }
  body { display: flex; flex-direction: column; height: 100vh; overflow: hidden; }
  button:focus-visible, input:focus-visible, .card:focus-visible { outline: 2px solid var(--vscode-focusBorder); outline-offset: 2px; }

  #title { margin: 0; }
  #crumbs { display: flex; align-items: center; gap: 2px; min-width: 0; font: 12px var(--vscode-editor-font-family); }
  #crumbs .link { background: none; border: 0; padding: 0 3px; color: var(--vscode-textLink-foreground); }
  #crumbs .link:hover { background: none; text-decoration: underline; }
  #crumbs .sep { color: var(--vscode-descriptionForeground); }
  #crumbs .here { font-weight: 600; padding: 0 3px; }
  #count { font-size: 12px; color: var(--vscode-descriptionForeground); }
  #focusBar { display: flex; align-items: center; gap: 6px; font-size: 12px; }
  #focusBar[hidden] { display: none; }
  #focusBar b { font-weight: 600; }
  #focusBar button { background: none; border: 0; padding: 0 3px; color: var(--vscode-textLink-foreground); cursor: pointer; }
  #focusBar button:hover { text-decoration: underline; }
  #search {
    margin-left: auto; width: 200px; font: inherit; padding: 3px 8px; border-radius: 4px;
    background: var(--vscode-input-background); color: var(--vscode-input-foreground);
    border: 1px solid var(--vscode-input-border, var(--vscode-panel-border));
  }
  .seg { display: inline-flex; border: 1px solid var(--vscode-panel-border); border-radius: 5px; overflow: hidden; }
  .seg button { border: 0; border-radius: 0; background: transparent; color: inherit; }
  .seg button.on { background: var(--vscode-button-background); color: var(--vscode-button-foreground); }
  .seg button:disabled { opacity: .4; cursor: not-allowed; }

  #wrap { flex: 1; min-height: 0; display: flex; position: relative; overflow: hidden; }
  #canvas { flex: 1; position: relative; overflow: hidden; cursor: grab; }
  #tip {
    position: absolute; left: 12px; top: 38px; max-width: calc(100% - 24px); z-index: 3; pointer-events: none; font-size: 12px; padding: 2px 8px; border-radius: 4px;
    color: var(--vscode-descriptionForeground); background: color-mix(in srgb, var(--vscode-editor-background) 85%, transparent);
  }
  #key {
    position: absolute; left: 12px; top: 8px; z-index: 3; display: flex; flex-wrap: wrap; align-items: center; gap: 4px 7px; padding: 3px 8px; border-radius: 6px;
    pointer-events: none; font-size: 11px; color: var(--vscode-descriptionForeground); background: color-mix(in srgb, var(--vscode-editor-background) 85%, transparent);
  }
  #key .kt { position: static; }
  #key .ka { position: relative; width: 22px; border-top: 1.5px solid currentColor; }
  #key .ka::after { content: ''; position: absolute; right: -2px; top: -5px; border: 4px solid transparent; border-left: 7px solid currentColor; border-right: 0; }
  #key .kc { position: relative; padding-left: 26px; }
  #key .kc::before { content: ''; position: absolute; left: 0; top: 50%; width: 20px; border-top: 1.5px dashed var(--vscode-charts-red, #f14c4c); }
  #key code { padding: 0 6px; border-radius: 6px; font: 10.5px/16px var(--vscode-editor-font-family); border: 1px solid var(--vscode-panel-border); }
  #canvas.dragging { cursor: grabbing; }
  #empty { position: absolute; inset: 0; display: flex; align-items: center; justify-content: center; }
  #world { position: absolute; left: 0; top: 0; transform-origin: 0 0; }
  #world.glide { transition: transform .6s cubic-bezier(.2, .7, .2, 1); }

  #edges { position: absolute; left: 0; top: 0; overflow: visible; pointer-events: none; }
  .edge { fill: none; stroke: var(--vscode-descriptionForeground); opacity: .25; transition: opacity .25s; }
  .edge.cycle { stroke: var(--vscode-charts-red, #f14c4c); stroke-dasharray: 4 4; opacity: .6; }
  .edge.via { stroke-dasharray: 2 5; opacity: .5; }
  .elabel.vialabel { font-style: italic; }
  .edge.on, .edge.path { opacity: 1; stroke-dasharray: 8 6; animation: flow .9s linear infinite; }
  .edge.on { stroke: var(--c); }
  .edge.path { stroke: var(--vscode-charts-blue, #3b8eea); }
  .edge.faint { opacity: .06; }
  /* Routes run from the caller down to what it calls; the dashes move the same way. */
  @keyframes flow { to { stroke-dashoffset: -28; } }
  .pulse { fill: var(--c); filter: drop-shadow(0 0 6px var(--c)); }
  /* Every arrow is labelled with what it calls and what that returns; the focused card's arrows list it all. */
  .elabel {
    position: absolute; z-index: 3; max-width: 200px; padding: 0 7px; border-radius: 6px; pointer-events: none; transform: translate(-50%, -50%);
    font: 10.5px/16px var(--vscode-editor-font-family); white-space: nowrap; color: var(--vscode-descriptionForeground);
    background: var(--vscode-editor-background); border: 1px solid color-mix(in srgb, var(--c) 35%, var(--vscode-panel-border)); transition: opacity .2s;
  }
  .elabel .short, .elabel .full > div { display: block; overflow: hidden; text-overflow: ellipsis; }
  .elabel .full { display: none; }
  .elabel .fn { color: var(--vscode-editor-foreground); }
  .elabel .ret { color: color-mix(in srgb, var(--c) 65%, var(--vscode-editor-foreground)); }
  .elabel.big {
    z-index: 4; max-width: 300px; padding: 4px 9px; border-color: var(--c); font-size: 11px; line-height: 17px;
    background: var(--vscode-editorWidget-background, var(--vscode-editor-background)); box-shadow: 0 4px 14px rgba(0, 0, 0, .25);
  }
  .elabel.big .short { display: none; }
  .elabel.big .full { display: block; }
  .elabel .head { font-family: var(--vscode-font-family); }
  .elabel.hide { opacity: 0; }
  /* visibility, not display: labels are measured while far out too. */
  #world.far .elabel { visibility: hidden; }
  .flowtag {
    position: absolute; top: -10px; left: 14px; z-index: 2; padding: 0 8px; border-radius: 999px; pointer-events: none;
    font: 700 10px/18px var(--vscode-font-family); letter-spacing: .06em; white-space: nowrap;
  }
  .flowtag.start { background: var(--vscode-charts-green, #388a34); color: #fff; }
  .flowtag.end, .flowtag.alone { background: var(--vscode-editorWidget-background, var(--vscode-editor-background)); color: var(--vscode-descriptionForeground); border: 1px solid var(--vscode-panel-border); line-height: 16px; }
  .flowtag.alone { border-style: dashed; font-weight: 600; letter-spacing: 0; }
  #world.far .flowtag { font-size: 16px; line-height: 26px; top: -15px; }

  .card {
    position: absolute; width: ${NODE_W}px; height: ${NODE_H}px; padding: 10px 12px 10px 16px; border-radius: 10px;
    display: flex; flex-direction: column; gap: 3px; cursor: pointer; z-index: 1;
    background: color-mix(in srgb, var(--c) 7%, var(--vscode-editorWidget-background, var(--vscode-editor-background)));
    border: 1px solid color-mix(in srgb, var(--c) 30%, var(--vscode-panel-border));
    box-shadow: inset 4px 0 0 var(--c);
    transition: opacity .2s, transform .25s, box-shadow .2s, border-color .2s;
  }
  .card:hover { border-color: var(--c); }
  .card.dim { opacity: .25; }
  .card.sel { box-shadow: inset 4px 0 0 var(--c), 0 0 0 2px var(--vscode-focusBorder); }
  .card.lit { box-shadow: inset 4px 0 0 var(--c), 0 0 0 3px var(--vscode-charts-blue, #3b8eea); }
  .card.current { box-shadow: inset 4px 0 0 var(--c), 0 0 0 3px var(--vscode-charts-yellow, #e5b400); animation: here 2.4s ease-in-out infinite; }
  .card.spot { z-index: 2; transform: scale(1.05); box-shadow: inset 4px 0 0 var(--c), 0 0 0 3px var(--c), 0 12px 32px color-mix(in srgb, var(--c) 40%, transparent); }
  @keyframes here { 50% { box-shadow: inset 4px 0 0 var(--c), 0 0 0 7px color-mix(in srgb, var(--vscode-charts-yellow, #e5b400) 35%, transparent); } }
  .top { display: flex; align-items: baseline; gap: 8px; min-width: 0; }
  .name { font: 600 14px/1.25 var(--vscode-editor-font-family); white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
  .uses { margin-left: auto; font-size: 11px; white-space: nowrap; color: var(--vscode-descriptionForeground); }
  .where { font-size: 11px; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; color: color-mix(in srgb, var(--c) 70%, var(--vscode-editor-foreground)); }
  .desc { font-size: 12px; line-height: 1.35; display: -webkit-box; -webkit-line-clamp: 2; -webkit-box-orient: vertical; overflow: hidden; }
  .desc.auto { color: var(--vscode-descriptionForeground); }
  .desc:empty { display: none; }
  .keys { list-style: none; margin: auto 0 0; padding: 6px 0 0; display: grid; gap: 1px; border-top: 1px solid color-mix(in srgb, var(--c) 18%, transparent); }
  .keys li { font-size: 11.5px; line-height: 1.45; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
  .keys b { display: inline-block; width: 12px; margin-right: 4px; text-align: center; font: 700 11px var(--vscode-editor-font-family); color: color-mix(in srgb, var(--c) 75%, var(--vscode-editor-foreground)); }
  .keys .fn { font-family: var(--vscode-editor-font-family); font-weight: 600; }
  .keys .what { color: var(--vscode-descriptionForeground); }
  .keys .what::before { content: ' – '; }
  .keys .more { color: var(--vscode-descriptionForeground); }
  .badge {
    display: none; position: absolute; top: -11px; right: -11px; min-width: 22px; height: 22px; padding: 0 6px; border-radius: 11px;
    background: var(--vscode-charts-blue, #3b8eea); color: #fff; font: 700 12px/22px var(--vscode-font-family); text-align: center;
  }
  .card.lit .badge { display: block; }
  .tag { display: none; position: absolute; top: -20px; right: 16px; font-size: 11px; font-weight: 600; color: var(--vscode-charts-yellow, #e5b400); }
  .card.current .tag { display: block; }
  #world.far .where, #world.far .desc, #world.far .keys, #world.far .uses { display: none; }
  #world.far .card { justify-content: center; }
  #world.far .name { font-size: 24px; white-space: normal; overflow-wrap: anywhere; line-height: 1.15; }

  /* Rows rise in one after another; past the first screenful they all come in together. */
  #world.enter .card { animation: rise .5s cubic-bezier(.2, .7, .2, 1) both; animation-delay: calc(min(var(--row), 8) * 80ms); }
  #world.enter .edge { animation: fade .6s both; animation-delay: calc(min(var(--rows), 8) * 80ms); }
  @keyframes rise { from { opacity: 0; transform: translateY(16px); } }
  @keyframes fade { from { opacity: 0; } }
  @media (prefers-reduced-motion: reduce) {
    #world, #world * { animation: none !important; transition: none !important; }
  }

  #legend { position: absolute; left: 12px; bottom: 12px; right: 140px; display: flex; flex-wrap: wrap; gap: 6px; z-index: 3; pointer-events: none; }
  .chip {
    pointer-events: auto; font-size: 11px; padding: 2px 10px 2px 8px; border-radius: 999px; color: var(--vscode-editor-foreground);
    background: color-mix(in srgb, var(--c) 12%, var(--vscode-editor-background)); border: 1px solid color-mix(in srgb, var(--c) 45%, transparent);
  }
  .chip::before { content: ''; display: inline-block; width: 8px; height: 8px; margin-right: 6px; border-radius: 50%; background: var(--c); }
  .chip.on { background: color-mix(in srgb, var(--c) 35%, var(--vscode-editor-background)); border-color: var(--c); }
  #zoom { position: absolute; right: 12px; bottom: 12px; display: flex; gap: 4px; z-index: 3; }
  #zoom button { min-width: 28px; }

  #caption {
    position: absolute; left: 50%; bottom: 16px; transform: translateX(-50%); width: min(580px, calc(100% - 32px)); z-index: 5;
    padding: 14px 16px 12px; border-radius: 12px; overflow: hidden; background: var(--vscode-editorWidget-background, var(--vscode-editor-background));
    border: 1px solid color-mix(in srgb, var(--c) 45%, var(--vscode-panel-border)); box-shadow: 0 12px 32px rgba(0, 0, 0, .28);
  }
  #bar { position: absolute; left: 0; top: 0; width: 100%; height: 3px; background: var(--c); transform-origin: 0 50%; transform: scaleX(0); }
  #bar.run { animation: fill ${STEP_MS}ms linear forwards; }
  @keyframes fill { to { transform: scaleX(1); } }
  .capHead { display: flex; align-items: baseline; gap: 10px; }
  #capStep { font-size: 11px; white-space: nowrap; color: var(--vscode-descriptionForeground); }
  #capName { font: 600 16px var(--vscode-editor-font-family); overflow-wrap: anywhere; color: color-mix(in srgb, var(--c) 60%, var(--vscode-editor-foreground)); }
  #capFile { margin-left: auto; min-width: 0; font: 11px var(--vscode-editor-font-family); white-space: nowrap; overflow: hidden; text-overflow: ellipsis; color: var(--vscode-descriptionForeground); }
  #capDesc { margin: 6px 0 8px; font-size: 13px; line-height: 1.5; }
  #capFns { list-style: none; margin: 0 0 10px; padding: 0; display: grid; gap: 3px; }
  #capFns li { font-size: 12px; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; color: var(--vscode-descriptionForeground); }
  #capFns .fn { margin-right: 8px; font-family: var(--vscode-editor-font-family); color: var(--vscode-editor-foreground); }
  #capFlow { display: grid; grid-template-columns: auto minmax(0, 1fr); gap: 2px 10px; margin: 0 0 10px; font-size: 12px; }
  #capFlow:empty { display: none; }
  #capFlow dt { white-space: nowrap; color: var(--vscode-descriptionForeground); }
  #capFlow dd { margin: 0; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; color: var(--vscode-descriptionForeground); }
  #capFlow .file { margin-right: 6px; font-family: var(--vscode-editor-font-family); font-weight: 600; color: var(--vscode-editor-foreground); }
  .capBtns { display: flex; gap: 6px; }
  #capStop { margin-left: auto; }

  #side {
    position: absolute; top: 0; right: 0; bottom: 0; width: min(340px, 100%); z-index: 6; overflow: auto; padding: 14px 16px;
    background: var(--vscode-editorWidget-background, var(--vscode-editor-background)); border-left: 1px solid var(--vscode-panel-border);
    box-shadow: -12px 0 32px rgba(0, 0, 0, .22); transform: translateX(105%); transition: transform .25s cubic-bezier(.2, .7, .2, 1);
  }
  #side.open { transform: none; }
  #side .close { position: absolute; top: 10px; right: 10px; padding: 0 8px; }
  #side .title { margin-right: 36px; padding-left: 10px; border-left: 4px solid var(--c); font: 600 16px/1.3 var(--vscode-editor-font-family); overflow-wrap: anywhere; }
  #side .path { padding-left: 14px; font-size: 11px; overflow-wrap: anywhere; color: var(--vscode-descriptionForeground); }
  #side .about { margin: 12px 0 2px; font-size: 13px; line-height: 1.5; }
  #side .source { margin-bottom: 4px; font-size: 11px; color: var(--vscode-descriptionForeground); }
  #side .actions { display: flex; flex-wrap: wrap; gap: 6px; margin: 10px 0 4px; }
  #side h3 { margin: 18px 0 6px; font-size: 12px; font-weight: 600; color: var(--vscode-descriptionForeground); }
  #side ul { list-style: none; margin: 0; padding: 0; }
  .fns li { padding: 6px 8px; border-radius: 6px; cursor: pointer; }
  .fns li.m { margin-left: 14px; border-radius: 0 6px 6px 0; border-left: 1px solid var(--vscode-panel-border); }
  .fns li:hover, .links li:hover { background: var(--vscode-list-hoverBackground); }
  .fns li.hit { background: color-mix(in srgb, var(--c) 20%, transparent); }
  .fns .row { display: flex; align-items: baseline; gap: 6px; }
  .fns .glyph { width: 14px; flex: none; text-align: center; font: 700 12px var(--vscode-editor-font-family); color: color-mix(in srgb, var(--c) 75%, var(--vscode-editor-foreground)); }
  .fns .fn { font: 600 13px var(--vscode-editor-font-family); overflow-wrap: anywhere; }
  .fns .ln { margin-left: auto; font-size: 11px; white-space: nowrap; color: var(--vscode-descriptionForeground); }
  .fns .doc { margin: 2px 0 0 20px; font-size: 12px; line-height: 1.4; }
  .fns .doc.auto { color: var(--vscode-descriptionForeground); }
  .fns .sig { display: block; margin: 3px 0 0 20px; font-size: 11px; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; color: var(--vscode-descriptionForeground); }
  .fns .used { margin: 3px 0 0 20px; font-size: 11px; overflow-wrap: anywhere; color: color-mix(in srgb, var(--c) 70%, var(--vscode-editor-foreground)); }
  .links li { display: flex; flex-wrap: wrap; align-items: center; gap: 2px 8px; padding: 4px 8px; border-radius: 6px; cursor: pointer; font: 12px var(--vscode-editor-font-family); }
  .links .dot { width: 8px; height: 8px; flex: none; border-radius: 50%; background: var(--c); }
  .links .names { flex-basis: 100%; padding-left: 16px; font: 11px var(--vscode-font-family); overflow-wrap: anywhere; color: var(--vscode-descriptionForeground); }

  /* Starting points down the left: pick one and the map shows only its flow. */
  #flows {
    flex: none; width: 220px; min-height: 0; overflow: auto; padding: 8px 6px 12px; border-right: 1px solid var(--vscode-panel-border);
    background: var(--vscode-sideBar-background, var(--vscode-editorWidget-background, var(--vscode-editor-background)));
  }
  #flows h2 { margin: 8px 8px 6px; font-size: 11px; font-weight: 700; letter-spacing: .06em; text-transform: uppercase; color: var(--vscode-descriptionForeground); }
  #flowFilter {
    width: calc(100% - 8px); margin: 0 4px 6px; font: inherit; padding: 3px 8px; border-radius: 4px;
    background: var(--vscode-input-background); color: var(--vscode-input-foreground); border: 1px solid var(--vscode-input-border, var(--vscode-panel-border));
  }
  .flist { list-style: none; margin: 0 0 6px; padding: 0; }
  .flist button {
    display: flex; align-items: baseline; gap: 8px; width: 100%; padding: 4px 8px; border: 0; border-radius: 5px;
    background: none; color: inherit; text-align: left; font: 12px/1.5 var(--vscode-editor-font-family);
  }
  .flist button:hover { background: var(--vscode-list-hoverBackground); }
  .flist button.on { background: var(--vscode-list-activeSelectionBackground, var(--vscode-button-background)); color: var(--vscode-list-activeSelectionForeground, var(--vscode-button-foreground)); }
  .flist .fname { min-width: 0; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
  .flist .fcount { margin-left: auto; font: 11px var(--vscode-font-family); color: var(--vscode-descriptionForeground); }
  .flist button.on .fcount { color: inherit; opacity: .8; }
  #flowAll { margin-top: 4px; padding-top: 6px; border-top: 1px solid var(--vscode-panel-border); }
  #flowAll button { font-family: var(--vscode-font-family); }

  @media (prefers-reduced-motion: reduce) { #side { transition: none; } }
  @media (max-width: 760px) { #search { width: 140px; } #flows { width: 170px; } }
  @media (max-width: 560px) { #legend, #tip { display: none; } #flows { width: 140px; } }
`;

export const MAP_BODY = `
<div class="toolbar">
  <h1 id="title">Architecture map</h1>
  <nav id="crumbs" aria-label="Folder"></nav>
  <div id="focusBar" hidden><b id="focusText"></b><button id="focusClear">Show whole project</button></div>
  <span id="count"></span>
  <input id="search" type="search" placeholder="Find a file or function" aria-label="Find a file or function">
  <div class="seg" role="group" aria-label="Cards show"><button id="lvFiles">Files</button><button id="lvFolders">Folders</button></div>
  <button id="play" class="primary">Play tour</button>
</div>
<div id="wrap">
  <nav id="flows" aria-label="Starting points" hidden>
    <h2 id="flowHead">Starting points</h2>
    <input id="flowFilter" type="search" placeholder="Filter" aria-label="Filter starting points" hidden>
    <ul id="flowList" class="flist"></ul>
    <h2 id="aloneHead">Not linked</h2>
    <ul id="aloneList" class="flist"></ul>
    <ul id="flowAll" class="flist"><li><button id="flowWhole">Whole map (every file)</button></li></ul>
  </nav>
  <div id="canvas">
    <div id="empty" class="muted">Building map…</div>
    <div id="world"></div>
    <div id="key"><b class="flowtag start kt">START</b><i class="ka"></i><span>calls</span><code>function() → what it returns</code><i class="ka"></i><b class="flowtag end kt">END</b><span class="kc">loops back</span></div>
    <div id="tip"></div>
    <div id="legend"></div>
    <div id="zoom"><button id="zoomOut" aria-label="Zoom out">−</button><button id="zoomIn" aria-label="Zoom in">+</button><button id="fit">Fit</button></div>
    <section id="caption" hidden aria-live="polite">
      <div id="bar"></div>
      <div class="capHead"><span id="capStep"></span><span id="capName"></span><span id="capFile"></span></div>
      <p id="capDesc"></p>
      <ul id="capFns"></ul>
      <dl id="capFlow"></dl>
      <div class="capBtns"><button id="capPrev">Back</button><button id="capPlay">Pause</button><button id="capNext" class="primary">Next</button><button id="capStop">End tour</button></div>
    </section>
  </div>
  <aside id="side" aria-label="Details"></aside>
</div>`;

export const MAP_SCRIPT = `
const vscode = acquireVsCodeApi();
const NS = 'http://www.w3.org/2000/svg';
const W = ${NODE_W}, H = ${NODE_H}, FILE_CARDS_MAX = ${FILE_CARDS_MAX}, STEP_MS = ${STEP_MS};
const COLORS = ['#2aa198', '#8e7cc3', '#e07b39', '#5fa04e', '#d16d9e', '#b5654f', '#7f9a3b', '#9a8f80'];
const GLYPH = { function: 'ƒ', class: 'C', method: 'm', type: 'T' };
const reduced = matchMedia('(prefers-reduced-motion: reduce)').matches;
const $ = (id) => document.getElementById(id);
const canvas = $('canvas'), world = $('world'), side = $('side'), caption = $('caption'), legend = $('legend');

// full: the whole map as sent. g: what is on screen, the picked flow (flowStart) or the whole map (null).
let full = null, g = null, flowStart = null, outlines = {}, flow = {}, users = {}, notes = {}, pins = {}, focusInfo = null, current = null, lit = [];
let selected = null, hover = null, query = '', folder = null, tour = null;
let nodeById = new Map(), cards = new Map(), edges = [], colorOf = new Map(), edgeSvg = null;
let tx = 0, ty = 0, k = 1, touched = false, drag = null, moved = 0;

function h(tag, cls, text, parent) {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (text != null) e.textContent = text;
  if (parent) parent.appendChild(e);
  return e;
}
function s(tag, attrs, parent) {
  const e = document.createElementNS(NS, tag);
  for (const a in attrs) e.setAttribute(a, attrs[a]);
  if (parent) parent.appendChild(e);
  return e;
}
function color(n) { return colorOf.get(n.group); }
function dir(path) { const i = path.lastIndexOf('/'); return i < 0 ? '(top level)' : path.slice(0, i); }
function symbolsOf(file) { return (outlines[file] && outlines[file].symbols) || []; }
function symDoc(file, x) { return notes[file + '#' + x.name] || x.doc; }
// In the folder view, loose top-level files (src/index.ts) still get a card of their own.
function isFile(n) { return g.level === 'files' || (n.files.length === 1 && n.files[0] === n.id); }
// The assistant's note wins over the file's own doc comment. A folder only gets its package
// docstring (folder/__init__.py): one ordinary file's comment rarely describes a whole folder.
function describe(n) {
  if (notes[n.id]) return { text: notes[n.id], auto: false };
  const o = outlines[isFile(n) ? n.id : n.id + '/__init__.py'];
  return o && o.doc ? { text: o.doc, auto: true } : null;
}
function base(f) { return f.split('/').pop(); }
// Files on other cards that use this name.
function usersOf(file, name, card) { return ((users[file] && users[file][name]) || []).filter((u) => g.moduleOf[u] !== card); }
// Key functions: top-level functions and classes, the ones other cards use most first, then public
// before _private, then documented ones, then file order (anything defined, when there are no
// functions or classes).
function keySymbols(files, card) {
  // The functions the assistant picked for these files come first and alone, in its order.
  const pinned = [];
  for (const f of files) for (const nm of pins[f] || []) {
    const x = symbolsOf(f).find((y) => y.name === nm || (y.container && y.container + '.' + y.name === nm));
    if (x) pinned.push({ f, x, users: usersOf(f, x.name, card) });
  }
  if (pinned.length) return pinned;
  const all = [];
  for (const f of files) for (const x of symbolsOf(f)) all.push({ f, x, users: usersOf(f, x.name, card) });
  const defs = all.filter((k) => k.x.kind === 'function' || k.x.kind === 'class');
  const rank = (k) => k.users.length * 4 + (k.x.name.startsWith('_') ? 0 : 2) + (symDoc(k.f, k.x) ? 1 : 0);
  return (defs.length ? defs : all).sort((a, b) => rank(b) - rank(a));
}
// One line on what a key function does: its description, else who uses it.
function oneLiner(k) {
  const doc = symDoc(k.f, k.x);
  if (doc) return doc;
  if (k.users.length) return 'used by ' + (k.users.length === 1 ? base(k.users[0]) : k.users.length + ' files');
  return '';
}
// What e.from uses from e.to: the names the files of e.from import from the files of e.to.
function carried(e) {
  const out = new Set();
  for (const f of nodeById.get(e.from).files) {
    const takes = flow[f] || {};
    for (const t in takes) if (g.moduleOf[t] === e.to) for (const x of takes[t]) out.add(x);
  }
  return [...out];
}
const KIND_ORDER = { function: 0, method: 0, class: 0, value: 1, type: 2 };
function symbolIn(files, name) {
  for (const f of files) { const x = symbolsOf(f).find((y) => y.name === name && y.kind !== 'method'); if (x) return x; }
  for (const f of files) { const x = symbolsOf(f).find((y) => y.name === name); if (x) return x; }
  return null;
}
// What an arrow carries, as calls: each name with its kind and return type, functions and classes first.
function calls(e) {
  const files = nodeById.get(e.to).files;
  return carried(e)
    .map((name, i) => { const x = name === '*' ? null : symbolIn(files, name); return { name, kind: x ? x.kind : 'value', returns: x && x.returns, i }; })
    .sort((a, b) => KIND_ORDER[a.kind] - KIND_ORDER[b.kind] || a.i - b.i);
}
function clip(t, max) { return t.length > max ? t.slice(0, max - 1) + '…' : t; }
// "buildGraph() → ArchGraph", "class Actions", "type Params", "MAP_CSS". The return type only when the code states it.
function callParts(c, max) {
  if (c.name === '*') return ['everything (*)', ''];
  if (c.kind === 'function' || c.kind === 'method') return [c.name + '()', c.returns ? ' → ' + clip(c.returns, max) : ''];
  return [(c.kind === 'class' ? 'class ' : c.kind === 'type' ? 'type ' : '') + c.name, ''];
}
function callText(c, max) { return callParts(c, max).join(''); }
function callEl(c, max, parent) {
  const [name, ret] = callParts(c, max);
  h('span', 'fn', name, parent);
  if (ret) h('span', 'ret', ret, parent);
}
function callList(list, max) {
  const shown = list.slice(0, max).map((c) => callText(c, 30)).join(', ');
  return list.length > max ? shown + ' +' + (list.length - max) : shown;
}
// Where a card sits in the flow: START (nothing calls it, it calls others), END (called, calls nothing),
// or not linked at all. Arrows that loop back up (cycles) do not count.
function flowRole(n) {
  const ins = g.edges.some((e) => e.to === n.id && !e.cycle), outs = g.edges.some((e) => e.from === n.id && !e.cycle);
  if (outs && !ins) return ['start', 'START', 'Entry point: nothing in this map calls it. Follow the arrows down from here.'];
  if (ins && !outs) return ['end', 'END', 'End of the chain: it calls nothing else in this map.'];
  if (!ins && !outs && !g.edges.some((e) => e.from === n.id || e.to === n.id)) return ['alone', 'not linked', 'Nothing in this map calls it, and it calls nothing.'];
  return null;
}
function around(id) {
  const out = new Set([id]);
  for (const e of g.edges) { if (e.from === id) out.add(e.to); if (e.to === id) out.add(e.from); }
  return out;
}
function matches(q) {
  const out = new Set();
  for (const n of g.nodes) {
    if (n.id.toLowerCase().includes(q) || n.files.some((f) => symbolsOf(f).some((x) => x.name.toLowerCase().includes(q)))) out.add(n.id);
  }
  return out;
}
// Neighbouring rows: a curve across the gap. Longer routes: right angles with rounded corners.
function routePath(p) {
  if (p.length === 4) {
    const dy = (p[3] - p[1]) / 2;
    return 'M' + p[0] + ',' + p[1] + ' C' + p[0] + ',' + (p[1] + dy) + ' ' + p[2] + ',' + (p[3] - dy) + ' ' + p[2] + ',' + p[3];
  }
  const toward = (x, y, tx, ty, r) => { const l = Math.hypot(tx - x, ty - y) || 1; return (x + (tx - x) * r / l) + ',' + (y + (ty - y) * r / l); };
  let d = 'M' + p[0] + ',' + p[1];
  for (let i = 2; i + 2 < p.length; i += 2) {
    const r = Math.min(8, Math.hypot(p[i] - p[i - 2], p[i + 1] - p[i - 1]) / 2, Math.hypot(p[i + 2] - p[i], p[i + 3] - p[i + 1]) / 2);
    d += ' L' + toward(p[i], p[i + 1], p[i - 2], p[i - 1], r) + ' Q' + p[i] + ',' + p[i + 1] + ' ' + toward(p[i], p[i + 1], p[i + 2], p[i + 3], r);
  }
  return d + ' L' + p[p.length - 2] + ',' + p[p.length - 1];
}
function marker(defs, id, fill) {
  const m = s('marker', { id: id, viewBox: '0 0 10 10', refX: '9', refY: '5', markerWidth: '10', markerHeight: '10', markerUnits: 'userSpaceOnUse', orient: 'auto' }, defs);
  s('path', { d: 'M0,0 L10,5 L0,10 z' }, m).style.fill = fill;
}

// ---- arrow labels ----
function overlaps(a, b) { return a[0] < b[2] && b[0] < a[2] && a[1] < b[3] && b[1] < a[3]; }
// Card boxes labels keep clear of, with room for the START/END tag on the top edge.
function cardBoxes() { return g.nodes.map((n) => [n.x - 4, n.y - 14, n.x + W + 4, n.y + H + 4]); }
// Where along an arrow its label would best sit: the middle of a curve between neighbouring rows, else
// the middle of its own run under the caller (lanes are shared by every arrow into the same card).
function preferred(e, len) {
  const p = e.points;
  return p.length === 4 ? len / 2 : Math.abs(p[3] - p[1]) + Math.abs(p[4] - p[2]) / 2;
}
// Each label goes on its own arrow, as near its preferred spot (prefer(x, length)) as it can without
// covering a card or a box in taken. Labels with no free spot get none.
function place(list, big, taken, prefer) {
  const spots = new Map();
  const items = list.map((x) => {
    x.label.classList.toggle('big', big);
    return { x, w: x.label.offsetWidth, ht: x.label.offsetHeight, len: x.el.getTotalLength() };
  });
  items.sort((a, b) => a.len - b.len);
  for (const it of items) {
    const pref = prefer(it.x, it.len), ts = [];
    for (let t = 6; t < it.len - 12; t += 6) ts.push(t);
    ts.sort((a, b) => Math.abs(a - pref) - Math.abs(b - pref));
    for (const t of ts) {
      const p = it.x.el.getPointAtLength(t);
      const box = [p.x - it.w / 2 - 3, p.y - it.ht / 2 - 3, p.x + it.w / 2 + 3, p.y + it.ht / 2 + 3];
      if (box[0] < 0 || box[1] < 0 || taken.some((b) => overlaps(b, box))) continue;
      taken.push(box);
      spots.set(it.x, { x: p.x, y: p.y });
      break;
    }
  }
  return spots;
}
function putLabel(x, p) {
  if (!p) return;
  x.label.style.left = p.x + 'px';
  x.label.style.top = p.y + 'px';
}
// Compact labels on every arrow. The focused card's arrows (the only ones labelled then) get the full
// list, next to the card at the other end where they do not crowd each other; compact if that does not fit.
let labelHub;
function layoutLabels(hub) {
  if (hub === labelHub) return;
  labelHub = hub;
  for (const x of edges) if (x.label) { x.label.classList.remove('big'); x.fits = !!x.spot; putLabel(x, x.spot); }
  if (!hub) return;
  const mine = edges.filter((x) => x.label && (x.e.from === hub || x.e.to === hub));
  const taken = cardBoxes(), near = (x, len) => (x.e.from === hub ? len - 24 : 24);
  const big = place(mine, true, taken, near);
  const small = place(mine.filter((x) => !big.has(x)), false, taken, near);
  for (const x of mine) {
    const p = big.get(x) || small.get(x);
    x.label.classList.toggle('big', big.has(x));
    x.fits = !!p;
    putLabel(x, p);
  }
}

function build() {
  world.textContent = '';
  cards = new Map();
  edges = [];
  world.style.width = g.width + 'px';
  world.style.height = g.height + 'px';
  // Colours come from the whole map, so a folder keeps its colour from one flow to the next.
  const all = [...new Set(full.nodes.map((n) => n.group))].sort();
  colorOf = new Map(all.map((gr, i) => [gr, COLORS[i % COLORS.length]]));
  const groups = all.filter((gr) => g.nodes.some((n) => n.group === gr));
  const rows = [...new Set(g.nodes.map((n) => n.y))].sort((a, b) => a - b);
  world.style.setProperty('--rows', String(rows.length));

  edgeSvg = s('svg', { id: 'edges', width: g.width, height: g.height }, world);
  const defs = s('defs', {}, edgeSvg);
  marker(defs, 'm-base', 'var(--vscode-descriptionForeground)');
  marker(defs, 'm-path', 'var(--vscode-charts-blue, #3b8eea)');
  marker(defs, 'm-cycle', 'var(--vscode-charts-red, #f14c4c)');
  groups.forEach((gr, i) => marker(defs, 'm-' + i, colorOf.get(gr)));
  // Each arrow runs from the caller to the card it calls, in the colour of the card it calls, and is
  // labelled with the calls: "buildGraph() → ArchGraph +2" (the full list when its card is focused).
  for (const e of g.edges) {
    const a = nodeById.get(e.from), b = nodeById.get(e.to);
    if (!a || !b) continue;
    const el = s('path', { d: routePath(e.points), class: 'edge' + (e.cycle ? ' cycle' : '') + (e.via ? ' via' : ''), 'stroke-width': String(1.2 + Math.log2(1 + e.weight) * 0.8) }, edgeSvg);
    el.style.setProperty('--c', color(b));
    const list = e.via ? [] : calls(e);
    let label = null;
    if (e.via) {
      // An indirect link: the files in between are not on the map.
      label = h('div', 'elabel vialabel', null, world);
      label.style.setProperty('--c', color(b));
      h('span', 'short', 'via ' + base(e.via[0]) + (e.via.length > 1 ? ' +' + (e.via.length - 1) : ''), label);
      const more = h('div', 'full', null, label);
      h('div', 'head', a.label + ' reaches ' + b.label + ' through files not on this map', more);
      for (const f of e.via.slice(0, 3)) h('div', null, f, more);
    } else if (list.length) {
      label = h('div', 'elabel', null, world);
      label.style.setProperty('--c', color(b));
      const short = h('span', 'short', null, label);
      callEl(list[0], 16, short);
      if (list.length > 1) h('span', null, ' +' + (list.length - 1), short);
      const full = h('div', 'full', null, label);
      h('div', 'head', a.label + (e.cycle ? ' calls back into ' : ' calls ') + b.label, full);
      for (const c of list.slice(0, 3)) callEl(c, 34, h('div', null, null, full));
      if (list.length > 3) h('div', null, '+' + (list.length - 3) + ' more (click the card)', full);
    }
    edges.push({ e, el, label, spot: null, fits: false, marker: 'm-' + groups.indexOf(b.group) });
  }
  const spots = place(edges.filter((x) => x.label), false, cardBoxes(), (x, len) => preferred(x.e, len));
  for (const x of edges) if (x.label) x.spot = spots.get(x) || null;
  labelHub = undefined;

  for (const n of g.nodes) {
    const c = h('div', 'card', null, world);
    c.style.left = n.x + 'px';
    c.style.top = n.y + 'px';
    c.style.setProperty('--c', color(n));
    c.style.setProperty('--row', String(rows.indexOf(n.y)));
    c.tabIndex = 0;
    c.title = n.id;
    const top = h('div', 'top', null, c);
    h('span', 'name', n.label, top);
    const users = g.edges.filter((e) => e.to === n.id).length;
    if (users) h('span', 'uses', 'used by ' + users, top);
    h('div', 'where', isFile(n) ? dir(n.id) : n.files.length + (n.files.length === 1 ? ' file' : ' files'), c);
    const d = describe(n);
    h('div', 'desc' + (d && d.auto ? ' auto' : ''), d ? d.text : '', c);
    const keys = keySymbols(n.files, n.id);
    if (keys.length) {
      const list = h('ul', 'keys', null, c);
      for (const k of keys.slice(0, 3)) {
        const li = h('li', null, null, list);
        h('b', null, GLYPH[k.x.kind], li);
        h('span', 'fn', k.x.name, li);
        const what = oneLiner(k);
        if (what) h('span', 'what', what, li);
        li.title = (isFile(n) ? '' : k.f + '\\n') + k.x.signature + (what ? '\\n' + what : '');
      }
      if (keys.length > 3) h('li', 'more', '+' + (keys.length - 3) + ' more inside', list);
    }
    h('span', 'badge', null, c);
    h('span', 'tag', 'on screen', c);
    const role = flowRole(n);
    if (role) { h('span', 'flowtag ' + role[0], role[1], c); c.title = n.id + '\\n' + role[2]; }
    c.addEventListener('mouseenter', () => { hover = n.id; applyState(); });
    c.addEventListener('mouseleave', () => { hover = null; applyState(); });
    c.addEventListener('click', (ev) => { ev.stopPropagation(); if (moved <= 4) select(n.id); });
    c.addEventListener('dblclick', (ev) => { ev.stopPropagation(); open(n); });
    c.addEventListener('keydown', (ev) => { if (ev.key === 'Enter') select(n.id); });
    cards.set(n.id, c);
  }

  legend.textContent = '';
  if (g.level === 'files' && groups.length > 1) {
    for (const gr of groups) {
      const b = h('button', 'chip', gr === '.' ? '(top level)' : gr, legend);
      b.style.setProperty('--c', colorOf.get(gr));
      b.dataset.group = gr;
      b.addEventListener('click', () => { folder = folder === gr ? null : gr; applyState(); });
    }
  }
}

// Dim everything outside the current focus and make the focused card's arrows flow.
function applyState() {
  if (!g) return;
  const tourId = tour ? tour.list[tour.i] : null;
  const hub = hover || tourId || selected || current;
  let focus = null;
  if (hover) focus = around(hover);
  else if (tourId) focus = around(tourId);
  else if (query) focus = matches(query);
  else if (folder !== null) focus = new Set(g.nodes.filter((n) => n.group === folder).map((n) => n.id));
  else if (selected) focus = around(selected);
  layoutLabels(hover || tourId || selected || null);
  const pairs = new Set();
  for (let i = 0; i + 1 < lit.length; i++) { pairs.add(lit[i] + '>' + lit[i + 1]); pairs.add(lit[i + 1] + '>' + lit[i]); }
  for (const [id, c] of cards) {
    const i = lit.indexOf(id);
    c.classList.toggle('dim', !!focus && !focus.has(id));
    c.classList.toggle('sel', id === selected);
    // The tour opens each card's file, so the card in the spotlight is always the one on screen.
    c.classList.toggle('current', id === current && id !== tourId);
    c.classList.toggle('lit', i >= 0);
    c.classList.toggle('spot', id === tourId);
    c.querySelector('.badge').textContent = i >= 0 ? String(i + 1) : '';
  }
  for (const x of edges) {
    const path = pairs.has(x.e.from + '>' + x.e.to);
    const on = !path && !!hub && (x.e.from === hub || x.e.to === hub);
    x.el.classList.toggle('path', path);
    x.el.classList.toggle('on', on);
    x.el.classList.toggle('faint', !!focus && !(focus.has(x.e.from) && focus.has(x.e.to)));
    // The arrowhead sits on the card being called.
    x.el.setAttribute('marker-end', 'url(#' + (path ? 'm-path' : on ? x.marker : x.e.cycle ? 'm-cycle' : 'm-base') + ')');
    if (!x.label) continue;
    // With a card focused only its arrows keep their labels; otherwise every label that found room shows.
    // (The card of the file on screen is not a focus: its arrows flow, but the map keeps its labels.)
    const mine = !!labelHub && (x.e.from === labelHub || x.e.to === labelHub);
    x.label.classList.toggle('hide', !x.fits || (labelHub ? !mine : !!focus && !(focus.has(x.e.from) && focus.has(x.e.to))));
  }
  for (const b of legend.children) b.classList.toggle('on', b.dataset.group === folder);
}

function open(n) {
  if (isFile(n)) vscode.postMessage({ type: 'openModule', id: n.id });
  else reroot(n.id);
}
function reroot(root) { vscode.postMessage({ type: 'reroot', root }); }
function select(id, sym) {
  selected = id;
  $('tip').hidden = true;
  showSide(nodeById.get(id), sym);
  applyState();
}

// ---- inspector ----
function closeSide() {
  selected = null;
  side.classList.remove('open');
  applyState();
}
function showSide(n, sym) {
  side.textContent = '';
  side.classList.add('open');
  side.style.setProperty('--c', color(n));
  const close = h('button', 'close', '×', side);
  close.setAttribute('aria-label', 'Close details');
  close.addEventListener('click', closeSide);
  h('div', 'title', n.label, side);
  h('div', 'path', n.id, side);
  const d = describe(n);
  if (d) {
    h('p', 'about', d.text, side);
    h('div', 'source', d.auto ? 'From the comments in the code' : 'Written by the assistant', side);
  }
  const actions = h('div', 'actions', null, side);
  const openBtn = h('button', 'primary', isFile(n) ? 'Open file' : 'Open ' + n.entry.split('/').pop(), actions);
  openBtn.addEventListener('click', () => vscode.postMessage({ type: 'openModule', id: n.id }));
  if (isFile(n)) functions(n.id, sym);
  else {
    h('button', null, 'Show files inside', actions).addEventListener('click', () => reroot(n.id));
    files(n);
  }
  links('Calls into', g.edges.filter((e) => e.from === n.id), (e) => e.to);
  links('Called by', g.edges.filter((e) => e.to === n.id), (e) => e.from);
}
function functions(file, sym) {
  const all = symbolsOf(file);
  if (!all.length) return;
  h('h3', null, 'Inside this file (' + all.length + ')', side);
  const ul = h('ul', 'fns', null, side);
  let scrolled = false;
  for (const x of all) {
    const li = h('li', x.kind === 'method' ? 'm' : null, null, ul);
    const row = h('div', 'row', null, li);
    h('b', 'glyph', GLYPH[x.kind], row).title = x.kind;
    h('span', 'fn', x.name, row);
    h('span', 'ln', 'line ' + x.line, row);
    const doc = symDoc(file, x);
    if (doc) h('div', 'doc' + (notes[file + '#' + x.name] ? '' : ' auto'), doc, li);
    h('code', 'sig', x.signature, li).title = x.signature;
    const by = usersOf(file, x.name, g.moduleOf[file]);
    if (by.length) h('div', 'used', '→ used in ' + by.slice(0, 4).map(base).join(', ') + (by.length > 4 ? ' +' + (by.length - 4) : ''), li).title = by.join('\\n');
    li.addEventListener('click', () => vscode.postMessage({ type: 'openFile', path: file, line: x.line }));
    if (sym && !scrolled && x.name.toLowerCase().includes(sym)) {
      scrolled = true;
      li.classList.add('hit');
      requestAnimationFrame(() => li.scrollIntoView({ block: 'center' }));
    }
  }
}
function files(n) {
  h('h3', null, 'Files (' + n.files.length + ')', side);
  const ul = h('ul', 'fns', null, side);
  for (const f of n.files.slice(0, 300)) {
    const li = h('li', null, null, ul);
    const row = h('div', 'row', null, li);
    h('span', 'fn', f.split('/').pop(), row);
    const count = symbolsOf(f).length;
    if (count) h('span', 'ln', count + (count === 1 ? ' definition' : ' definitions'), row);
    const doc = notes[f] || (outlines[f] && outlines[f].doc);
    if (doc) h('div', 'doc' + (notes[f] ? '' : ' auto'), doc, li);
    li.addEventListener('click', () => vscode.postMessage({ type: 'openFile', path: f }));
  }
}
// The cards at the other end of these arrows, each with the calls the arrow carries.
function links(title, list, other) {
  if (!list.length) return;
  h('h3', null, title + ' (' + list.length + ')', side);
  const ul = h('ul', 'links', null, side);
  for (const e of list) {
    const id = other(e), n = nodeById.get(id), cs = calls(e);
    const li = h('li', null, null, ul);
    h('span', 'dot', null, li).style.setProperty('--c', color(n));
    h('span', null, n.label, li);
    if (cs.length) h('div', 'names', callList(cs, 12), li);
    li.addEventListener('click', () => { select(id); centerOn(id); });
  }
}

// ---- toolbar ----
function toolbar() {
  const el = $('crumbs');
  el.textContent = '';
  const segs = g.root ? g.root.split('/') : [];
  const names = ['workspace'].concat(segs);
  names.forEach((name, i) => {
    if (i) h('span', 'sep', '/', el);
    if (i === names.length - 1) h('span', 'here', name, el);
    else h('button', 'link', name, el).addEventListener('click', () => reroot(segs.slice(0, i).join('/')));
  });
  // A map of files the assistant chose: say so, with a way back to the whole project.
  el.style.display = focusInfo ? 'none' : '';
  $('focusBar').hidden = !focusInfo;
  if (focusInfo) $('focusText').textContent = 'Only the ' + focusInfo.files + (focusInfo.files === 1 ? ' file' : ' files') + ' the assistant chose';
  const unit = g.level === 'files' ? ' files' : ' folders';
  $('count').textContent = g.nodes.length < full.nodes.length ? g.nodes.length + ' of ' + full.nodes.length + unit : g.nodes.length + unit;
  const shownFlow = flowStart && full.flows.find((f) => f.start === flowStart);
  $('tip').textContent = flowStart
    ? nodeById.get(flowStart).label + (shownFlow && shownFlow.maxDepth ? ' and what it calls, up to ' + shownFlow.maxDepth + (shownFlow.maxDepth === 1 ? ' step' : ' steps') + ' away' : ' and everything it calls') + ', top to bottom. Pick another starting point on the left. Click a card to see its functions; double-click opens it.'
    : g.level === 'files'
    ? 'Start at a START card and follow the arrows down. Click a card to see its functions; double-click opens the file. Scroll to move, pinch or Ctrl+scroll to zoom.'
    : 'Click a folder to see its files. Double-click opens it as its own map.';
  $('play').textContent = tour ? 'End tour' : flowStart ? 'Play this flow' : 'Play tour';
  $('lvFiles').classList.toggle('on', g.level === 'files');
  $('lvFolders').classList.toggle('on', g.level === 'folders');
  const tooMany = Object.keys(g.moduleOf).length > FILE_CARDS_MAX;
  $('lvFiles').disabled = tooMany;
  $('lvFiles').title = tooMany ? 'Too many files for one card each. Open a folder first.' : 'One card per file';
}

// ---- starting points ----
// The list down the left: every START card with how many cards its flow holds, the cards with no arrows,
// and the whole map. The one on screen is marked.
function flowList() {
  const byId = new Map(full.nodes.map((n) => [n.id, n]));
  const linked = full.flows.filter((f) => f.edges.length), alone = full.flows.filter((f) => !f.edges.length);
  const q = $('flowFilter').value.trim().toLowerCase();
  $('flows').hidden = false;
  $('flowFilter').hidden = full.flows.length <= 8;
  $('flowHead').hidden = !linked.length;
  $('flowHead').textContent = 'Starting points (' + linked.length + ')';
  $('aloneHead').hidden = !alone.length;
  $('aloneHead').textContent = 'Not linked (' + alone.length + ')';
  let on = null;
  const fill = (ul, list) => {
    ul.textContent = '';
    for (const f of list) {
      const n = byId.get(f.start);
      if (q && !n.id.toLowerCase().includes(q)) continue;
      const b = h('button', f.start === flowStart ? 'on' : null, null, h('li', null, null, ul));
      h('span', 'fname', n.label, b);
      if (f.edges.length) h('span', 'fcount', String(f.nodes.length), b);
      b.title = n.id + '\\n' + (f.edges.length ? f.nodes.length + ' cards in this flow' : 'Nothing calls it, and it calls nothing.');
      b.addEventListener('click', () => pick(f.start));
      if (f.start === flowStart) on = b;
    }
  };
  fill($('flowList'), linked);
  fill($('aloneList'), alone);
  $('flowWhole').classList.toggle('on', !flowStart);
  $('flowWhole').textContent = focusInfo ? 'All chosen files' : 'Whole map (every file)';
  if (on) requestAnimationFrame(() => on.scrollIntoView({ block: 'nearest' }));
}
// The graph on screen: the flow's cards at their places in that flow, with its arrows, or the whole map.
function view() {
  const f = flowStart && full.flows.find((x) => x.start === flowStart);
  if (!f) return full;
  const byId = new Map(full.nodes.map((n) => [n.id, n]));
  const nodes = f.nodes.map((p) => Object.assign({}, byId.get(p.id), { x: p.x, y: p.y }));
  return Object.assign({}, full, { nodes, edges: f.edges, width: f.width, height: f.height });
}
// Draw what is on screen; fresh (a new map or another flow) starts from the top with nothing selected.
function render(fresh) {
  g = view();
  nodeById = new Map(g.nodes.map((n) => [n.id, n]));
  if (fresh) { selected = null; folder = null; touched = false; }
  if (selected && !nodeById.has(selected)) selected = null;
  build();
  toolbar();
  flowList();
  if (selected) showSide(nodeById.get(selected));
  else side.classList.remove('open');
  if (fresh) { home(); enter(); }
  applyState();
}
function pick(start) {
  if (tour) stopTour();
  flowStart = start;
  vscode.postMessage({ type: 'pickFlow', start });
  render(true);
}

// ---- camera ----
function applyView() {
  world.style.transform = 'translate(' + tx + 'px, ' + ty + 'px) scale(' + k + ')';
  // The tip is for first-timers: gone once the map has been moved.
  if (touched) $('tip').hidden = true;
  // Zoomed out, cards show only their names, big enough to read.
  world.classList.toggle('far', k < 0.6);
}
function glide() {
  if (reduced) return;
  world.classList.add('glide');
  clearTimeout(glide.t);
  glide.t = setTimeout(() => world.classList.remove('glide'), 650);
}
function home() {
  const r = canvas.getBoundingClientRect();
  k = Math.min(1.1, Math.max(0.45, (r.width - 24) / g.width));
  tx = Math.max(12, (r.width - g.width * k) / 2);
  // The top row starts below the key and the tip floating over the map, so they never cover its START tags.
  const key = $('key'), tip = $('tip'), top = Math.min(...g.nodes.map((n) => n.y));
  ty = Math.max(key.offsetTop + key.offsetHeight, tip.offsetTop + tip.offsetHeight) + 20 - top * k;
  applyView();
}
function fit() {
  const r = canvas.getBoundingClientRect();
  k = Math.min(1.1, Math.max(0.15, Math.min((r.width - 24) / g.width, (r.height - 24) / g.height)));
  tx = (r.width - g.width * k) / 2;
  ty = Math.max(12, (r.height - g.height * k) / 2);
  glide();
  applyView();
}
function centerOn(id) {
  const n = nodeById.get(id), r = canvas.getBoundingClientRect();
  // Center in the part of the map the details panel does not cover.
  const visible = r.width - (side.classList.contains('open') ? side.offsetWidth : 0);
  k = Math.max(k, 0.9);
  tx = visible / 2 - (n.x + W / 2) * k;
  ty = (r.height - (tour ? caption.offsetHeight + 16 : 0)) / 2 - (n.y + H / 2) * k;
  glide();
  applyView();
}
function zoomAt(cx, cy, f) {
  const r = canvas.getBoundingClientRect(), mx = cx - r.left, my = cy - r.top;
  const nk = Math.min(2.5, Math.max(0.15, k * f));
  tx = mx - (mx - tx) * nk / k;
  ty = my - (my - ty) * nk / k;
  k = nk;
  touched = true;
  applyView();
}
function enter() {
  if (reduced) return;
  world.classList.add('enter');
  setTimeout(() => world.classList.remove('enter'), 700 + Math.min(8, Number(world.style.getPropertyValue('--rows'))) * 80);
}

// ---- tour ----
function isPackageMarker(f) { return f.split('/').pop() === '__init__.py'; }
function hasDefs(f) { return symbolsOf(f).some((x) => x.kind === 'function' || x.kind === 'class'); }
// The file a tour step opens for a card. For a folder: the file holding its most-used function, else
// its entry, unless that is an empty or re-export-only __init__.py, then the file that defines the most.
function tourFile(n) {
  if (isFile(n)) return n.entry;
  const top = keySymbols(n.files, n.id)[0];
  if (top && top.users.length) return top.f;
  if (hasDefs(n.entry)) return n.entry;
  let best = n.files.find((f) => !isPackageMarker(f)) || n.entry;
  for (const f of n.files) if (symbolsOf(f).length > symbolsOf(best).length) best = f;
  return best;
}
// The key functions a tour step lists and spotlights, from the file it opens.
function tourKeys(n) { return keySymbols([tourFile(n)], n.id).slice(0, 3); }
// Plain bullets for the panel above the spotlighted function: what the card does, what the function
// does and gives back, what calls it and what it calls.
function tourBullets(n) {
  const out = [], d = describe(n), k = tourKeys(n)[0];
  if (d) out.push(d.text);
  if (k) {
    const what = symDoc(k.f, k.x);
    if (what && (!d || what !== d.text)) out.push('\`' + k.x.name + '\`: ' + what);
    if (k.x.returns) out.push('Gives back \`' + k.x.returns + '\`');
  }
  const names = (list) => list.slice(0, 3).join(', ') + (list.length > 3 ? ' +' + (list.length - 3) : '');
  // Calls that loop back up (cycles) do not count, as for the START/END tags.
  const by = g.edges.filter((e) => e.to === n.id && !e.cycle).map((e) => nodeById.get(e.from).label);
  const to = g.edges.filter((e) => e.from === n.id && !e.cycle).map((e) => nodeById.get(e.to).label);
  if (by.length) out.push('Called by ' + names(by));
  if (to.length) out.push('Calls ' + names(to));
  if (!by.length && to.length) out.unshift('Start here: nothing else on the map calls this');
  return out.slice(0, 4);
}
// The assistant's path first (the part of it on screen), then every other card in reading order, so a
// flow plays from its start down. Minus __init__.py cards that define nothing (there is no code to show).
function tourList() {
  const path = lit.filter((id) => nodeById.has(id));
  const rest = g.nodes.slice().sort((a, b) => a.y - b.y || a.x - b.x).map((n) => n.id)
    .filter((id) => !path.includes(id) && !(isFile(nodeById.get(id)) && isPackageMarker(id) && !symbolsOf(id).length));
  const list = path.concat(rest);
  return list.length ? list : g.nodes.map((n) => n.id);
}
function startTour() {
  closeSide();
  $('tip').hidden = true;
  tour = { list: tourList(), i: 0, playing: true, timer: 0 };
  caption.hidden = false;
  legend.hidden = true;
  $('zoom').hidden = true;
  $('play').textContent = 'End tour';
  step(0);
}
function stopTour() {
  clearTimeout(tour.timer);
  tour = null;
  vscode.postMessage({ type: 'tourEnd' });
  caption.hidden = true;
  legend.hidden = false;
  $('zoom').hidden = false;
  $('play').textContent = flowStart ? 'Play this flow' : 'Play tour';
  applyState();
}
function step(i) {
  const prev = tour.list[tour.i];
  tour.i = Math.max(0, Math.min(tour.list.length - 1, i));
  const id = tour.list[tour.i];
  renderCaption();
  // The editor beside the map opens this card's file with the caption's functions spotlighted.
  const n = nodeById.get(id);
  const keys = tourKeys(n);
  vscode.postMessage({
    type: 'tourStep', id, file: tourFile(n),
    defs: keys.map((k) => ({ line: k.x.line, name: k.x.name, note: symDoc(k.f, k.x) })),
    title: n.label + (keys[0] ? ' · ' + keys[0].x.name : ''),
    explain: tourBullets(n),
  });
  centerOn(id);
  applyState();
  if (prev !== id) pulse(prev, id);
  schedule();
}
function schedule() {
  clearTimeout(tour.timer);
  const bar = $('bar');
  bar.classList.remove('run');
  void bar.offsetWidth;
  if (tour.playing && tour.i < tour.list.length - 1) {
    bar.classList.add('run');
    tour.timer = setTimeout(() => step(tour.i + 1), STEP_MS);
  } else tour.playing = false;
  $('capPlay').textContent = tour.playing ? 'Pause' : tour.i === tour.list.length - 1 ? 'Replay' : 'Play';
}
function renderCaption() {
  const n = nodeById.get(tour.list[tour.i]), file = tourFile(n);
  caption.style.setProperty('--c', color(n));
  $('capStep').textContent = (tour.i + 1) + ' of ' + tour.list.length;
  $('capName').textContent = n.label;
  $('capFile').textContent = isFile(n) ? '' : 'showing ' + file.split('/').pop();
  $('capFile').title = file;
  const d = describe(n);
  $('capDesc').textContent = d ? d.text : 'No description in the code yet. Click the card to see what is inside.';
  const ul = $('capFns');
  ul.textContent = '';
  // The same functions the editor spotlights.
  for (const k of tourKeys(n)) {
    const li = h('li', null, null, ul);
    h('span', 'fn', GLYPH[k.x.kind] + ' ' + k.x.name, li);
    const what = oneLiner(k);
    if (what) h('span', null, what, li);
  }
  // What it calls in other cards (and what those return), and which cards call it.
  const dl = $('capFlow');
  dl.textContent = '';
  const rows = (title, list, other) => {
    const withNames = list.map((e) => ({ id: other(e), calls: calls(e) })).filter((r) => r.calls.length);
    withNames.slice(0, 3).forEach((r, i) => {
      h('dt', null, i ? '' : title, dl);
      const dd = h('dd', null, null, dl);
      h('span', 'file', nodeById.get(r.id).label, dd);
      dd.appendChild(document.createTextNode(callList(r.calls, 3)));
    });
    if (withNames.length > 3) { h('dt', null, '', dl); h('dd', null, '+' + (withNames.length - 3) + ' more', dl); }
  };
  rows('Calls', g.edges.filter((e) => e.from === n.id), (e) => e.to);
  rows('Called by', g.edges.filter((e) => e.to === n.id), (e) => e.from);
}
// A dot of light travels along the arrow between the previous card and the next one.
function pulse(from, to) {
  if (reduced || !from) return;
  const hit = edges.find((x) => (x.e.from === from && x.e.to === to) || (x.e.from === to && x.e.to === from));
  if (!hit) return;
  const forward = hit.e.from === from, len = hit.el.getTotalLength(), t0 = performance.now();
  const dot = s('circle', { r: 7, class: 'pulse' }, edgeSvg);
  dot.style.setProperty('--c', color(nodeById.get(to)));
  const tick = (t) => {
    const p = Math.min(1, (t - t0) / 700), pt = hit.el.getPointAtLength((forward ? p : 1 - p) * len);
    dot.setAttribute('cx', pt.x);
    dot.setAttribute('cy', pt.y);
    if (p < 1) requestAnimationFrame(tick);
    else dot.remove();
  };
  requestAnimationFrame(tick);
}

// ---- wiring ----
window.addEventListener('message', (ev) => {
  const m = ev.data;
  if (m.type === 'graph') {
    // The extension remembers the picked flow, so a map sent again (new notes, a highlight) keeps it.
    const start = m.graph.flows.some((f) => f.start === m.flowStart) ? m.flowStart : null;
    const fresh = !full || full.root !== m.graph.root || full.level !== m.graph.level || start !== flowStart;
    if (tour) stopTour();
    full = m.graph;
    flowStart = start;
    outlines = m.outlines || {};
    flow = m.flow || {};
    users = m.users || {};
    notes = m.notes || {};
    pins = m.pins || {};
    focusInfo = m.focus || null;
    lit = m.highlight || [];
    current = m.current || null;
    $('empty').hidden = true;
    render(fresh);
  } else if (m.type === 'focus') {
    current = m.current || null;
    applyState();
  }
});

$('search').addEventListener('input', (e) => { query = e.target.value.trim().toLowerCase(); applyState(); });
$('search').addEventListener('keydown', (e) => {
  if (e.key === 'Escape') { e.target.value = ''; query = ''; applyState(); }
  if (e.key !== 'Enter' || !query || !g) return;
  const hits = matches(query);
  const first = g.nodes.filter((n) => hits.has(n.id)).sort((a, b) => a.y - b.y || a.x - b.x)[0];
  if (first) { select(first.id, query); centerOn(first.id); }
});
$('flowFilter').addEventListener('input', () => flowList());
$('flowWhole').addEventListener('click', () => pick(null));
$('focusClear').addEventListener('click', () => vscode.postMessage({ type: 'clearFocus' }));
$('lvFiles').addEventListener('click', () => vscode.postMessage({ type: 'level', level: 'files' }));
$('lvFolders').addEventListener('click', () => vscode.postMessage({ type: 'level', level: 'folders' }));
$('play').addEventListener('click', () => { if (!g) return; if (tour) stopTour(); else startTour(); });
$('capNext').addEventListener('click', () => step(tour.i + 1));
$('capPrev').addEventListener('click', () => step(tour.i - 1));
$('capStop').addEventListener('click', () => stopTour());
$('capPlay').addEventListener('click', () => {
  tour.playing = !tour.playing;
  if (tour.playing && tour.i === tour.list.length - 1) step(0);
  else schedule();
});
$('fit').addEventListener('click', () => { if (g) { touched = true; fit(); } });
$('zoomIn').addEventListener('click', () => { const r = canvas.getBoundingClientRect(); zoomAt(r.left + r.width / 2, r.top + r.height / 2, 1.25); });
$('zoomOut').addEventListener('click', () => { const r = canvas.getBoundingClientRect(); zoomAt(r.left + r.width / 2, r.top + r.height / 2, 0.8); });

document.addEventListener('keydown', (e) => {
  if (!tour && e.key === 'Escape' && selected) return closeSide();
  if (!tour || e.target.tagName === 'INPUT' || (e.key === ' ' && e.target.tagName === 'BUTTON')) return;
  if (e.key === 'ArrowRight' || e.key === ' ') { e.preventDefault(); step(tour.i + 1); }
  else if (e.key === 'ArrowLeft') { e.preventDefault(); step(tour.i - 1); }
  else if (e.key === 'Escape') stopTour();
});
canvas.addEventListener('mousedown', (e) => {
  if (e.button !== 0 || e.target.closest('#legend, #caption, #zoom')) return;
  drag = { x: e.clientX - tx, y: e.clientY - ty, sx: e.clientX, sy: e.clientY };
  moved = 0;
});
window.addEventListener('mousemove', (e) => {
  if (!drag) return;
  moved = Math.abs(e.clientX - drag.sx) + Math.abs(e.clientY - drag.sy);
  if (moved <= 4) return;
  canvas.classList.add('dragging');
  touched = true;
  tx = e.clientX - drag.x;
  ty = e.clientY - drag.y;
  applyView();
});
window.addEventListener('mouseup', () => { drag = null; canvas.classList.remove('dragging'); });
canvas.addEventListener('click', (e) => {
  if (moved > 4 || !g || e.target.closest('.card, #legend, #caption, #zoom')) return;
  closeSide();
});
// Scroll pans; pinch (ctrlKey on trackpads) or Ctrl/Cmd+scroll zooms.
canvas.addEventListener('wheel', (e) => {
  e.preventDefault();
  if (e.ctrlKey || e.metaKey) zoomAt(e.clientX, e.clientY, Math.exp(-Math.max(-50, Math.min(50, e.deltaY)) * 0.01));
  else { tx -= e.deltaX; ty -= e.deltaY; touched = true; applyView(); }
}, { passive: false });
window.addEventListener('resize', () => { if (g && !touched) home(); });
vscode.postMessage({ type: 'ready' });
`;
