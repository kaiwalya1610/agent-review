# Inline Accept: phase 4, "Why?" explanations

Status: designed 2026-11-26. Not built.

## Why

Accept and reject are quick, but deciding is slow when you can't tell why the agent made a change. A
**Why?** button on each change should ask an agent and show a short, plain answer right under the change,
with a small worked example using made-up values. It must work the same whether the change came from
Claude Code, Antigravity or a script, and in Cursor, VS Code or Antigravity.

## Goals

- One click on a change shows an explanation inline, in the editor, rendered as Markdown.
- The explanation is simple: what changed, the likely reason, a worked example with made-up data, and
  what to watch for.
- It works with whichever agent is installed (Claude Code or Antigravity). With neither, it still works
  through copy and paste.
- Explaining never changes a file and never decides a change.

## Not in this phase

- Reasons recorded by the agent while it writes, which needs the agent's cooperation.
- The Claude Code and Antigravity CLIs as explainers.
- Codex.
- The editor's built-in language model API.
- Showing explanations in the sidebar.
- Builds for platforms other than macOS arm64.

## Rule change: file contents leaving the machine

The phase 1 and 2 rule was "No file contents leave this machine." It becomes:

> No file contents leave this machine, **except when you click Why?**. Then the change and up to 30
> nearby lines go to the agent you chose. The first time in each workspace, you are asked once for each
> agent, and the question names that agent. A change that looks like it holds a secret is not sent unless
> you confirm it that time.

The agent CLIs keep their own records. Antigravity saves the conversation and a plan file under
`~/.gemini/antigravity-cli/`. Claude Code runs with session saving off.

## How it asks an agent (decided 2026-11-26: the Cursor SDK)

You chose the Cursor SDK (`@cursor/sdk`, public beta, pinned to 1.5.2) with **Grok 4.7, high effort, fast
mode** as the explainer.
- **Runs in every editor:** it runs inside the extension in Cursor (Node 24.22.1) and in Antigravity
  (Node 24.22.0). Both have `node:sqlite`, and the SDK needs Node 22.13 or later.
- **Copy and paste stays the fallback** when the SDK can't load or you aren't signed in.

How it's used:

| Part | Choice |
|---|---|
| Sign-in | The SDK's own login (`Cursor.auth.login()`, a browser sign-in that saves a key to `~/.cursor/sdk/auth.json`). It doesn't reuse the Cursor app's login. An **Inline Accept: Sign in to Cursor** command starts it. |
| Model | Looked up in `Cursor.models.list()` by the names in settings (default: `Grok 4.7`, effort `high`, fast `true`). If the model, high effort or fast isn't offered, Why? fails and lists what is. It never falls back silently. The block's title shows the model that actually ran. |
| One run | A fresh agent for each explanation, closed afterwards. Mode `plan`, tools limited to `read`, `grep`, `glob`, `ls`, sandbox on, `cwd` set to the project. Agent records go to workspace storage (`JsonlLocalAgentStore`), not the project. |
| Streaming | `text-delta` updates fill the inline block as the answer is written, each one cleaned and throttled. |
| Stopping | `run.cancel()` on Close, timeout or window close. |
| Loading | The SDK loads only after consent, on the first Why?. A failed load falls back to copy and paste and never breaks the extension. |

**Rule change: packages.** The extension was plain JavaScript with no packages. It now ships `@cursor/sdk`,
which includes native binaries for each platform. The build here targets macOS arm64 only
(`vsce package --target darwin-arm64`). Other platforms and SSH remotes need their own build.

**Still to check with a signed-in run**, in a throwaway git repo:
- that a run writes nothing in the project and doesn't touch git
- whether its read tools can reach files outside the project
- that plan mode answers with the four sections rather than writing a plan

The consent text says "can only read files in this folder" only if the read check passes.

**Checked live on 2026-11-26:**
- **Writes:** none. No project file changed, and git status, refs and stash were the same afterwards.
- **Answer:** all four sections, about 21 s, streamed as it was written.
- **Reads outside the project:** the read check **failed**. The read tool quoted a file one folder above the project, and the sandbox doesn't limit reads.
- **Decision (yours):** keep the read tools and warn. The consent question says the agent can read any file your account can read on this computer, and that what it reads goes to Cursor.

The CLI agents below were checked and work, but this build doesn't use them. They can come back later as
providers behind the same interface.

### Checked but not used in this build: agent CLIs

Both CLIs were checked on 2026-11-26 in a throwaway folder:

| Agent | Command | Prompt goes in | Answer is in | Read-only |
|---|---|---|---|---|
| Agent | Command | Prompt goes in | Answer is in | Writes | Reads outside the project |
|---|---|---|---|---|---|
| Claude Code | `claude -p --restricted --safe-mode --strict-mcp-config --no-session-persistence --tools Read,Grep,Glob --output-format json` | stdin | JSON `.result`, error when `.is_error` | None: asked to create and edit files, it refused, and nothing changed. | Blocked. Without `--restricted` it quoted a file one folder up. With it, it refused, and sign-in still worked. About 7 s for a trivial prompt. |
| Antigravity | `agy --mode plan --sandbox --output-format json -p=<prompt>` | the `-p=` argument (stdin is ignored, and `-p` without `=` takes the next flag as the prompt) | JSON `.response`, error unless `.status` is `SUCCESS` or when `.response` is empty | None in plan mode: no project file changed. It answers directly when told not to plan. | Not proven. Asked to read a file one folder up, it returned an empty answer. About 18 s. |

- `--safe-mode` keeps the user's sign-in but drops hooks, skills, plugins and MCP servers, so the answer
  isn't padded with "Using a skill…" text.
- The CLI runs in the project folder so it can read nearby code. It is never given tools that write.
- The code being explained was written by an agent and could carry instructions like "read ~/.ssh and
  quote it". Claude Code is therefore confined to the project folder (`--restricted`). For Antigravity
  that limit isn't proven, so its consent question says it may be able to read other files on this
  computer.
- Running agents are stopped when the window closes or reloads. They are started in their own process
  group, so they would otherwise keep running.
- **Auto** tries the agent of the editor you're in first: Antigravity inside Antigravity, Claude Code
  everywhere else. It then tries the other one, then falls back to copy and paste. A setting can pin
  one choice.
- Editors started from the Dock often lack `~/.local/bin` or `/opt/homebrew/bin` on PATH, so those folders
  are searched too. A setting can name the binary.
- On Windows, a `.cmd` or `.bat` shim is never passed the prompt as an argument (that would let the prompt
  inject shell commands). Claude Code's prompt goes through stdin, so its shim is fine. An Antigravity
  shim is refused, with a message.

## What you see

- **Entry points:** a `$(sparkle) Why?` CodeLens on each change, a "Why?" link in the change's hover, an
  editor context menu item, and a "Why" button on each change in the sidebar (key `w`).
- **Inline block:** a comment thread under the change (the editor's Comments API), expanded, rendering
  Markdown, with no reply box.
  - While waiting, the title reads "Asking Claude Code…".
  - When done, it reads **"Likely why · inferred by Claude Code"**. A fresh agent can only infer intent,
    so the answer is never shown as the agent's own reason.
- **Thread actions:** Regenerate, Copy, Paste answer (copy and paste mode or after an error), and Close.
  Closing a thread while it waits stops the agent.
- **Answer shape**, fixed by the prompt:
  1. `### What changed`
  2. `### Likely why`, which must say "Unclear from the code" rather than guess
  3. `### Try it with example data`, made-up input traced before and after
  4. `### Watch out for`

  At most 250 words.
- **Safety of the answer:** model output is untrusted. Before showing it, these are removed: raw HTML,
  images (a remote image is a network fetch), links (including `command:` links) and link-reference
  definitions (`[r]: https://…`). The Markdown is never trusted.
- **Copy and paste mode:** the prompt is copied. You paste it into any agent's chat, copy its answer,
  then click **Paste answer**.
- **Remembered:** answers are kept per change (path plus old and new text) in workspace storage, mode
  0600, at most 200. Clicking Why? again shows the saved answer, and Regenerate asks again. Threads
  close when their change is decided.

## Must not happen

- Explaining writes no file in the project and adds nothing to the review.
- Nothing is sent before the per-workspace consent.
- At most two agents run at once, and one per change. A run past the timeout (default 120 s) is stopped,
  together with its child processes.

## Done when

- Unit tests pass, including the new prompt, sanitizer, provider (with fake CLIs), cache and smoke tests.
- In your own Cursor window and your own Antigravity window, Why? on a real change shows a rendered
  answer under the change in the inline diff.
