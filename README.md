# Vetted

Accept or reject changes made by any coding agent (Claude Code, Antigravity, Codex, or CLI scripts), inside the file, with hunk and line-level control, local symbol and risk insights, and full undo/redo.

[![Vetted flags a removed admin check, compares a changed refund limit, and quizzes you on it](media/promo.gif)](https://github.com/kaiwalya1610/agent-review/releases/download/v0.7.3/Vetted_promo.mp4)

[Watch the full 97-second video with sound](https://github.com/kaiwalya1610/agent-review/releases/download/v0.7.3/Vetted_promo.mp4)

## Highlights

- **Stay on Par:** Agents write faster than anyone can read. Vetted shows what each change means, why your agent made it, and which of the changes you accepted are still fuzzy (see [Stay on par](#stay-on-par)).
- **Granular Inline Control:** Accept or reject a whole file, a single hunk, or just the lines you select (`Alt+Enter` / `Alt+Shift+Enter`). Works on added (green) and removed (red) lines, as well as newly created and deleted files.
- **Full Undo & Redo:** SHA-backed undo and redo history (up to 150 steps across reloads), ordered chronologically across your main repo, nested repos, and git worktrees, with selective per-decision undo in the sidebar.
- **Symbol & Tiered Risk Insights:** Expand any file in the sidebar to see its enclosing functions, classes, or headings, proportional diff size, edit churn, git commit badges, and tiered risk flags (`HIGH` security/destructive, `MED` deps/schema/large rewrites, and hygiene leftovers).
- **Why? Pictures:** Click **Why?** on any change (CodeLens, hover, right-click, or the sidebar's **Why** button / `w`) to see what it does in the sidebar: for a changed number in a comparison, before and after results for an example value you can edit, with presets, a three-range strip and a table. The picture is worked out locally from the lines. The written explanation beside it comes from AI once you approve it (see [AI explanations](#ai-explanations)). **Ask in chat** opens Cursor's chat pane (`Cmd+L`) prefilled with a structured prompt and the change's code + context; press Enter to ask whatever model you have selected there.
- **Close the Loop with Your Agent:** Use **Reject with Note** on any hunk or file, then click **Copy prompt for agent** to get a clean Markdown summary with exact file paths, line ranges, symbols, and reasons to paste straight into Claude Code or Antigravity.
- **Clear Inline Actions:** The change under your cursor gets a coloured edge plus green **Accept** and red **Reject** hints with their shortcuts; hover it for clickable coloured buttons. CodeLens actions carry icons and shortcut hints. Colours are themeable (`agentReview.acceptBackground`, `agentReview.rejectBackground`, `agentReview.focusedChangeBorder`, …) and the hints can be turned off with `agentReview.showActionHints`.
- **In Short:** When an agent leaves more than one change, the sidebar opens on one card for the whole batch: what your code does differently now, drawn as a flow, with the few changes worth a peek, **Accept all** and **Run tests** (see [In short](#in-short)).
- **Review Strip:** One bar for every waiting change, riskiest first: height is size, colour is risk, and the line underneath fills green and red as you decide. Click a bar to open that change.
- **Explained Before You Ask:** A single change opens with its code and a local explanation. **Ask walkthrough** (`2`) opens the relevant files and explains each highlighted range inside the editor.
- **Stories:** Ask a question and Vetted opens a notebook that draws the answer page by page while a voice explains it. Stop anywhere, play with a page, circle something and ask. It works for a change, for a whole project, and for results such as two backtest runs (see [Stories](#stories)).
- **Insights:** Progress, risk, size, kind and pace of the review as charts (`3`), each with a one-line summary and a table, plus a map of which changed files use each other.
- **Fast Review Flow:** Live agent-writing banner, search and category/risk filters, three list views (time, folder, sortable table with column choice and row selection), Defer/Pin for later, keyboard flow mode (`j`/`k`, `a`/`x`/`n`/`d`, `u`/`r`, `/`, `?`), and a Review Complete recap card.

## Keyboard Shortcuts

- `Option+Enter` (`Alt+Enter`): Accept hunk at cursor, or accept only selected lines
- `Option+Shift+Enter` (`Alt+Shift+Enter`): Reject hunk at cursor, or reject only selected lines
- `Ctrl+Option+Down` / `Up`: Next and previous change
- `Ctrl+Option+Z` / `Ctrl+Option+Shift+Z`: Undo and Redo
- `Ctrl+Option+R`: Jump to next flagged risk

## How Tracking Works

It covers every local project you open (filter live with `agentReview.onlyFolders`), nested git repositories, and git worktrees where agents often work. Copies of your text files and SHA-referenced undo/redo history stay strictly in workspace storage on this machine (`0600` permissions). Nothing is sent anywhere unless you approve [AI explanations](#ai-explanations), which send the finished batch, the change you are looking at and the next one in review order, turn on the OpenRouter voice for [walkthroughs](#explore--integrated-walkthroughs), which sends the text it reads aloud, or turn on pictures for [stories](#stories), which sends OpenRouter a brief for each diagram with the narration of its page, the painted diagram and the pictures to choose from, and sends Openverse a few search words. Known secrets are removed from all of these.

To start over, run **Vetted: Reset Review History** (or pick it from the status-bar menu): whatever is on disk becomes the new accepted copy, and undo history and rejection notes are cleared. Stored copies for folders that no longer exist, such as removed worktrees, are deleted automatically when the extension starts.

Gitignored files are left out; tracked folders inside git repos (including `build/` or `target/`) are reviewed normally. Files that look like secrets (`.env`, keys, `credentials.json`), binaries, files over 1 MB, and pre-existing untracked files are never copied automatically and are named in the sidebar (with a one-click **Track from now** option where safe).

Anything written to disk outside the editor counts as an agent change. Edits saved inside the editor count as yours and rebase cleanly around pending agent changes. Branch switches, pulls, merges, and resets are separated via git reflog and not mixed into the review, while agent commits stay under review with their commit hash shown.

## In short

One card for a whole batch, so you can take it in before you accept it.

- **The picture is a flow.** It follows what your program does, step by step. A plus is new, a wave works differently now, a cross no longer happens, and a dotted ring was there all along. Where one value was swapped for another you see both. Click a step for its changes, and the play button to watch it again.
- **Worth a peek.** Up to four changes most likely to surprise you. A high risk Vetted found in code is always among them.
- **Accept all** takes exactly the batch on the card. If something new came in, nothing is accepted and the card shows it first. You can undo it.
- **Run tests** runs your project's own test command in a terminal and shows whether it passed. It runs only when you click, in trusted workspaces, and the card shows everything it will run. Set another with `agentReview.testCommand`.
- **When it is written.** About ten seconds after the agent goes quiet, if the sidebar is open, and again when at least a quarter of the batch is new. Smaller additions are counted on the card, with **Update**. With `agentReview.explain.automatic` off it is written only when you ask.
- **Without AI** the card shows the parts of the project that changed and their largest files, worked out on your machine.

An AI writes the flow, so it can be wrong. Of a large batch it reads the riskiest and largest changes closely and only the names and sizes of the rest; the card says how many.

## Why? Explanations

**Why? (the local picture).** Click the **Why?** CodeLens above a change, the **Why?** link in its hover, **Why? Show What This Changes** in the right-click menu, **Why** on a change in the sidebar, or press `w` on the change card or on a picked file in the list (a file with several changes asks which one). The sidebar shows the change with its old and new check side by side. When a number in a comparison like `amount >= 1000` became `amount >= 500`, type a value or press a preset to see which versions it passes; Reset returns to the example. Anything it cannot read as a plain numeric comparison shows the exact lines instead of a guess. **Show source** opens the accepted or current side at the right line, and **Show exact diff** opens the diff. This local picture is computed on your machine and sends nothing.

**Ask in chat.** The **Ask in chat** link in the hover, **Ask in Chat About This Change** in the right-click menu and the card's **Ask in chat** button keep the previous behaviour described below.

**How Ask in chat works:** it opens Cursor's native chat pane (`workbench.action.chat.open` / `Cmd+L`) with a structured prompt and the change prefilled (without auto-submitting, so you can review or edit before pressing Enter). If the chat command is unavailable (for example in plain VS Code), it copies the prompt to your clipboard so you can paste it into any agent chat.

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

## Stay on par

Accepting a change takes one key. Understanding it is easy to skip. These parts help you keep up, and none of them ever holds back **Accept**.

- **Read it beside the code.** Once a change is explained, the **Why?** label above it becomes the answer in a few words, and hovering shows more. **Read here** (or **Read in editor** in the sidebar) opens the explanation under the change and follows you to the next one until you close it.
- **Why, from your agent.** A diff shows what changed, not why. In the **AI** tab, press **Copy instructions for your agent** and paste them into `CLAUDE.md`, `AGENTS.md` or your agent's rules. The agent then adds one line per edit to `.vetted/why.jsonl`, and Vetted shows it on the change that contains exactly that line. When nothing matches, it shows nothing. The file is written by your agent, so read it as a claim, not proof.
- **Step through it.** The worked example plays one step at a time and stops before the step that matters, so you can work it out first. **Show all** is remembered.
- **Boss fight.** One to three questions about the change. See [AI explanations](#ai-explanations).
- **Rematch.** When you accept an explained change without getting its question right, Vetted keeps that question. The recap lists what you got and what is still fuzzy, and **Rematch** asks again, also while you wait for your agent. Changes you accepted without opening are counted as unread.

The reasons and your answers stay on this machine and are never sent to a provider. Vetted keeps up to 60 questions per workspace for 30 days. **Reset Review History** and **Clear decision history** remove them.

## AI explanations

Focus a change and an approved model reads it once. In that one answer it decides whether the change needs explaining and, if so, says what is different, why it matters, and traces a small example through the changed lines. Large changes show which lines the model saw.

Small edits stay quiet. Docs, comments, formatting and routine flag toggles get no explanation and no quiz, only the diff, the risks and your controls. Size does not decide: turning off a permission check is one line and is explained. The model can misjudge this, so a quiet change is not a safe change. **Ask walkthrough** always answers.

**Boss fight** asks up to three multiple-choice questions about the diff. Pick an answer to see the model’s explanation and your score. Your answers stay on this machine and never accept or reject a change. The answer key comes from the model and can be wrong. Without AI, the local explanation and exact diff still work.

- **Default provider & fallback chain:** Open the **AI** tab (`4`) — or run **Vetted: Configure AI Providers & Fallback** — to pick a default provider, reorder the fallback order, and turn providers on or off:
  - **Antigravity (`agy`)** — runs in `--mode plan --sandbox --disable-slash-commands` in an empty temporary folder (note: read tools cannot be fully disabled).
  - **Codex (`codex`)** — runs `codex exec --sandbox read-only --ephemeral --ignore-user-config --skip-git-repo-check --no-subagents` in an empty temporary folder, reading the prompt on stdin (note: read access cannot be fully disabled).
  - **Claude Code (`claude`)** — runs with `--safe-mode --tools "" --strict-mcp-config --no-session-persistence` in an empty temporary folder.
  - **OpenAI-compatible API** — quick presets for OpenAI, OpenRouter, Ollama, and LM Studio (or any custom HTTPS / loopback HTTP `/v1/chat/completions` URL), with API keys stored only in VS Code SecretStorage and per-workspace authorization.
  - **Editor model** — uses VS Code / Cursor's built-in `vscode.lm` API.
- **Automatic fallback:** When fallback is enabled, if the default provider is unavailable, not signed in, rate-limited, times out, or errors, Vetted tries the next **enabled** provider in your order and shows which provider answered and why it fell back.
- **Connection test:** Each provider's **Test** button sends a tiny synthetic JSON check with zero project code (in trusted workspaces only).
- **One approval:** Nothing is sent until you enable a provider or approve the one-time offer. With no providers configured yet, Vetted offers an installed CLI once and includes **Choose provider…** to open the **AI** tab.
- **What is sent.** The changed lines you are looking at, small edits included, (old and new side, with the line numbers) plus your question, to the active provider only. Known secrets are redacted first, and `.env`, key, and credential files are never sent.
- **What is sent for the briefing.** The path, function name and size of every change in the batch (16 KB at most), and the changed lines of as many as fit in 48 KB, in one request. If an OpenAI-compatible API sends back something that cannot be read, it is asked once more. Known secrets are removed first, and secret files are not even named: the card lists them apart, as changes the AI did not see.
- **What is sent in Whole project.** Your question and a list of file names with their line counts and main declarations (about 40 KB at most), then only the files the provider asks for from that list: up to 10 files, 1,200 lines and 64 KB in all, in at most three requests. If an OpenAI-compatible API sends back something that cannot be read, that request is made once more. Secret files, git-ignored files, generated or vendored folders, links and binary files are never listed or read. The provider never reads your disk itself, unless you turn on **Research first** for a story (see [Stories](#stories)).
- **Prefetch.** After an explanation is ready, Vetted explains the next change in review order in the background (one at a time), so it is ready when you get there. Small edits are checked the same way.
- **Turn it off.** Toggle any provider off in the **AI** tab, set `agentReview.explain.automatic` to `false`, or decline the offer. A declined offer is not shown again automatically.

## Stories

In **Ask walkthrough** (`2`), choose **Story** and ask. Vetted opens a notebook tab that starts with the situation, follows one concrete example, and shows code only when the story needs it. Every page is drawn for that story: a flowchart that fills in as it is explained, a chart of your real numbers, a slider you can drag, or whatever suits the moment. Choose **Code tour** for the guided tour of the source in the editor.

- **Next is ready.** The next five pages are drawn and the next lines are spoken before you get there. If you skip far ahead, the page you land on may still be being drawn; the notebook says so, and you can go on without the drawing.
- **Stop anywhere.** Play and pause with Space, move with the arrow keys (Shift for a whole page), or click any point on the pencil timeline. Close the tab and open the story again from the sidebar to continue where you stopped.
- **Saved for later.** Every story is saved on this computer, for this project, with its pages and pins. Open it again under **Saved stories** in **Ask walkthrough**; the pages are not made again. **Delete** removes it.
- **Pinned in your files.** When the story shows code, the same lines are highlighted in the real file, with what was said about them beside the lines. Press `F` or the pin button under the page to pause and read there, with the inline diff if the change is still waiting. The file opens beside the story and follows along when you play on. **Hear this part** on a pin takes you back. **Pinned code** in the sidebar lists them all.
- **Ask in the middle.** Type a question, or press `D` to scribble and circle the part you mean. The answer becomes a page of its own, then the story goes on from where it was.
- **Research first (off by default).** Turn on **Research first** under the question and your coding agent (Antigravity, Codex or Claude Code) works as an agent before the story is written: it searches and reads the project, searches the web, opens pages and can send out helpers, over as many steps as it needs. Ask about anything, including a topic that is not in your code at all. The notebook shows each step while it works, usually for a few minutes and ten at most. The story is then written from its notes, the code it points at is shown from your real files, and **Web sources** in the sidebar lists the pages. A question you ask in the middle of such a story is looked up in the same way when the story does not hold the answer. If research fails, a story about your code is told without it and says so.
- **Results as well as code.** Click **Add results** beside the question box, or right-click files or folders in the Explorer and choose **Add Results to a Story**, to ask why two runs came out differently even when the code barely changed. CSV, TSV, JSON, JSON Lines and text logs work. Naming a result file in your question works too. Vetted reads and compares the files on your machine, and charts use the rows in your files.
- **Voice.** Stories use the same voice, speed and on/off setting as the code tour.
- **Pictures (off by default).** The pen draws flows, charts of your data and anything that moves. With pictures on, two more things can be used. An OpenRouter image model paints a diagram of your project when it has depth, nesting or many parts working together. It writes the labels itself, and the pen points at each part as the narrator mentions it. Ordinary objects, such as a padlock or a mailbox, come from [Openverse](https://openverse.org): a model that reads images picks the best of a few, or none, and the pen draws instead. Turn it on under **Story pictures** in the **AI** tab. It uses the same OpenRouter key as the voice, and Vetted asks before it first sends anything from your project. Choose the model, the style and the most diagrams in one story (3 by default). The default model is `google/gemini-nano-banana-3`. Painting, finding the parts and choosing pictures cost credits; one story stops asking at about 50 cents. The code tour has no pictures.
- **Where objects come from.** Only pictures marked CC0 or public domain are searched. Openverse does not guarantee those labels, so the link to each source is kept with the story. Pictures are kept on this computer and used again by later stories.
- **More searches.** Without a key, Openverse allows only a few searches a day. Under **Story pictures**, type your email and choose **Get more searches**: Openverse sends you a link to click, and the key is kept in the editor's secret storage.
- **Sounds.** Short effects, such as a page turn or a stamp, play while a story is read aloud. Turn them off under **Story pictures**; they work with pictures off and send nothing. Their sources are listed in [media/story/sounds/SOURCES.md](media/story/sounds/SOURCES.md).

**What a story sends.** The same code as any explanation (see [AI explanations](#ai-explanations)), or the files the AI asks for in **Whole project**, with known secrets removed. For results it sends a profile: column names and ranges, where two runs part ways, a few sample rows, and the first and last lines of a log. A very small file can fit in that profile whole. With **Research first** the agent makes as many requests as it needs before that. A story takes one request for the script, one for each page as you get near it, and one for each question you ask. With pictures on, each diagram is one request to paint it, with the AI's brief, real names from your code, the story's title and art direction and the title and narration of its page, and one more to find its parts in the painted image. Each new object is a search on Openverse, which gets a few search words, requests for the pictures it found and, if you registered, your Openverse key, and a request to OpenRouter with the candidate pictures and what they should show. Openverse gets your email only if you ask for more searches. Known secrets are removed. A script or page that comes back broken is asked for once more, and **Whole project** adds the requests that pick the files. Opening a saved story makes requests only for pages that were never drawn and for new questions. It keeps its pictures, so they are not paid for again, and stories saved by earlier versions open with theirs. If the voice is set to OpenRouter, it receives the words being spoken.

**What research can reach.** The agent runs in your project folder, so it can open any file there that is not secret, git-ignored files included, and what it reads goes to its provider as it does when you use that tool yourself. Vetted does not remove secrets written inside ordinary files from what the agent reads, only from its notes. It is told never to put your code or private names into a web search, but that is an instruction and not a lock. These are locks, set by each tool's own rules:
  - **Writing:** no agent can change a file. Claude Code and Antigravity get no commands either; Codex may run commands, in a read-only sandbox without network.
  - **Secret files** (`.env`, keys, credentials): closed to all three. Claude Code and Codex get patterns; Antigravity gets the paths git knows about when it starts.
  - **Other folders:** Claude Code and Codex see only the folders of this window. Antigravity has to ask before it reads elsewhere, and here nobody answers.
  - **Your own MCP servers, hooks and plugins** are not used by Claude Code and Codex. Antigravity is denied MCP tools.

A source is listed only if the agent's own log shows that page came up in a search or was opened, whenever the log names pages.

**Limits.** An AI writes and draws the story, so it can be wrong; check it against the pinned lines. A pin follows code that moved, and is left out when the code has changed. Drawn pages run in a locked frame with no network and no access to your files or the editor. A saved story holds the code it showed and the rows of its result files, both without known secrets, its pictures, and the speech bought from OpenRouter; the computer's own voice is made again. Claude Code starts drawing page 1 while the script is still being written; other providers start it afterwards, so the first page can take longer. A picture that cannot be made or found never stops a story: the page is drawn by pen. After two failures in a row no more are asked for, and when Openverse has no searches left, no more objects are looked for in that story.

## Explore & Integrated Walkthroughs

Vetted's sidebar has four tabs: **Inbox** (`1`), **Ask walkthrough** (`2`), **Insights** (`3`), and **AI** (`4`).

The code tour steps through the source in the editor. Set the choice beside the question box to **Code tour**, then choose **Ask walkthrough** on a change, ask about a symbol in the sidebar, or select code and run **Vetted: Explore Selected Code** followed by **Walk through selection**. An approved AI provider supplies the explanations. The tour runs inside Vetted without an MCP server or a separate extension.

- The editor opens at the first stop. Read the explanation beside the highlighted code and use **Next** or **Previous** to follow the example across files. Click the file and line in the sidebar to return to the current stop.
- You can leave the **Ask walkthrough** tab while an answer is being written. Your question, the answer and the stop you reached are there when you come back. **Finish** or **End tour** closes the walkthrough.
- Use **Ctrl+Alt+Right** or **Ctrl+Alt+Left** to move between stops. **Ctrl+Alt+Backspace** ends the tour and clears the highlights. On macOS use Control and Option.
- Each stop is read aloud, and moving or ending the tour cuts the voice off. **Ctrl+Alt+P** (or **Pause** in the tour) stops the voice so you can look around the code; press it again to go back to the same stop and hear it from the start. Click the speed in the tour (or run **Vetted: Set Walkthrough Voice Speed**) to listen at 0.75x to 3x. Set `agentReview.voice.autoplay` to move on when a stop has been read, or `agentReview.voice.enabled` to `false` for a silent tour.
- The voice is your computer's own (macOS `say`, Linux `espeak`, Windows speech), so nothing leaves the machine. Choose another one, and hear a sample, under **Walkthrough voice** in the **AI** tab. For a more natural voice, choose OpenRouter, add a key and pick any of its speech models and their voices (on Linux this needs `ffplay`, part of ffmpeg): each stop's explanation is then sent to an OpenRouter speech model (`agentReview.voice.openRouterModel`, `agentReview.voice.openRouterVoice`) with known secrets removed, and the local voice takes over if OpenRouter fails.
- Expand **Full explanation and example** for the overview, diagram and quiz when available. When a provider omits usable line references, Vetted shows the supplied source excerpts with an overview.
- Beside the question box, **This code** explains the selection or the change you are on. **Whole project** answers about any file of the project, including code committed long ago, with no pending change: the AI is given a map of the files, asks for the ones it needs, and you get the walkthrough in the order the code runs, a few lines at a time, across files. A selection or change you are on stays the first evidence. Follow-up questions keep the scope, and **Files read** under the answer lists what was sent; click one to open it at those lines.
- The highlighted path is an explanation of the code. Vetted does not run the example. If the source changes, select the updated code and ask again.

## Development & Packaging

```bash
npm run build
npm run test:walkthrough
npm test
npm run test:all
npm run package
```
