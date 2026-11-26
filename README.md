# Inline Accept

Accept or reject changes made by any coding agent (Claude Code, Antigravity, Codex, or CLI scripts), inside the file, with hunk and line-level control, local symbol and risk insights, and full undo/redo.

## Highlights

- **Granular Inline Control:** Accept or reject a whole file, a single hunk, or just the lines you select (`Alt+Enter` / `Alt+Shift+Enter`). Works on added (green) and removed (red) lines, as well as newly created and deleted files.
- **Full Undo & Redo:** SHA-backed undo and redo history (up to 150 steps across reloads), ordered chronologically across your main repo, nested repos, and git worktrees, with selective per-decision undo in the sidebar.
- **Symbol & Tiered Risk Insights:** Expand any file in the sidebar to see its enclosing functions, classes, or headings, proportional diff size, edit churn, git commit badges, and tiered risk flags (`HIGH` security/destructive, `MED` deps/schema/large rewrites, and hygiene leftovers).
- **Why? Explanations:** Click **Why?** on any change (CodeLens, hover, right-click, or the sidebar's **Why** button / `w`) and a read-only Cursor agent (Grok 4.7, high effort, fast mode by default) explains it under the change: what changed, the likely reason, a worked example with made-up data, and what to watch for. The answer streams into an inline block rendered as Markdown.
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

## Why? Explanations

**Where to click:** the **Why?** CodeLens above a change, the **Why?** link in its hover, **Explain This Change (Why?)** in the right-click menu, or **Why** on a change in the sidebar (`w` for the selected file's first change).

**How it answers:** through the [Cursor SDK](https://cursor.com/docs/sdk/typescript).
- **Fresh agent each time:** each answer comes from a new local agent running in plan mode, with only the read, grep, glob and ls tools, the sandbox on, and the project folder as its working folder. It has no tools that write. Its read tools are **not** confined to the project: a live check on 2026-11-26 showed it reading a file outside the project folder. Anything it reads is sent to Cursor, and the consent question says so.
- **Where its records go:** the agent's records are kept in this extension's workspace storage, not in your project.
- **The answer is a guess, and labelled so:** the block is titled "Likely why · inferred by Cursor (…)". The prompt makes the agent write "Unclear from the code" rather than invent a reason.

**Before you start:** run **Inline Accept: Sign in to Cursor for Why?** once. It opens a browser sign-in and stores a key in `~/.cursor/sdk/auth.json`. A `CURSOR_API_KEY` environment variable also works.

**Settings:**

| Setting | Default | What it does |
|---|---|---|
| `agentReview.explain.provider` | `cursor` | `clipboard` copies the prompt so you can ask any agent and paste its answer back with **Paste answer** |
| `agentReview.explain.model` | `Grok 4.7` | Matched against Cursor's model list by id, name or alias |
| `agentReview.explain.effort` | `high` | Reasoning effort. Why? fails and lists the options rather than silently using another one. |
| `agentReview.explain.fast` | `true` | Fast mode. Why? fails and lists the options if the model doesn't offer it. |
| `agentReview.explain.timeoutSeconds` | `120` | A run is stopped after this |
| `agentReview.explain.contextLines` | `30` | Lines around the change sent with it |

**What leaves the machine:** this is the one exception to "nothing is sent anywhere". The change and up to `contextLines` nearby lines go to Cursor, along with whatever files the agent reads in the project.
- **Consent:** you're asked once per workspace.
- **Secrets:** a change that looks like it contains a secret asks again every time.
- **Answers are cleaned:** raw HTML, images, links and `command:` links are removed before showing.

**Saved answers:** they're kept per change, up to 200, in workspace storage with mode `0600`. A change with a saved answer shows ✦ in the sidebar. **Regenerate** asks again, and **Close** stops a run that's still going.

**Platforms:** this build bundles the SDK's macOS arm64 binary only. Other platforms, and SSH remotes (where the extension runs on the remote machine), need a build made with their own `--target`. If the SDK can't load, Why? falls back to copy and paste.

## Development & Packaging

```bash
npm test
npm run package
```
