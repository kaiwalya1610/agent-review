# Story walkthroughs

Status: approved in conversation on 2026-12-30 ("It should live in Vetted"), with the direction below.

## Intent

A walkthrough should feel like a good teacher with a notebook, not a voice reading a text box. It starts with the
situation, follows one concrete example, draws what it is talking about, and lets the reader stop anywhere to poke at the
page, scribble on it, or ask something. The story comes first. Code appears when the story needs it.

It must also tell stories that are not diffs. The driving case: a backtest whose code barely changed and whose results
changed a lot. There the subject is the two result files, and the diff is one clue.

## Goals

- No fixed set of blocks. The writer decides how many pages there are and what each page is.
- Every page is a free canvas: any HTML, SVG, CSS and script, with a hand-drawn toolkit within reach.
- Voice and drawing move together. Next never waits for speech when the reader keeps a normal pace.
- Stop, resume, scrub, step back, jump to any moment, play with the page, draw on it, circle something and ask.
- Numbers on a page come from the reader's files, not from the model's memory.

## Not goals

- Replacing the editor tour. It stays as the "Code tour" choice.
- Exporting or sharing stories.
- Running the reader's code or backtest.

## What would make it a failure

- Pages that look the same every time.
- Narration that reads the page aloud.
- A page that breaks and leaves the reader with nothing.

## Approaches

| | What it is | Trade-off |
|---|---|---|
| Typed blocks | The model fills in flowchart, chart and code blocks | Safe and predictable. Always looks like the same six blocks, which is the thing to avoid |
| One big document | One call writes the whole story and all pages | Coherent, but minutes of waiting before the first word and all of it wasted if the reader leaves |
| **Writer and artist (picked)** | One call writes the script. Each page is then drawn by its own call, ahead of the reader | More calls. The story stays coherent because every artist call gets the whole script and the art direction |

## How it works

1. **Evidence.** The change or selection, the lines around it, files the model picks in Whole project scope, and any
   results the reader attaches. Result files are profiled on this machine: column ranges, the first row where two runs
   part ways, the biggest gap, rows only one run has. The model sees the profile and a sample.
2. **Writer.** Returns a script: a title, an art direction, and pages. Each page has beats. A beat is one thing to say,
   and may stop the story to let the reader try something. Nothing else about the shape is fixed. The script is read as it
   arrives: once the first page's plan is complete, its drawing starts, while the later pages are still being written.
   Only Claude Code streams its reply, so with other providers page 1 starts after the whole script.
3. **Artist.** Gets the script, one page's brief and that page's evidence. Returns an HTML fragment.
4. **Window.** Three pages ahead of the reader are drawn and two are voiced. A page can take over a minute to draw and a
   clip takes seconds, so the two windows differ. The next page is already mounted, hidden, so Next is a swap.
5. **Asking.** A question adds a page right where the reader stopped. After it, the story picks up where it was.

## The page sandbox

Model-written script runs, so the page gets nothing to steal and nowhere to send it:

- `iframe sandbox="allow-scripts"` with no same-origin: no access to the notebook around it or the editor API.
- Two content policies apply at once. The one inherited from the notebook allows no connect, frames or forms, and images
  only from `data:` and `blob:`. Its nonce would still let a page script `import()` from anywhere, so each page adds a
  second policy with no source a URL could match.
- Content policies do not cover WebRTC, so the kit removes it before page script runs. A nested frame would bring a fresh
  copy, so tags that make one are refused, and a Trusted Types policy applies the same rule to any markup a page writes.
- It can send a few fixed messages to the notebook. Each is checked. None can carry a path: code is named by evidence ID
  and the host resolves it. The notebook takes host messages only from outside itself, so a page cannot pose as the host.

A page that throws or draws nothing is redrawn once with the error in hand. If that fails too, a plain page shows the
words and the real code. The story never stops on a broken page.

## Voice

- The same voice, speed and OpenRouter key as the code tour (`agentReview.voice.*`), made ahead as clips and played by the
  notebook.
- On this machine by default. OpenRouter is opt-in: it gets the spoken words, which describe the reader's code. The
  choice says so. If it fails, the local voice takes over, then the browser's own speech, then a silent track that keeps
  the same pace.

## Pins in the real file

The board shows the code and explains it. On the same beat the page reports which real lines are on show, and the host
highlights them in the file, with a pin in the margin and a comment block that holds what was said. The board is not
resized for it: the file opens, beside the story, only when the reader presses the pin button or `F`, which also pauses.
Once open it follows the story without taking the keyboard. A pin moves with its code and is dropped when the code changed.

## Saved stories

A story saves itself as it goes, per project, in the extension's storage on this machine: script, drawn pages, questions,
pins, the place reached, and speech paid for at OpenRouter. The computer's own voice is made again. Opening one needs no
AI request for pages already drawn. Known secrets are removed before code or rows enter a page, so they are not saved.

## Look

An engineer's notebook. Cool white paper with a faint dot grid, blue-black ink, one highlighter, red and green pencil
used only for before/after and wrong/right. Shantell Sans for handwriting, the editor's own font for code. In a dark
theme the paper turns to slate and the ink to chalk. The one flourish is the timeline: a pencil line that gets inked as
the story moves along it.

## Left to the builder

File layout, message names, prompt wording, and limits.
