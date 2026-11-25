# Inline Accept

Accept or reject changes made by any coding agent (Claude Code, Antigravity, Codex, or CLI scripts), inside the file, with hunk and line-level control, local symbol and risk insights, and full undo/redo.

## Highlights

- **Granular Inline Control:** Accept or reject a whole file, a single hunk, or just the lines you select (`Alt+Enter` / `Alt+Shift+Enter`). Works on added (green) and removed (red) lines, as well as newly created and deleted files.
- **Full Undo & Redo:** SHA-backed undo and redo history (up to 150 steps across reloads), ordered chronologically across your main repo, nested repos, and git worktrees, with selective per-decision undo in the sidebar.
- **Symbol & Tiered Risk Insights:** Expand any file in the sidebar to see its enclosing functions, classes, or headings, proportional diff size, edit churn, git commit badges, and tiered risk flags (`HIGH` security/destructive, `MED` deps/schema/large rewrites, and hygiene leftovers).
- **Close the Loop with Your Agent:** Use **Reject with Note** on any hunk or file, then click **Copy prompt for agent** to get a clean Markdown summary with exact file paths, line ranges, symbols, and reasons to paste straight into Claude Code or Antigravity.
- **Clear Inline Actions:** The change under your cursor gets a coloured edge plus green **Accept** and red **Reject** hints with their shortcuts; hover it for clickable coloured buttons. CodeLens actions carry icons and shortcut hints. Colours are themeable (`agentReview.acceptBackground`, `agentReview.rejectBackground`, `agentReview.focusedChangeBorder`, …) and the hints can be turned off with `agentReview.showActionHints`.
- **Fast Review Flow:** Sticky segmented progress bar (accepted vs rejected), live agent-writing banner, search and category/risk filter pills, Timeline vs Folder Tree view, batch/folder accept and reject, Defer/Pin for later, keyboard flow mode (`j`/`k`, `a`/`x`/`n`/`d`, `u`/`r`, `/`, `?`), and a Review Complete recap card.

## Keyboard Shortcuts

- `Option+Enter` (`Alt+Enter`): Accept hunk at cursor, or accept only selected lines
- `Option+Shift+Enter` (`Alt+Shift+Enter`): Reject hunk at cursor, or reject only selected lines
- `Ctrl+Option+Down` / `Up`: Next and previous change
- `Ctrl+Option+Z` / `Ctrl+Option+Shift+Z`: Undo and Redo
- `Ctrl+Option+R`: Jump to next flagged risk

## How Tracking Works

It covers every local project you open (filter live with `agentReview.onlyFolders`), nested git repositories, and git worktrees where agents often work. Copies of your text files and SHA-referenced undo/redo history stay strictly in workspace storage on this machine (`0600` permissions). Nothing is sent anywhere.

Gitignored files are left out; tracked folders inside git repos (including `build/` or `target/`) are reviewed normally. Files that look like secrets (`.env`, keys, `credentials.json`), binaries, files over 1 MB, and pre-existing untracked files are never copied automatically and are named in the sidebar (with a one-click **Track from now** option where safe).

Anything written to disk outside the editor counts as an agent change. Edits saved inside the editor count as yours and rebase cleanly around pending agent changes. Branch switches, pulls, merges, and resets are separated via git reflog and not mixed into the review, while agent commits stay under review with their commit hash shown.

## Development & Packaging

```bash
npm test
npm run package
```
