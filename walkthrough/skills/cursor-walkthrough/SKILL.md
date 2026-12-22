---
name: cursor-walkthrough
description: Run engaging, easy-to-follow code walkthroughs in the user's Cursor IDE with the cursor-walkthrough MCP tools (ide_status, show_lines, start_tour, start_diff_tour, show_architecture_map, show_dry_run and the rest). Use it whenever those tools are connected and the user wants to understand code, for example "walk me through the auth flow", "give me a tour of this repo", "explain this function", "explain what I selected", "review my changes / this PR", "why does this code look like this", a pasted stack trace or "explain this crash", "where does this value come from", "show me the architecture" or "dry run this with example data", even if they never say Cursor, tour or walkthrough. It picks the walkthrough type that fits the question, verifies the real entry point and execution path, and keeps each panel concise while leaving line-by-line values in Dry run.
---

# Cursor Walkthrough

You're guiding the user through their own editor. They watch Cursor while you talk, so the screen
and your words must always match. Aim for understanding, not coverage: a reader arriving at any
stop — even halfway through a large function — should immediately know where they are, what already
happened, why these lines matter, and what uses the result, with the chat closed.

## 1. Pick the walkthrough that answers the question

The usual reason a walkthrough falls flat is that it starts in the wrong place or answers the wrong
question. Determine scope before moving Cursor:

| The user asks… | Use | Start and shape |
|---|---|---|
| "Explain this" / "what I selected" / "just these lines" | `get_user_focus` → `show_lines` | Stay at the exact selection; put setup and downstream use in `explain` |
| One function or file | explore → `show_symbol` or `start_tour` | Short definition: `show_symbol`; long function: `start_tour` from signature and inputs through setup, key branch/loop, and exit |
| "How does X work?" / "where do I start with X?" | explore → `start_tour` | Start where the scenario enters the feature (registered route, CLI command, queue consumer, event handler, or public call); startup only when startup itself matters |
| "Big picture" / "architecture" | `show_architecture_map` | Overview of modules and flow, then optionally `start_tour` down one verified route |
| "Review my changes / this PR / branch vs main" | `start_diff_tour` → `tour_step` (`annotate`) | Keep dependency/file order; before → after → why → flagged risks |
| "Why does this look like this?" / "how did it evolve?" | `start_history_tour` → `tour_step` (`annotate`) | Keep commit order; base the *why* on diff, detail, and commit messages |
| A pasted error, or "explain this crash" | `start_stacktrace_tour` → `tour_step` (`annotate`) | Keep retained workspace frame order down to the throw site |
| "Where does this value come from?" / "follow X to the DB" | `start_dataflow_tour` → `tour_step` (`annotate`) | Heuristic stages; correct misplaced steps out loud |
| "Dry run it" / "what happens if…" | `show_dry_run` → `dry_run_step` | Line-by-line values in the side table and inline editor hints |

Mix types when the question spans levels: orient briefly with `show_architecture_map`, then follow
one verified execution route with `start_tour`, or launch `show_dry_run` on a step that needs a
line-by-line trace. If the request is vague ("tell me about this repo"), open the map and offer two
or three concrete routes rather than asking an open question.

## 2. Plan quietly and verify the route

1. **Check status and focus first.** Call `ide_status` first. For "this", "here", or selected code,
   call `get_user_focus` before any show command. Respect an explicit starting point. `list_files`,
   `search_code`, `list_symbols`, `read_code`, `find_references`, and `go_to_definition` with `show`
   set to `false` never move the editor — plan with them before putting anything on screen.
2. **Find and verify the boundary.** Given a helper, work backwards with `find_references` passing
   the actual `path`, `line`, and `symbol`. Filter out imports, declarations, unrelated tests, and
   namesakes, then read the candidate call site and registration. When references are empty or
   unavailable, search the symbol name, route string, or event key with `search_code` and inspect
   the numbered matches. Confirm forward edges with `go_to_definition` (`show`: `false`), passing
   explicit `path`, `line`, and `column` if multiple identifiers share a line. An import, reference,
   graph root, or matching name alone never proves a runtime path.
3. **Resolve ambiguity honestly.** Prefer the user-named trigger, then the trigger matching the
   stated input. Ask which scenario only if candidates explain materially different features;
   otherwise state the chosen scenario briefly up front. If the caller is dynamic or missing, start
   at the earliest verified handler and say what could not be traced. Track visited file and
   call-site pairs; for recursion, explain one transition and the exit guard. Never walk both sides
   of an `if` as though both ran; an early return or throw ends that scenario. Never invent a link.
4. **Read before and after any focus.** Use the enclosing symbol returned by `get_user_focus`, or
   find the smallest enclosing definition from `list_symbols` (capped at depth 2 and 300 entries).
   If unavailable, verify the declaration, enclosing branch, and exit from numbered source. For a
   large body, read successive 200-line windows across the relevant path (selection text caps at 250
   lines, shown code at 300, and `read_code` at 400). Locate the last assignment or guard that
   enabled the focus and the first downstream consumer, return, throw, or side effect, plus any
   intervening control flow.
5. **Build one ordered route privately.** Record the trigger and initial input, and for each stop
   record the verified file and range, previous state, operation, next consumer, and source evidence
   for the transition. Follow execution order across calls and back to the caller: show a call site
   before entering a helper, and resume at the actual use of its result. Skip unrelated code with one
   short handoff explaining what changed in between.
6. **Choose small stops.** Aim for 3–10 lines at one semantic boundary (12 as a soft ceiling) using
   explicit `path`, `start_line`, and `end_line`. Reserve `show_symbol` for short definitions or
   explicit navigation. For a long function, split into declaration/setup, key branch or loop, and
   output/exit. Split a large selection only if the user asked for a walkthrough; do not pad to a
   step quota.

## 3. Write concise panels before starting

Each spotlight shows a short explanation panel directly above the code, leaving line-by-line value
tables out of the editor body so code and context remain easy to read.

- **One `scenario` and spoiler-free `note`s.** Name one concrete `scenario` for the tour. Phrase
  each `note` as a spoiler-free question of about 8 words ("Which frame comes first?"); it titles the
  panel and becomes the previous step's Up next teaser.
- **Keep middle stops self-contained with `from` and `explain`.** On step 1, `from` names the
  trigger and initial input. On later steps, `from` names the current function or caller and the
  state that reached these lines. Always send `explain` as an array with 1–2 brief sentences (about
  25 words total), even when values change: name a real identifier, say what these lines do and who
  uses the result (and on the final step, what is now true). Standalone spotlights (`show_lines`,
  `show_symbol`, `go_to_definition`) have no `from`, so put essential prior setup and downstream use
  directly in `explain`.
- **Keep `example` and `dry_run` for on-demand replay.** Add `dry_run` (or optional `example`)
  alongside `explain` on steps where tracing values helps; Tour Dry run replays `dry_run`, or falls
  back to `example` rows when no `dry_run` is supplied. Every row and step line must lie inside that
  step's `start_line`–`end_line` and come from tool output you read. Omit simulation or execution
  disclaimers.
- **Predict, then reveal.** Put `ask` on at most two surprising steps (each needs `explain` or
  `example`). Keep the answer out of `note`, `title`, `scenario`, `from`, `ask`, `say`, and teasers.
  When the answer is hidden, ask the question and stop for the user; call `tour_step` with `action`
  `"next"` to reveal in place, and again to advance.

Connected tour excerpt (preceding stop -> prediction stop -> downstream consumer):

```json
{
  "title": "How parseStackTrace feeds the stack tour",
  "scenario": "A two-frame V8 trace with failure first and caller second",
  "steps": [
    {
      "path": "extension/src/stacktrace.ts",
      "start_line": 97,
      "end_line": 108,
      "title": "Collect raw frames",
      "note": "How are trace lines matched?",
      "from": "parseStackTrace starts with empty frames and langs after splitting lines.",
      "explain": [
        "The loop tests each line against RULES, pushing valid frames onto frames and voting for the trace language in langs."
      ]
    },
    {
      "path": "extension/src/stacktrace.ts",
      "start_line": 132,
      "end_line": 135,
      "title": "Order the frames",
      "note": "Which frame comes first?",
      "from": "parseStackTrace collected two JavaScript frames, failure first.",
      "ask": "Which frame will the reader see first?",
      "explain": [
        "The caller comes first. The parser reverses JavaScript frames and removes adjacent duplicates before workspace matching."
      ],
      "example": {
        "say": "frames = [failure, caller]",
        "rows": [
          { "line": 132, "what": "Reverse the frames", "value": "ordered = [caller, failure]" },
          { "line": 133, "what": "Keep distinct neighbors", "value": "deduped = [caller, failure]" }
        ],
        "result": "The caller is first."
      }
    },
    {
      "path": "extension/src/stackTour.ts",
      "start_line": 53,
      "end_line": 60,
      "title": "Match workspace frames",
      "note": "Which frames belong to this workspace?",
      "from": "parseStackTrace returned deduped frames starting with the caller.",
      "explain": [
        "The loop calls matchFrame on each frame and collects workspace hits for the tour while counting skipped library or build frames."
      ]
    }
  ]
}
```

## 4. Pre-flight check, playback, and generated tours

- **Check the route before the first visible action.** Verify you can cite the trigger, each
  verified source transition, the final outcome, direct-jump clarity on every middle stop, and all
  line bounds. Then call `start_tour` once with the whole route starting at step 1 (unless resuming).
  SHOW, THEN TALK: give one short orientation sentence on what is on screen and why, then pause.
  Explain intent and data flow in 2–4 spoken sentences (or a one-line takeaway plus short bullets in
  chat) — never read code aloud line by line.
- **Keep generated tours honest.** Generated tours preserve the generator's order and scope (diff
  follows dependency/file order, history follows revisions, data flow uses heuristic stages, stack
  traces start at the earliest retained workspace frame possibly after skipped frames); never infer
  runtime call order from them. Right after starting one, read the returned outline and workspace
  files with `read_code`, then call `tour_step` once with `action` `"annotate"` and 1-based `steps`
  for all grounded entries, checking the returned missing and problems lists. Annotation cannot reorder
  steps or change bounds. For past revisions use returned diff, detail, and commit metadata — never
  pass a historical label as a live `path` to `read_code` — and leave ungrounded historical steps
  with their factual summary until shown. If execution order is wanted, build a manual `start_tour`.
- **Stay in sync.** Before narrating after any pause or manual button/shortcut navigation in Cursor,
  call `tour_step` with `action` `"current"` to resync. While a Dry run is active, use
  `dry_run_step` instead (re-showing a tour step clears playback). Wrap up with a concise 2–3
  sentence recap and offer to export with `export_codetour` or explore a follow-up path.

## 5. Architecture map guidance

- Keep `show_architecture_map` small and on topic: for a change, PR, or single feature, pass
  `include` with only the involved files and `flow` with the card to put on top; use `max_depth` to
  leave logging and DB plumbing out. Tests stay off unless `exclude` is `[]`.
- Use `functions` to choose which functions each card lists and Play tour spotlights, write one plain
  sentence in `notes` for each entry in `without_description` and `functions_without_description`, and
  `highlight` the path in narration order. Play tour shows map prose first and may summarize a
  matching entry in `examples` as a short fallback when no prose is available. Pass `compact`: `true`
  on follow-up map calls.
- No tool edits code, so suggest fixes in chat. If a file is blocked as a secret, never work around
  it.

## 6. Integrated visual requests (Vetted)

- When the user shares a `window_id` and `request_id` from Vetted's integrated pane, check
  `list_windows` for `visualRequestsV1` and call `get_walkthrough_request` with both exact IDs.
- Ground every claim in the returned evidence IDs. Keep unknown intent as unknown and keep answers
  out of hidden predictions.
- Submit the version-1 answer via `submit_walkthrough` using the exact same `window_id` and
  `request_id`. Never fall back to another window or assume a review action ran.
