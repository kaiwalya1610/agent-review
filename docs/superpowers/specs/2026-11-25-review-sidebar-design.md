# Inline Accept: phases 1 and 2

Status: built as 0.3.0, after "also ensure it runs on every change by any agent, easy and seamless". Not yet
tried in Cursor.

## Why

Agents should work at full speed. Afterwards you should see what changed and what is risky, and decide
on each change quickly, without leaving the code. Today the changes are hard to find: the counter and
the collapsed list were both missed in the first trial.

## Goals

- Pending changes are obvious as soon as an agent makes them.
- Deciding on a run of changes needs no hunting: after each decision the next change is on screen.
- Reject and undo can be trusted, including after a reload.

## Not in these phases

Cursor Walkthrough (phase 3), agent reasons, reject with note (phase 4), auto-accept rules, AI scoring.

## Must not happen

- Nothing is accepted without your click, except files you chose to ignore.
- No file outside the project is written. No file contents leave this machine. (Phase 4 makes one exception, for Why? explanations: see `2026-11-26-explain-why-design.md`.)
- No new Cursor windows are opened for testing.

## Approaches

1. Native diff and the existing list. Least work, but this is what was missed.
2. Native diff plus a review sidebar. Chosen. Keeps real editing and adds progress, grouping and flags.
3. Custom review page. Looks best, but loses normal editing, search and shortcuts.

## Phase 1: make it solid

- Run 0.2.0 in vola-bank-analytics. Check the message, icons, reject, undo and an Antigravity edit, using
  one throwaway file. You click, I check the recorded result.
- Ignore a file: right-click it in the review list. The choice is kept in Cursor's storage, not in your
  project. Ignored files can be shown and un-ignored. While ignored, their changes are recorded as
  accepted, so un-ignoring does not bring up old ones.

## Phase 2: better UI

- **Review sidebar.** Its own icon in the side bar with a count. Shows progress ("4 of 9 decided"), files
  grouped by when the agent wrote them, lines added and removed, and a flag on files to check. Each file
  has accept and reject. Accept all, reject all and undo sit at the top. Empty state: "No agent changes".
- **Groups.** A gap of more than 2 minutes between writes starts a new group. A file sits in the group of
  its latest write. Times survive a reload.
- **Check-this flags.** A file is flagged when its added lines match the pattern list already in Cursor
  Walkthrough (secrets, shell or eval, destructive SQL, debug leftovers, TODO). The flag shows which word
  matched. It is a hint and never blocks anything.
- **Next change.** After each decision the next change is shown, in this file and then the next file. The
  last one ends with "All changes reviewed". A setting turns this off.
- **Undo after a reload.** The last 50 decisions, up to 5 MB, are kept next to the accepted copies with
  the same privacy rules. Undo still refuses a file that has changed since.
- **File badges.** Files with pending changes get a small mark in the Explorer.
- **Hide unchanged code.** A button in the sidebar switches Cursor's own setting. It affects every Cursor
  diff, so it is never switched on for you.
- **One view of all changed files.** Tried first as a button that opens Cursor's multi-file diff. Kept
  only if Accept and Reject show up there.

## Every change, any agent (added)

- Git worktrees of an open project and repositories inside it are followed. A worktree made after tracking
  began is compared with the commit it started from, so early edits and commits are not missed.
- A change that cannot be reviewed is named in the sidebar instead of being skipped silently.
- A file is "new" only if it was made after tracking began. Anything else is never deleted by Reject. This
  fixes a fault in 0.1.0 and 0.2.0, where Reject could delete a file that was already there.
- Cursor's own agent keeps its own review. SSH projects need the extension on that machine.

## Constraints

- The sidebar is a webview with a strict content policy: no network, no outside scripts. File names are
  set as text, never as HTML. It can only send a fixed list of actions for files the extension already
  lists as pending.
- It uses Cursor's theme colours, works by keyboard, and does not rely on colour alone.
- Plain JavaScript and no packages, as now. The name stays Inline Accept; the id stays local.agent-review
  so the accepted copies are kept.
- Tracks every local project that is opened, as chosen on 2026-11-25. `agentReview.onlyFolders` limits it.

## Left to the builder

Layout details, wording and file structure inside `src/`.

## Done when

- The unit tests pass, including new ones for groups, flags, ignore and undo after a reload.
- You have accepted, rejected and undone a change in your own window from the sidebar, and the recorded
  copies match the files.
