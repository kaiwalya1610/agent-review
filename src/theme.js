'use strict';
// The sidebar's design system. Colour is a verdict: green means vetted, red means rejected or high risk, amber means
// check this, and everything else is ink on the editor's own background. Fira Code is for names, numbers and controls;
// sentences use the editor's UI font.
/* Hallmark · genre: modern-minimal · macrostructure: Workbench · theme: custom (ink, one verdict colour) · designed-as-app
 * pre-emit critique: P5 H4 E5 S5 R5 V5 · contrast: pass (40–41; verdict colours and secondary text ≥4.45:1 on surfaces; colour paired with icon/word/shape) · mobile: pass (34, 49, 50–57) · icons: pass (30) · tokens: pass (48) */
const { diagramCSS } = require('./diagrams');
const { chartsCSS } = require('./charts');

const CSS = `
body{
  --ink:var(--vscode-foreground,#d4d4d4);
  --paper:var(--vscode-sideBar-background,#181818);
  --ink-2:color-mix(in srgb,var(--ink) 80%,var(--paper));
  --ink-3:color-mix(in srgb,var(--ink) 42%,var(--paper));
  --rule:color-mix(in srgb,var(--ink) 14%,var(--paper));
  --raise:color-mix(in srgb,var(--ink) 6%,var(--paper));
  --press:color-mix(in srgb,var(--ink) 11%,var(--paper));
  --ok:#51daa7;--no:#e8696f;--warn:#eba002;--pen:#86aefc;
  --focus:var(--vscode-focusBorder,#0078d4);
  --code:"Fira Code",var(--vscode-editor-font-family,monospace);
  --prose:var(--vscode-font-family,system-ui,sans-serif);
  --fs:14px;
  --t1:max(11px,calc(var(--fs) - 2px));
  --t2:max(11px,calc(var(--fs) - 1px));
  --t3:var(--fs);
  --t4:calc(var(--fs) + 3px);
  --s1:4px;--s2:8px;--s3:12px;--s4:16px;--s5:24px;--s6:32px;
  --r1:4px;--r2:8px;
  --shadow:0 1px 2px rgba(0,0,0,.24),0 8px 24px rgba(0,0,0,.28);
  --dur:160ms;--ease:cubic-bezier(.2,0,0,1);
}
body.vscode-light{--ink-2:color-mix(in srgb,var(--ink) 86%,var(--paper));--ink-3:color-mix(in srgb,var(--ink) 62%,var(--paper));--ok:#1c7454;--no:#8a1226;--warn:#925a00;--pen:#2a55c9;--shadow:0 1px 2px rgba(0,0,0,.08),0 8px 24px rgba(0,0,0,.12)}
body.vscode-high-contrast,body.vscode-high-contrast-light{--ink-2:var(--ink);--rule:var(--vscode-contrastBorder,var(--ink));--ink-3:var(--ink)}
body.vscode-high-contrast-light{--ok:#1c7454;--no:#8a1226;--warn:#925a00;--pen:#2a55c9}

*,*::before,*::after{box-sizing:border-box}
html,body{overflow-x:clip}
body{margin:0;padding:0 var(--s4) var(--s6);color:var(--ink);background:var(--paper);font:var(--t3)/1.55 var(--prose);-webkit-font-smoothing:antialiased}
.sr-only{position:absolute;width:1px;height:1px;padding:0;margin:-1px;overflow:hidden;clip:rect(0,0,0,0);white-space:nowrap;border:0}
h2,h3,p,ul{margin:0}
ul{padding-left:var(--s4)}li{margin:var(--s1) 0}
code{font:.94em/1.4 var(--code);font-variant-ligatures:none;background:var(--raise);border-radius:var(--r1);padding:0 var(--s1);overflow-wrap:anywhere}
kbd{font:var(--t1)/1.5 var(--code);color:var(--ink-2);white-space:nowrap}
.row{display:flex;align-items:center;gap:var(--s2)}.grow{flex:1;min-width:0}
.bar{display:flex;flex-wrap:wrap;gap:var(--s2);align-items:center}
.small{font-size:var(--t2)}.dim{color:var(--ink-2)}
.mono{font-family:var(--code);font-variant-numeric:tabular-nums}
.add{color:var(--ink)}.del{color:var(--ink-2)}
.pane[hidden]{display:none!important}
svg.pre{order:-1}
svg.i{width:16px;height:16px;flex:none;fill:none;stroke:currentColor;stroke-width:1.5;stroke-linecap:round;stroke-linejoin:round}

/* Controls: one family. Ink fill for the one main action, hairline for the rest, bare for rows. */
button{white-space:nowrap;font:500 var(--t2)/1.35 var(--code);color:inherit;background:none;border:1px solid transparent;border-radius:var(--r1);min-height:28px;padding:var(--s1) var(--s2);cursor:pointer;display:inline-flex;align-items:center;justify-content:center;gap:var(--s1);outline:2px solid transparent;outline-offset:1px;transition:background-color var(--dur) var(--ease),color var(--dur) var(--ease),transform 80ms var(--ease)}
button:hover:not(:disabled){background:var(--raise)}
button:active:not(:disabled){background:var(--press);transform:translateY(1px)}
button:disabled{opacity:.5;cursor:not-allowed}
button:focus-visible,input:focus-visible,summary:focus-visible,[tabindex]:focus-visible{outline:2px solid var(--focus);outline-offset:1px}
[tabindex="-1"]:focus:not(:focus-visible){outline:none}
button.line{border-color:var(--rule)}
button.main{background:var(--ink);color:var(--paper);font-weight:600}
button.main:hover:not(:disabled){background:color-mix(in srgb,var(--ink) 86%,var(--paper))}
button.main:active:not(:disabled){background:color-mix(in srgb,var(--ink) 74%,var(--paper))}
button.full{width:100%;min-height:36px}
button.icon{width:28px;padding:0;color:var(--ink-2)}
button.icon:hover:not(:disabled){color:var(--ink)}
button.link{padding:0;min-height:24px;border:0;text-decoration:underline;text-decoration-color:var(--ink-3);text-underline-offset:3px;text-align:left;justify-content:flex-start}
button.link:hover:not(:disabled){background:none;text-decoration-color:currentColor}
button.link,button.idea{white-space:normal;overflow-wrap:anywhere}
button.yes{color:var(--ok)}button.no{color:var(--no)}
button.yes:hover:not(:disabled){background:color-mix(in srgb,var(--ok) 16%,transparent)}
button.no:hover:not(:disabled){background:color-mix(in srgb,var(--no) 16%,transparent)}
button.line.yes{border-color:color-mix(in srgb,var(--ok) 55%,transparent);background:color-mix(in srgb,var(--ok) 9%,transparent)}
button.line.no{border-color:color-mix(in srgb,var(--no) 55%,transparent);background:color-mix(in srgb,var(--no) 9%,transparent)}
button.line.yes:hover:not(:disabled){background:var(--ok);color:var(--paper)}
button.line.no:hover:not(:disabled){background:var(--no);color:var(--paper)}
select,input:not([type=checkbox]){width:100%;min-width:0;font:var(--t2)/1.4 var(--code);color:var(--vscode-input-foreground,var(--ink));background:var(--vscode-input-background,var(--raise));border:1px solid var(--rule);border-radius:var(--r1);padding:var(--s1) var(--s3);min-height:32px;outline:2px solid transparent;outline-offset:1px;transition:border-color var(--dur) var(--ease)}
select:hover:not(:disabled),input:not([type=checkbox]):hover:not(:disabled){border-color:var(--ink-3)}
input:disabled{opacity:.55;cursor:not-allowed}
input::placeholder{color:var(--vscode-input-placeholderForeground,var(--ink-2));opacity:1}
input[type=checkbox]{appearance:none;width:16px;height:16px;margin:0;border:1.5px solid var(--ink-3);border-radius:3px;display:grid;place-content:center;cursor:pointer}
input[type=checkbox]:checked,input[type=checkbox]:indeterminate{background:var(--ink);border-color:var(--ink)}
input[type=checkbox]:checked::before{content:"";width:9px;height:5px;border:solid var(--paper);border-width:0 0 2px 2px;transform:translateY(-1px) rotate(-45deg)}
input[type=checkbox]:indeterminate::before{content:"";width:8px;height:2px;background:var(--paper)}
.seg{display:inline-flex;border:1px solid var(--rule);border-radius:var(--r1)}
.seg button{border:0;border-radius:3px;color:var(--ink-2);min-height:30px}
.seg button[aria-pressed=true]{background:var(--press);color:var(--ink)}
button.chip{min-height:26px;padding:var(--s1) var(--s2);color:var(--ink-2);gap:var(--s1)}
button.chip.on,button.chip[aria-pressed=true]{background:var(--press);color:var(--ink)}
.tag{display:inline-flex;align-items:center;gap:var(--s1);font:500 var(--t1)/1.5 var(--code);color:var(--ink-2);text-transform:lowercase;white-space:nowrap}
.tag::before{content:"";flex:none;width:6px;height:6px;border-radius:1px;background:var(--ink-3)}
.tag.risk-critical::before{background:var(--no);border-radius:50%}
.tag.risk-caution::before{background:var(--warn);transform:rotate(45deg)}
.tag.risk-critical,.tag.risk-caution{color:var(--ink)}
.tag.chg{color:var(--ink);font-weight:600}.tag.chg::before{background:var(--ink)}
.tip{position:fixed;z-index:20;max-width:min(260px,calc(100vw - 24px));padding:var(--s2) var(--s3);border-radius:var(--r1);background:var(--ink);color:var(--paper);font:var(--t1)/1.5 var(--code);box-shadow:var(--shadow);pointer-events:none;overflow-wrap:anywhere}
.tip b{display:block;font-weight:600}.tip[hidden]{display:none}

/* Header */
.shell{position:sticky;top:0;z-index:5;background:var(--paper);margin:0 calc(var(--s4)*-1);padding:var(--s3) var(--s4) 0;border-bottom:1px solid var(--rule)}
.brand{display:flex;align-items:center;gap:var(--s2);font:650 var(--t3)/1 var(--code);letter-spacing:.08em}
.brand svg{width:20px;height:20px;fill:none;stroke-width:2.6;stroke-linecap:round;stroke-linejoin:round}
.brand .l{stroke:var(--ink-3);stroke-width:2}.brand .t{stroke:var(--ok)}
.tabs{display:flex;flex-wrap:wrap;column-gap:var(--s4);margin-top:var(--s1)}
.tabs button{gap:0;white-space:pre;padding:var(--s2) 0 var(--s3);min-height:36px;border:0;border-radius:0;color:var(--ink-2);box-shadow:inset 0 -2px transparent}
.tabs button:hover:not(:disabled){background:none;color:var(--ink)}
.tabs button:active:not(:disabled){transform:none;background:none}
.tabs button.on{color:var(--ink);font-weight:600;box-shadow:inset 0 -2px var(--ink)}

/* Review strip: one bar per change, riskiest first, standing on a ground line that fills as changes are decided. */
.top{padding:var(--s4) 0 var(--s3)}
.top .totals{font:600 var(--t2)/1.5 var(--code)}
.live{display:flex;align-items:center;gap:var(--s2);margin-bottom:var(--s3);font-size:var(--t2);color:var(--ink-2)}
.live::before{content:"";width:7px;height:7px;border-radius:50%;background:var(--ink);animation:pulse 1.4s var(--ease) infinite alternate}
.strip{display:flex;align-items:flex-end;height:44px;gap:2px;margin-top:var(--s2)}
.strip button{flex:1 1 0;min-width:3px;max-width:28px;height:100%;min-height:0;padding:0;align-items:flex-end;border-radius:2px 2px 0 0}
.strip button:hover:not(:disabled),.strip button:active:not(:disabled){background:none;transform:none}
.strip i{display:block;width:100%;border-radius:2px 2px 0 0;background:var(--ink-3);transition:transform var(--dur) var(--ease);transform-origin:bottom}
.strip .critical i{background:var(--no)}.strip .caution i{background:var(--warn)}
.strip .seen i{opacity:.5}
.strip .now i{box-shadow:0 0 0 2px var(--paper),0 0 0 3px var(--ink)}
.strip button:hover i,.strip button:focus-visible i{transform:scaleY(1.12);opacity:1}
.ground{display:flex;height:3px;border-radius:2px;overflow:hidden;background:var(--rule)}
.seg-acc{background:var(--ok)}
.seg-rej{background:var(--no)}
.under{min-height:28px;margin-top:2px;font-size:var(--t2);color:var(--ink-2)}
.under .bar{gap:0}
.cta{display:flex;flex-wrap:wrap;gap:var(--s2);margin-bottom:var(--s4)}
.cta .main{flex:1;min-height:36px}

/* A change: the lead sentence carries it, everything else supports it. */
.feature,.insight{padding:var(--s4) 0;border-top:1px solid var(--rule);overflow-wrap:anywhere}
.eyeline{display:flex;align-items:center;flex-wrap:wrap;gap:var(--s1) var(--s3);min-height:28px}
.feature h3,.insight h3{margin-top:var(--s1)}
.lead code,.vcap code{font-size:.82em}
.lead{font-size:var(--t4);line-height:1.45;margin:var(--s2) 0 var(--s3);text-wrap:pretty}
.lead.long{font-size:var(--t3);line-height:1.6}
.explanation{margin-top:var(--s3)}
.explanation:empty,.predict:empty{display:none}
.insight h3.path,.feature h3.path{font:500 var(--t2)/1.5 var(--code);color:var(--ink-2)}
.eyeline .tag{white-space:normal}
.code{margin:var(--s2) 0;padding:var(--s2);border-radius:var(--r1);background:var(--raise);font:var(--t2)/1.6 var(--code);font-variant-ligatures:none}
.code .ln{display:flex;gap:var(--s2)}
.code .sign{flex:none;width:1ch;text-align:center}
.code .src{min-width:0;white-space:pre-wrap;overflow-wrap:anywhere}
.code .was{color:var(--ink-2)}.code .now{color:var(--ink)}
.code .bar{justify-content:space-between;margin-top:var(--s2)}
.why{margin:var(--s3) 0;padding-left:var(--s3);border-left:2px solid var(--rule)}
.after{margin-top:var(--s4)}
button[hidden]{display:none}
.explanation .lead{margin:var(--s4) 0 var(--s2);font-weight:600}
.excerpt{margin-top:var(--s4)}
.explanation>.by:last-child{margin-top:var(--s2);padding-top:var(--s2);border-top:1px solid var(--rule)}
.idea span{min-width:0}
.by{display:flex;align-items:center;gap:var(--s2);min-height:24px;font:500 var(--t1)/1.5 var(--code);color:var(--ink-2)}
.by button{font-size:var(--t1)}
.csec{margin-top:var(--s4)}
.clabel{font:600 var(--t2)/1.5 var(--code);margin-bottom:2px}
.prose{white-space:pre-wrap;line-height:1.6;text-wrap:pretty}
.prose p{margin:0}
.prose p+ul,.prose ul+p,.prose p+p{margin-top:var(--s2)}
.prose ul{margin:0;padding-left:var(--s4)}
.prose li{margin:0 0 var(--s1)}
.prose li::marker{color:var(--ink-3)}
.steps{list-style:none;counter-reset:s;padding:0;margin-top:var(--s3)}
.steps li{counter-increment:s;position:relative;margin:0;padding:0 0 var(--s2) var(--s5)}
.steps li::before{content:counter(s);position:absolute;left:0;top:1px;width:1.45em;font:600 var(--t1)/1.45em var(--code);text-align:center;color:var(--ink-2)}
.steps li:not(:last-child)::after{content:"";position:absolute;left:8px;top:21px;bottom:1px;width:1px;background:var(--rule)}
.offer{margin:var(--s3) 0;padding:var(--s3);border-radius:var(--r2);background:var(--raise)}
.offer strong{font:600 var(--t2)/1.5 var(--code)}
.offer p{margin:2px 0 var(--s3);font-size:var(--t2);color:var(--ink-2)}
.skel{display:block;height:10px;margin:var(--s2) 0;border-radius:var(--r1);background:linear-gradient(90deg,var(--raise) 25%,var(--press) 50%,var(--raise) 75%);background-size:200% 100%;animation:sheen 1.4s linear infinite}
.skel:nth-child(2){width:92%}.skel:nth-child(3){width:64%}
.quiz{margin:var(--s4) 0;padding:var(--s3);background:var(--raise);border-radius:var(--r2);border:1px solid var(--rule)}
.quiz .question{margin:var(--s1) 0 var(--s3);font-size:var(--t3);font-weight:500}
.quiz .choice{width:100%;min-height:36px;text-align:left;justify-content:flex-start;white-space:normal;overflow-wrap:anywhere;font:var(--t3)/1.45 var(--prose);padding:var(--s2);gap:var(--s2);background:var(--paper)}
.quiz .choice+.choice{margin-top:var(--s1)}
.quiz .letter{font:600 var(--t2)/1.5 var(--code);color:var(--ink-2)}
.quiz .choice .small{margin-left:auto;flex:none}
.quiz .choice:disabled{opacity:1;cursor:default;color:var(--ink-2)}
.quiz .choice.correct{border-color:var(--ok);background:color-mix(in srgb,var(--ok) 9%,var(--paper));color:var(--ink)}
.quiz .choice.missed{border-color:var(--no)}
.quiz .feedback{margin:var(--s3) 0 var(--s2)}
.quiz :focus,.quiz button{scroll-margin-block:64px 140px}
.steps .pivot{font-weight:600}
.predict{margin:var(--s1) 0 var(--s2);font-weight:500}
.stepbar button{scroll-margin-block:64px 140px}
.quiz.over{text-align:center;padding:var(--s5) var(--s3)}
.quiz.over h3{font:600 var(--t4)/1.4 var(--code);margin:var(--s2) 0 var(--s3)}
.recap .par{margin-top:var(--s4);font:600 var(--t4)/1.4 var(--code)}
.recap ul{list-style:none;padding:0}.recap li{margin-bottom:var(--s2)}
.recap ul.fuzzy{padding-left:var(--s3);border-left:2px solid var(--rule)}
.recap .csec+p{margin-top:var(--s3)}
.ai-why{margin:var(--s3) 0}.ai-why p{margin:2px 0 var(--s2)}
.ai-why button{white-space:normal}
.empty .bar{justify-content:center;margin-top:var(--s4)}
.empty .bar button{margin-top:0}
.empty .wait{margin-top:var(--s5)}
.insight>details{margin-top:var(--s4)}
.insight>details summary{cursor:pointer;font:500 var(--t2)/1.5 var(--code);color:var(--ink-2)}
.rel{display:flex;flex-wrap:wrap;align-items:baseline;gap:0 var(--s2)}
.cact{display:flex;flex-wrap:wrap;gap:var(--s2)}
.tools{margin-top:var(--s4);gap:0 var(--s4)}
.tools button{padding:0;min-height:28px;color:var(--ink-2)}
.tools button:hover:not(:disabled){background:none;color:var(--ink)}
.cfoot{position:sticky;bottom:0;z-index:4;margin:var(--s4) calc(var(--s4)*-1) 0;padding:var(--s3) var(--s4);background:var(--paper);border-top:1px solid var(--rule);display:flex;flex-direction:column;gap:var(--s2)}
.cfoot button{min-height:34px}
.cfoot .line{flex:1}
.cfoot .nav button{min-height:28px;flex:1;color:var(--ink-2)}
.enter{animation:enter var(--dur) var(--ease)}

/* The briefing: a flow drawn in blue pen. Pen is the drawing's own colour and no verdict; weight, shape and strike-through
   say what is new, changed or gone. */
.bf{padding:var(--s3) 0 var(--s5);border-top:1px solid var(--rule);overflow-wrap:anywhere}
.bf-title{font:600 calc(var(--fs) + 6px)/1.32 var(--prose);letter-spacing:-.01em;margin:var(--s1) 0 var(--s4);text-wrap:balance}
.bf h4{margin:0;font:600 var(--t2)/1.5 var(--code)}
.bf-wait{margin:calc(var(--s2)*-1) 0 var(--s4);padding-bottom:var(--s2);background:linear-gradient(90deg,transparent,var(--pen),transparent) 0 100%/40% 2px no-repeat;animation:scan 1.6s var(--ease) infinite alternate}
.bf-flow+.bf-flow{margin-top:var(--s4)}
.bf-name{min-height:28px;margin-bottom:var(--s2)}
.bf-flow ol{list-style:none;margin:0;padding:0}
.bf-step{display:grid;grid-template-columns:24px minmax(0,1fr);gap:var(--s3);margin:0}
.bf-rail{position:relative;display:flex;flex-direction:column;align-items:center;min-height:100%}
.bf-rail svg{flex:none;fill:none;stroke:var(--pen);stroke-width:1.7;stroke-linecap:round;stroke-linejoin:round}
.bf-node{width:24px;height:24px;margin-top:4px}
.bf-rail .bf-line{flex:1 1 0;width:10px;height:0;min-height:12px;margin-top:2px}.bf-line path{vector-effect:non-scaling-stroke}
.bf-tip{width:12px;height:8px;margin:-8px 0 -3px}
.parts .bf-line{stroke-dasharray:1 5}
.bf-step.new .bf-node path:first-child{fill:var(--pen)}.bf-step.new:not(.done) .bf-node path+path{stroke:var(--paper);stroke-width:2.2}
.bf-step.same .bf-node{stroke:var(--ink-3);stroke-dasharray:2.5 3.5;transform:scale(.62)}
.bf-step.gone .bf-node,.bf-step.done .bf-node{stroke:var(--ink-3)}.bf-step.done .bf-node path:first-child{fill:none}
.bf-main{min-width:0;padding-bottom:10px}
.bf-body{width:100%;display:flex;flex-direction:column;align-items:flex-start;gap:2px;padding:6px 10px;text-align:left;white-space:normal;font:var(--t3)/1.45 var(--prose);border:1.5px solid var(--pen);border-radius:14px 5px 12px 6px/6px 12px 5px 14px}
.bf-step.new .bf-body{background:color-mix(in srgb,var(--pen) 13%,var(--paper));font-weight:600}
.bf-step.same .bf-body{border-color:transparent;padding:6px 0;color:var(--ink-2)}
.bf-step.gone .bf-body,.bf-step.done .bf-body{border:1.5px dashed var(--ink-3);color:var(--ink-2)}
.bf-step.gone .bf-text,.bf-step.rejected .bf-text{text-decoration:line-through;text-decoration-thickness:1.5px}
.bf-words{display:flex;align-items:baseline;gap:var(--s2);width:100%}
.bf-count{flex:none;font:500 var(--t1)/1.5 var(--code);color:var(--ink-2)}
.bf-swap{display:flex;flex-wrap:wrap;align-items:center;gap:2px var(--s2);margin:2px 0;font:var(--t2)/1.6 var(--code);font-variant-ligatures:none}
.bf-swap del{color:var(--ink-2);text-decoration-thickness:1.5px}
.bf-to{display:inline-flex;align-items:center;gap:var(--s2);min-width:0}
.bf-swap svg{width:13px;height:13px;color:var(--ink-2)}
.bf-swap mark{color:inherit;font-weight:600;padding:0 5px;border-radius:7px 3px 6px 4px;background:linear-gradient(color-mix(in srgb,var(--pen) 34%,transparent),color-mix(in srgb,var(--pen) 34%,transparent)) 0 0/100% 100% no-repeat}
.bf-ball{position:absolute;left:7px;top:12px;width:10px;height:10px;border-radius:50%;background:var(--ink);opacity:0}
.playing .bf-ball{animation:roll 420ms cubic-bezier(.45,0,.75,1)}
.playing .bf-node{animation:hop 320ms var(--ease) backwards}
.playing .bf-body{animation:land 320ms var(--ease) backwards}
.playing mark{animation:swipe 480ms var(--ease) backwards}
.bf-places{display:flex;flex-direction:column;align-items:flex-start;padding:var(--s1) 0 0 var(--s2)}
.bf-place{justify-content:flex-start;gap:var(--s2);max-width:100%;text-align:left;white-space:normal;font-size:var(--t1)}
.bf-place.seen .mono,.bf-peek .seen .bf-say{color:var(--ink-2)}
button.bf-rest{display:flex;margin-top:var(--s2);color:var(--ink-2)}
.bf-peek{margin-top:var(--s5)}
.bf-peek button{width:100%;justify-content:flex-start;align-items:flex-start;gap:var(--s2);padding:var(--s2) 0;text-align:left;white-space:normal;border:0;border-bottom:1px solid var(--rule);border-radius:0}
.bf-peek button:hover:not(:disabled){background:none}
.bf-peek button svg{align-self:center;color:var(--ink-2);transition:transform var(--dur) var(--ease)}
.bf-peek button:hover svg,.bf-peek button:focus-visible svg{transform:translateX(3px);color:var(--ink)}
.bf-peek .tag{width:8px;margin-top:.55em;line-height:1}
.bf-say{display:block;font:var(--t3)/1.45 var(--prose)}
.bf-ask{margin-top:var(--s4)}
.bf-acts{position:sticky;bottom:0;z-index:4;margin:var(--s4) calc(var(--s4)*-1) 0;padding:var(--s3) var(--s4);background:var(--paper)}.bf-acts button{min-height:36px}.bf-acts .main{flex:1}
.bf-tests{margin-top:var(--s2)}.bf-tests .row{min-height:32px}
.bf-tests button{min-height:32px}
.bf-said{font:600 var(--t2)/1.5 var(--code)}.bf-said.passed{color:var(--ok)}.bf-said.failed{color:var(--no)}
.bf-tests .row{flex-wrap:wrap}.bf-tests .bf-said{flex-basis:150px}.bf-cmd{margin-top:var(--s1);white-space:pre-wrap}
.bf .by{margin-top:var(--s3)}
button.bf-back{margin-bottom:var(--s2);color:var(--ink-2)}

/* Boundary example */
.vis{margin:var(--s2) 0}
.vcap{font-size:var(--t4);line-height:1.45;margin:var(--s2) 0 var(--s3)}
.vgrid{display:grid;grid-template-columns:auto minmax(0,1fr) minmax(0,1fr);gap:var(--s1) var(--s4);align-items:baseline;margin:var(--s3) 0}
.vgrid>*{min-width:0;overflow-wrap:anywhere}
.vstrip{display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:2px;margin-top:var(--s1)}
.vband{padding:var(--s1) var(--s2);font-size:var(--t1);background:var(--raise)}
.vstrip .vband:first-child{border-radius:var(--r1) 0 0 var(--r1)}.vstrip .vband:last-child{border-radius:0 var(--r1) var(--r1) 0}
.vband.chg{background:var(--press);box-shadow:inset 0 -2px var(--ink)}
.vmark{min-height:1.5em;font-size:var(--t1);padding:0 var(--s2)}
.vpre{display:flex;flex-wrap:wrap;gap:var(--s2);margin:var(--s2) 0}
.vpre button[aria-pressed=true]{background:var(--press);border-color:var(--ink-3)}
.vin{display:flex;flex-wrap:wrap;align-items:center;gap:var(--s2)}
input.amt{flex:1 1 6em;width:auto}
.vnote{min-height:1.5em;margin-top:var(--s1)}
.vstruct{margin:var(--s3) 0}

/* Finding things */
.search-wrap{display:flex;gap:var(--s2);margin:var(--s2) 0}
.field{position:relative;flex:1;min-width:0}
.field svg{position:absolute;left:9px;top:8px;color:var(--ink-2);pointer-events:none}
.field input{padding-left:32px}
.seg .icon{width:30px}
.filters{gap:2px;margin:0 calc(var(--s2)*-1) var(--s2)}
.ov{display:flex;flex-wrap:wrap;gap:2px;margin:0 calc(var(--s2)*-1) var(--s2)}
.ovh{padding:0;gap:var(--s1);color:var(--ink-2);font-weight:600}
.ovh:hover:not(:disabled){background:none;color:var(--ink)}
.turn svg,summary::before{transition:transform var(--dur) var(--ease)}
.turn[aria-expanded=true] svg{transform:rotate(90deg)}
.listhead{display:flex;align-items:center;justify-content:space-between;border-top:1px solid var(--rule);padding-top:var(--s3)}
.listhead h2{font:600 var(--t3)/1.5 var(--code)}

/* The list: hairlines, not boxes. Accept and reject stay in view; the quieter tools arrive with the pointer or the keyboard. */
.ghead{display:flex;align-items:center;margin-top:var(--s3)}
.ghead h2{flex:1;min-width:0;font:inherit}
.gtoggle{width:100%;justify-content:flex-start;padding:0;color:var(--ink-2)}
.gtoggle:hover:not(:disabled){background:none;color:var(--ink)}
.file-wrap{border-bottom:1px solid var(--rule)}
.file{position:relative;display:flex;align-items:center;margin:0 calc(var(--s2)*-1);padding:var(--s2) var(--s2) var(--s2) 0;border-radius:var(--r1)}
.file:hover,.hunk:hover{background:var(--raise)}
.file.active{box-shadow:inset 2px 0 var(--ink)}
.file.kbd{background:var(--press);outline:2px solid var(--focus);outline-offset:-2px}
.file.deferred .name{opacity:.62}
.twisty{width:24px;min-height:36px;padding:0;color:var(--ink-2);flex:none}
.twisty svg{width:12px;height:12px}
.gap{width:24px;flex:none}
.name{flex:1;min-width:0;display:block;text-align:left;padding:var(--s1) 0;min-height:36px}
.name:hover:not(:disabled),.name:active:not(:disabled){background:none!important;transform:none!important}
.line1{display:flex;align-items:center;gap:var(--s2);min-width:0}
.fname{font:600 var(--t2)/1.6 var(--code);overflow:hidden;text-overflow:ellipsis;white-space:nowrap;min-width:0}
.line1 .tag{flex:none}
.line1 .fname{flex:none;max-width:calc(100% - 6em)}
.line1 .tag[class*=risk-]{display:block;flex:1 1 0;min-width:4em;overflow:hidden;text-overflow:ellipsis}
.line1 .tag[class*=risk-]::before{display:inline-block;margin-right:var(--s1)}
.meta{display:block;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;font:400 var(--t1)/1.6 var(--prose);color:var(--ink-2)}
.meta .mono{font-size:var(--t1)}
.dot{width:6px;height:6px;border-radius:50%;background:var(--ink);flex:none}
.dot.seen{background:none;box-shadow:inset 0 0 0 1.5px var(--ink-3)}
.meter{display:inline-flex;gap:1px;margin-left:var(--s2);vertical-align:1px}
.meter i{width:4px;height:6px;background:var(--rule)}
.meter i.a{background:var(--ink)}.meter i.d{background:var(--ink-3)}
.acts{display:flex;align-items:center;flex:none}
.acts .act{width:28px;padding:0}
.more{position:absolute;right:64px;top:50%;transform:translateY(-50%);display:flex;background:var(--raise);border-radius:var(--r1);box-shadow:-12px 0 8px -4px var(--raise);opacity:0;pointer-events:none;transition:opacity var(--dur) var(--ease)}
.more .act{color:var(--ink-2)}.more .act:hover:not(:disabled){color:var(--ink)}
.file:hover .more,.file:focus-within .more,.file.kbd .more{opacity:1;pointer-events:auto}
.hunks{margin:0 0 var(--s2) 4px;padding-left:var(--s3);border-left:1px solid var(--rule)}
.hunk{display:flex;align-items:center;border-radius:var(--r1)}
.hbtn{flex:1;min-width:0;display:block;text-align:left;padding:var(--s1) var(--s2)}
.hbtn:hover:not(:disabled){background:none}
.hsym,.hprev{display:block;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.hprev{font-weight:400;font-variant-ligatures:none;font-size:var(--t1);color:var(--ink-2)}
.hunk .act{flex:none}.hunk .act.icon{width:26px}
.hunk .act.small{font-size:var(--t1);color:var(--ink-2);padding:0 var(--s2)}

/* Tables */
.tscroll{overflow:auto;max-height:max(320px,70vh);margin:0 calc(var(--s2)*-1)}
table{border-collapse:collapse;width:100%;font-size:var(--t2)}
th,td{text-align:left;padding:var(--s2);vertical-align:middle;border-bottom:1px solid var(--rule)}
th{font:600 var(--t1)/1.5 var(--code);color:var(--ink-2)}
table.vtab{margin-top:var(--s2)}table.vtab th,table.vtab td{padding:var(--s1) var(--s2) var(--s1) 0;vertical-align:top}
.grid{table-layout:fixed}
.grid thead th{position:sticky;top:0;z-index:1;background:var(--paper);white-space:nowrap}
.grid th button{padding:0;min-height:24px;font:inherit;color:inherit;gap:2px}
.grid th button:hover:not(:disabled){background:none;color:var(--ink)}
.grid th svg{width:10px;height:10px;opacity:0}
.grid th[aria-sort=ascending] svg,.grid th[aria-sort=descending] svg{opacity:1}
.grid th[aria-sort=ascending] svg{transform:rotate(-90deg)}.grid th[aria-sort=descending] svg{transform:rotate(90deg)}
.grid .num{text-align:right;font-family:var(--code);font-variant-numeric:tabular-nums}
.grid th.num button{width:100%;justify-content:flex-end}
.grid tbody tr{background:var(--paper)}
.grid th:last-child,.grid td:last-child{position:sticky;right:0;background:inherit}.grid thead th:last-child{z-index:2;background:var(--paper)}
.grid tbody tr:hover{background:var(--raise)}
.grid tbody tr.sel{background:var(--press)}
.grid tbody tr.kbd{background:var(--press);outline:2px solid var(--focus);outline-offset:-2px}
.grid th,.grid td{padding-inline:var(--s1)}.grid th:first-child,.grid td:first-child{padding-left:var(--s2)}
.grid td{overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.grid td .name{width:100%;min-height:24px;overflow:hidden;text-overflow:ellipsis}
.grid .acts{justify-content:flex-end}.grid .acts .act{width:24px;min-height:24px}
.track{display:block;height:4px;margin-top:3px;border-radius:2px;background:var(--rule);overflow:hidden}
.track i{display:block;height:100%;background:var(--ink)}
.pager{justify-content:space-between;margin-top:var(--s2);font-size:var(--t2);color:var(--ink-2)}
.selbar{white-space:nowrap;gap:0;position:sticky;bottom:var(--s2);z-index:3;margin-top:var(--s2);padding:var(--s2) var(--s2) var(--s2) var(--s3);border-radius:var(--r2);background:var(--ink);color:var(--paper);box-shadow:var(--shadow);font:500 var(--t2)/1.5 var(--code)}
.selbar button:hover:not(:disabled){background:color-mix(in srgb,var(--paper) 16%,transparent)}
.cols{display:flex;flex-wrap:wrap;gap:var(--s1) var(--s4);padding:var(--s2) 0}
.cols label{display:inline-flex;align-items:center;gap:var(--s1);min-height:24px;font:var(--t2) var(--code);cursor:pointer}

/* Walkthrough */
.ex-box{padding:var(--s4) 0;overflow-wrap:anywhere}
.ex-box>.row{margin-bottom:var(--s2)}
.ex-ask .main{flex:none}
.ex-box h3{font:600 var(--t4)/1.4 var(--code);text-wrap:balance}
.ex-ask{display:flex;gap:var(--s2);margin:var(--s3) 0 var(--s2)}
.ex-ask input{min-height:36px}
.ex-ask .main{min-height:36px;padding:0 var(--s4)}
.ex-scope>.row{flex-wrap:wrap}
.ex-scope .seg{flex:none}
.sources{gap:0 var(--s4)}
.sources button{padding:0;color:var(--ink-2)}.sources button:hover:not(:disabled){background:none;color:var(--ink)}
.ex-status{margin:var(--s3) 0;padding:var(--s2) var(--s3);border-radius:var(--r1);background:var(--raise);font-size:var(--t2);line-height:1.6}
.ex-results{display:flex;flex-wrap:wrap;align-items:center;gap:var(--s1) var(--s3);margin-top:var(--s2)}
.ex-results .chip{display:inline-flex;align-items:baseline;gap:var(--s2);padding:2px var(--s2);border-radius:var(--r1);background:var(--raise);overflow-wrap:anywhere}
.ex-status.stale{box-shadow:inset 0 0 0 1px var(--warn)}
.ex-status .bar{margin-top:var(--s2)}
.ex-story{display:grid;grid-template-columns:1fr auto auto;align-items:baseline;gap:var(--s3);padding:var(--s1) 0}
.ex-story>:first-child{text-align:left;overflow-wrap:anywhere;white-space:normal}
.ideas{margin-top:var(--s5);border-top:1px solid var(--rule);padding-top:var(--s4)}
.idea{width:100%;justify-content:space-between;text-align:left;min-height:40px;border-radius:0;border-bottom:1px solid var(--rule);padding:var(--s2) 0;gap:var(--s3)}
.idea svg{color:var(--ink-2);transition:transform var(--dur) var(--ease)}
.idea:hover:not(:disabled){background:none}.idea:hover svg,.idea:focus-visible svg{transform:translateX(3px);color:var(--ink)}
.answer{margin-top:var(--s4);border-top:1px solid var(--rule);padding-top:var(--s4)}

/* Cards that close something: recap, notes, finished review */
.card{margin:var(--s4) 0;padding:var(--s4);border-radius:var(--r2);background:var(--raise);overflow-wrap:anywhere}
.card .mark{margin:0 0 var(--s2)}
.card h3{font:600 var(--t4)/1.4 var(--code);margin-bottom:var(--s2)}
.card .bar{margin-top:var(--s3)}
.keys{margin:var(--s2) 0 var(--s3);padding:var(--s3);border-radius:var(--r2);background:var(--raise);font-size:var(--t2);display:grid;grid-template-columns:auto minmax(0,1fr);gap:var(--s1) var(--s3)}
.empty{padding:clamp(32px,14vh,120px) 0 var(--s5);text-align:center;text-wrap:balance}
.empty strong{display:block;font:600 var(--t4)/1.4 var(--code);margin:var(--s3) 0 var(--s1)}
.empty button{margin-top:var(--s4)}
.mark{width:44px;height:44px;margin:0 auto;display:block;fill:none;stroke-width:2.4;stroke-linecap:round;stroke-linejoin:round}
.mark .l{stroke:var(--rule)}.mark .t{stroke:var(--ink-3)}
.done .t{stroke:var(--ok);stroke-dasharray:30;animation:draw 420ms var(--ease) backwards}
details{margin-top:var(--s3)}
summary{display:flex;align-items:center;gap:var(--s1);min-height:28px;cursor:pointer;list-style:none;font:500 var(--t2)/1.5 var(--code);color:var(--ink-2)}
summary::-webkit-details-marker{display:none}
summary:hover{color:var(--ink)}
summary::before{content:"";width:5px;height:5px;margin:0 2px;border:solid currentColor;border-width:1.5px 1.5px 0 0;transform:rotate(45deg)}
details[open]>summary::before{transform:rotate(135deg)}
.drawers{margin-top:var(--s5);border-top:1px solid var(--rule)}

@keyframes pulse{from{opacity:1}to{opacity:.25}}
@keyframes sheen{from{background-position:200% 0}to{background-position:0 0}}
@keyframes enter{from{opacity:0;transform:translateY(4px)}}
@keyframes draw{from{stroke-dashoffset:30}}
@keyframes roll{from{top:12px;opacity:1}96%{opacity:1}to{top:calc(100% + 12px);opacity:0}}
@keyframes hop{from{opacity:0;transform:scale(.3)}60%{transform:scale(1.18)}}
@keyframes land{from{opacity:0;transform:translateX(-6px)}}
@keyframes swipe{from{background-size:0 100%}}
@keyframes scan{from{background-position:0 100%}to{background-position:100% 100%}}
@media (max-height:640px){.cfoot{position:static}.bf-acts{position:static}}
/* AI providers pane */
.ai-box{padding:var(--s4) 0;overflow-wrap:anywhere}
.ai-box h3{font:600 var(--t4)/1.4 var(--code)}
.ai-summary{margin-top:var(--s1)}
.ai-toggles{display:flex;flex-direction:column;gap:var(--s1);margin:var(--s3) 0;padding:var(--s2) var(--s3);border-radius:var(--r1);background:var(--raise)}
.ai-check{display:inline-flex;align-items:center;gap:var(--s2);font:var(--t2)/1.4 var(--prose);cursor:pointer}
.ai-size{display:flex;align-items:center;gap:var(--s2);flex-wrap:wrap;padding-top:var(--s1);border-top:1px solid var(--rule);margin-top:var(--s1)}
.ai-size-val{min-width:44px;text-align:center;font-size:var(--t2)}
.ai-list{display:flex;flex-direction:column;gap:var(--s2);margin-top:var(--s3)}
.ai-card{padding:var(--s3);border:1px solid var(--rule);border-radius:var(--r2);background:var(--paper)}
.ai-card.on{border-color:color-mix(in srgb,var(--ok) 45%,var(--rule))}
.ai-head{display:flex;align-items:center;gap:var(--s2);flex-wrap:wrap}
.ai-head strong{flex:1 1 auto}
.ai-rank{font-size:var(--t1);color:var(--ink-2)}
.ai-status.ok::before{background:var(--ok);border-radius:50%}
.ai-status.warn::before{background:var(--warn);transform:rotate(45deg)}
.ai-status.off::before{background:var(--ink-3)}
.ai-iso{margin-top:var(--s1);line-height:1.45}
.ai-path{margin-top:2px;overflow-wrap:anywhere}
.ai-acts{margin-top:var(--s2);gap:var(--s1)}
.ai-acts button.icon{width:24px}
.ai-test{margin-top:var(--s1);font-family:var(--code)}
.ai-test.ok{color:var(--ok)}.ai-test.no{color:var(--no)}
.ai-voice{margin-top:var(--s3)}
.ai-form{display:flex;flex-direction:column;gap:var(--s2);margin-top:var(--s2)}
.ai-field{display:flex;flex-direction:column;gap:2px}
.ai-presets{gap:2px}
.ai-warn,.ai-notice{margin:var(--s2) 0}

@media (max-width:340px){.tabs .wide{display:none}}
@media (max-width:290px){
  body{padding-inline:var(--s3)}
  .shell{margin-inline:calc(var(--s3)*-1);padding-inline:var(--s3)}
  .cfoot{margin-inline:calc(var(--s3)*-1);padding-inline:var(--s3)}
  .tabs{gap:var(--s2)}.tabs button{font-size:var(--t1)}
  .meter{display:none}
  .cfoot .nav{gap:2px}.cfoot .nav button{padding-inline:2px}
  .line1{flex-wrap:wrap;row-gap:0}.line1 .fname{max-width:calc(100% - 14px)}.line1 .tag[class*=risk-]{flex-basis:100%}
  .tools button{white-space:normal;text-align:left}
}
@media (max-width:260px){
  .tabs{gap:var(--s2);overflow-x:auto;scrollbar-width:none;flex-wrap:wrap}
  .tabs button{flex:none}
}
@media (forced-colors:active){.strip i,.dot,.seg-acc,.seg-rej,.tag::before{forced-color-adjust:none}}
${diagramCSS}
${chartsCSS}
@media (prefers-reduced-motion:reduce){*,*::before,*::after{transition-duration:1ms!important;animation-duration:1ms!important;animation-delay:0s!important;animation-iteration-count:1!important}.live::before{animation:none!important}}
`;

module.exports = { CSS };
