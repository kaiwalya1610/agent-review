# Vetted

Accept or reject changes made by any coding agent (Claude Code, Antigravity, Codex, or CLI scripts), inside the file, with hunk and line-level control, local symbol and risk insights, and full undo/redo.

## Highlights

- **Granular Inline Control:** Accept or reject a whole file, a single hunk, or just the lines you select (`Alt+Enter` / `Alt+Shift+Enter`). Works on added (green) and removed (red) lines, as well as newly created and deleted files.
- **Full Undo & Redo:** SHA-backed undo and redo history (up to 150 steps across reloads), ordered chronologically across your main repo, nested repos, and git worktrees, with selective per-decision undo in the sidebar.
- **Symbol & Tiered Risk Insights:** Expand any file in the sidebar to see its enclosing functions, classes, or headings, proportional diff size, edit churn, git commit badges, and tiered risk flags (`HIGH` security/destructive, `MED` deps/schema/large rewrites, and hygiene leftovers).
- **Why? Explanations:** Click **Why?** on any change (CodeLens, hover, right-click, or the sidebar's **Why** button / `w`) to open Cursor's chat pane (`Cmd+L`) prefilled with a structured prompt and the change's code + context. Press Enter to ask whatever model you have selected there — no separate sign-in or background API calls.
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

To start over, run **Vetted: Reset Review History** (or pick it from the status-bar menu): whatever is on disk becomes the new accepted copy, and undo history and rejection notes are cleared. Stored copies for folders that no longer exist, such as removed worktrees, are deleted automatically when the extension starts.

Gitignored files are left out; tracked folders inside git repos (including `build/` or `target/`) are reviewed normally. Files that look like secrets (`.env`, keys, `credentials.json`), binaries, files over 1 MB, and pre-existing untracked files are never copied automatically and are named in the sidebar (with a one-click **Track from now** option where safe).

Anything written to disk outside the editor counts as an agent change. Edits saved inside the editor count as yours and rebase cleanly around pending agent changes. Branch switches, pulls, merges, and resets are separated via git reflog and not mixed into the review, while agent commits stay under review with their commit hash shown.

## Why? Explanations

**Where to click:** the **Why?** CodeLens above a change, the **Why?** link in its hover, **Explain This Change (Why?)** in the right-click menu, or **Why** on a change in the sidebar (`w` for the selected file's first change).

**How it works:** clicking **Why?** opens Cursor's native chat pane (`workbench.action.chat.open` / `Cmd+L`) with a structured prompt and the change prefilled (without auto-submitting, so you can review or edit before pressing Enter). If the chat command is unavailable (for example in plain VS Code), it copies the prompt to your clipboard so you can paste it into any agent chat.

**Default prompt asks the agent to cover:**
1. Why this specific function/code is here
2. What it does in plain language
3. Its role in the overall changes (including other changed files in the review)
4. A step-by-step dry run with a tiny example
5. Flowcharts or diagrams when helpful
6. Edge cases or risks to watch out for

**Settings:**

| Setting | Default | What it does |
|---|---|---|
| `agentReview.explain.prompt` | `""` | Custom instructions placed at the top of the Why? prompt; blank uses the built-in prompt |
| `agentReview.explain.contextLines` | `5` | Lines of code around the change included in the prompt |

Zero external runtime dependencies.

## Development & Packaging

```bash
npm test
npm run package
```
