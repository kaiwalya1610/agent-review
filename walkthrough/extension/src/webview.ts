import * as crypto from 'crypto';
import * as vscode from 'vscode';

/** Shared shell for the walkthrough's webview panels: strict CSP (no network, nonce'd script) and theme-aware base CSS. */
export function webviewHtml(webview: vscode.Webview, title: string, css: string, body: string, script: string): string {
  const nonce = crypto.randomBytes(16).toString('base64');
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src ${webview.cspSource} data:; style-src 'unsafe-inline'; script-src 'nonce-${nonce}';">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${title}</title>
<style>
  :root { color-scheme: light dark; }
  * { box-sizing: border-box; }
  body {
    margin: 0; padding: 0;
    background: var(--vscode-editor-background);
    color: var(--vscode-editor-foreground);
    font: 13px/1.45 var(--vscode-font-family);
  }
  button {
    font: inherit; cursor: pointer; border: 1px solid var(--vscode-button-border, transparent);
    background: var(--vscode-button-secondaryBackground); color: var(--vscode-button-secondaryForeground);
    padding: 3px 10px; border-radius: 4px;
  }
  button:hover { background: var(--vscode-button-secondaryHoverBackground); }
  button.primary { background: var(--vscode-button-background); color: var(--vscode-button-foreground); }
  code, pre, .mono { font-family: var(--vscode-editor-font-family); font-size: var(--vscode-editor-font-size, 12px); }
  .muted { color: var(--vscode-descriptionForeground); }
  .toolbar { display: flex; gap: 8px; align-items: center; padding: 8px 12px; border-bottom: 1px solid var(--vscode-panel-border); flex-wrap: wrap; }
  .toolbar h1 { font-size: 13px; font-weight: 600; margin: 0 auto 0 0; }
${css}
</style>
</head>
<body>
${body}
<script nonce="${nonce}">
${script}
</script>
</body>
</html>`;
}

/** Escape for HTML text built on the extension side. */
export function esc(s: string): string {
  return s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!);
}
