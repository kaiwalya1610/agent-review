# "Why?" Explanations Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Add a **Why?** action to every pending change. It asks a read-only Cursor SDK agent (Grok 4.7, high effort, fast mode) to explain the change simply, with a made-up worked example. The Markdown answer streams into an inline block under the change.

**Architecture:** There are four small modules under `src/explain/`:
- a pure prompt builder and answer sanitizer
- a Cursor SDK provider (model lookup, one read-only agent per run, streaming, cancel)
- a JSON cache in workspace storage
- a wrapper around the editor's Comments API that draws the inline block

`src/extension.js` wires them to the CodeLens, hover, context menu and sidebar. Copy and paste is the fallback.

**Tech Stack:** Plain JavaScript (CommonJS), `@cursor/sdk` 1.5.2 (loaded only when first needed), VS Code extension API ^1.90 (Comments API), `node:test`.

> **Revised 2026-11-26:** the provider is now the Cursor SDK at the user's request. The checked Claude Code and Antigravity CLI providers are out of this build (see the spec).

**Spec:** `docs/superpowers/specs/2026-11-26-explain-why-design.md` (phase 4). It extends `docs/superpowers/specs/2026-11-25-review-sidebar-design.md`.

## Global Constraints

- Plain JavaScript (CommonJS). The one package is `@cursor/sdk`, pinned exactly at `1.5.2`. `engines.vscode` stays `^1.90.0`. The extension id stays `local.agent-review`.
- The SDK is loaded with `require('@cursor/sdk')` inside a try, only after consent on the first Why?. A failed load means copy and paste, never a failed activation.
- Each run:
  - uses a fresh agent from `Agent.create`, with `mode: 'plan'` and `tools: ['read', 'grep', 'glob', 'ls']`
  - sets `local: { cwd: <tracked root>, sandboxOptions: { enabled: true }, store: new JsonlLocalAgentStore(<workspace storage>/cursor-agents) }`
  - calls `agent.send(prompt, { onDelta })`, then `run.wait()`, then `agent.close()`
- `RunResult.status`:
  - `finished` means the answer is `.result`, and an empty result is a failure (`Cursor returned an empty answer.`)
  - `cancelled` means `Stopped.`
  - `error` means the failure message is `.error.message`
- Model settings default to `Grok 4.7`, effort `high`, fast `true`. They are resolved against `Cursor.models.list()`. A missing model, effort or fast option is an error that lists what exists. There is no silent fallback.
- Running agents are cancelled when the extension is disposed (window close or reload). Dispose also calls `Agent.disposeLocalStores()`.
- Explaining writes nothing into the project. No prompt files, no temp files under the tracked root.
- The model's Markdown is untrusted. Its `MarkdownString` has `isTrusted = false` and `supportHtml = false`, and HTML, images and links are stripped first.
- Thread title when an answer has arrived: `Likely why · inferred by <Agent>`. Pasted answers say `Likely why · pasted from your agent`.
- Limits:
  - prompt: 24,000 characters
  - answer: 12,000 characters
  - context: 30 lines each side by default
  - timeout: 120 s by default
  - cache: 200 entries
  - concurrency: 2 runs at once, 1 per change
- Storage file is `explanations.json` in workspace storage. It is written via temp file and rename, file mode `0o600`, folder mode `0o700`.
- No new Cursor or Antigravity windows are opened by tests or by the implementer.

## Review Focus

1. **Not signed in to Cursor, or the SDK can't load.** Why? offers **Sign in** or **Copy prompt instead**, and never throws. Tests are in Task 2 and Task 5.
2. **The change is decided or rewritten while the agent is still answering.** No thread may appear on stale lines. The answer is still cached under the old change. Test in Task 5.
3. **The answer contains a remote image, raw HTML or a `command:` link**, including in streamed partial text. All are stripped. Tests are in Task 1 and Task 2.
4. **The run errors or hangs, or "Grok 4.7 high fast" isn't offered.** The error thread shows the message. A hung run is cancelled on timeout. A missing model lists what exists. Test in Task 2.
5. **Explaining adds pending changes or files to the project.** It must not. Test in Task 5.

---

### Task 1: Prompt builder and answer sanitizer

**Files:**
- Create: `src/explain/prompt.js`
- Test: `test/explain-prompt.test.js`

**Interfaces:**
- Produces:
  - `buildExplainPrompt(input) -> string`
    - `input` is `{ path: string, symbol: string, lineStart: number, lineEnd: number, kind: 'modified'|'created', oldText: string, newText: string, before: string, after: string, riskLabels: string[], commit: string|null }`.
    - Line numbers are 0-based on input and shown 1-based, as `line N` or `lines N-M`.
  - `contextAround(text: string, lineStart: number, lineEnd: number, n: number) -> { before: string, after: string }`
  - `sanitizeExplanation(md: string) -> string`
  - `explainKey(root: string, rel: string, oldText: string, newText: string) -> string` returns a 40-char sha1 hex of the four values joined by `\0`.
  - `MAX_PROMPT_CHARS = 24000` and `MAX_ANSWER_CHARS = 12000`.

- [ ] **Step 1: Write the failing tests**

```js
test('prompt carries path, 1-based lines, symbol, old and new text, context, risks and the fixed sections', () => {
  const p = buildExplainPrompt({ path: 'src/m.py', symbol: 'add', lineStart: 1, lineEnd: 1, kind: 'modified',
    oldText: '    return a - b\n', newText: '    return a + b\n', before: 'def add(a, b):\n', after: '', riskLabels: ['eval('], commit: null });
  for (const s of ['src/m.py', 'line 2', '`add`', 'return a - b', 'return a + b', 'def add(a, b):', 'eval(',
    '### What changed', '### Likely why', '### Try it with example data', '### Watch out for', 'Unclear from the code', 'Do not modify any file'])
    assert.ok(p.includes(s), s);
});
test('prompt never exceeds MAX_PROMPT_CHARS and says the text was cut', () => {
  const big = 'x'.repeat(40000) + '\n';
  const p = buildExplainPrompt({ path: 'a', symbol: '', lineStart: 0, lineEnd: 0, kind: 'created', oldText: '', newText: big, before: big, after: big, riskLabels: [], commit: null });
  assert.ok(p.length <= MAX_PROMPT_CHARS); assert.match(p, /\[cut\]/);
});
test('contextAround returns up to n lines each side', () => {
  const t = Array.from({ length: 10 }, (_, i) => `L${i}`).join('\n') + '\n';
  assert.deepEqual(contextAround(t, 4, 5, 2), { before: 'L2\nL3\n', after: 'L6\nL7\n' });
  assert.deepEqual(contextAround(t, 0, 0, 3).before, '');
});
test('sanitizeExplanation strips html, images and links outside code, keeps code fences intact', () => {
  const md = 'Hi <img src=x onerror=alert(1)> ![p](https://t.example/p.png) ![q][r] see [docs](https://e.example) and [run](command:workbench.action.terminal.new) [f](file:///etc/passwd)\n   [r]: https://ref.example/q.png\n```html\n<b>keep</b> [a](b)\n```\n';
  const out = sanitizeExplanation(md), prose = out.split('```')[0];
  for (const bad of ['<img', 't.example', 'e.example', 'ref.example', '![', 'command:', 'file://', '](']) assert.ok(!prose.includes(bad), bad);
  assert.match(prose, /see docs and run f/);
  assert.match(out, /```html\n<b>keep<\/b> \[a\]\(b\)\n```/);
});
test('sanitizeExplanation caps length', () => {
  assert.ok(sanitizeExplanation('a'.repeat(20000)).length <= MAX_ANSWER_CHARS + 40);
});
test('explainKey is stable and changes with the text', () => {
  assert.equal(explainKey('/r', 'a', 'x', 'y'), explainKey('/r', 'a', 'x', 'y'));
  assert.notEqual(explainKey('/r', 'a', 'x', 'y'), explainKey('/r', 'a', 'x', 'z'));
  assert.match(explainKey('/r', 'a', '', ''), /^[0-9a-f]{40}$/);
});
```

- [ ] **Step 2: Run them and confirm they fail**

Run: `node --test test/explain-prompt.test.js`
Expected: FAIL with `Cannot find module '../src/explain/prompt'`

- [ ] **Step 3: Implement `src/explain/prompt.js`**

The instruction block is exact copy fixed by the spec. Put it first in the prompt, then the facts, then fenced `before`, `old`, `new` and `after` blocks.

```text
You are helping a person review a code change that a coding agent made. Explain it so a beginner understands.
Do not modify any file. Do not write a plan. You may read other files in this folder if it helps. Answer directly.
Reply in Markdown only, at most 250 words, with exactly these sections:
### What changed
One or two plain sentences.
### Likely why
Bullets. Point to evidence in the code. If the reason cannot be told from the code, write "Unclear from the code".
### Try it with example data
Pick tiny made-up input values and show what the old code and the new code do with them, step by step or as a before/after table.
### Watch out for
Zero to three bullets. Write "Nothing notable" if there is nothing.
No HTML, no images, no links.
```

How the cap is enforced: cut the context blocks first, then `oldText` and `newText`, at line boundaries, writing `[cut]` where text was dropped.

The sanitizer splits on fenced code blocks and only rewrites the parts outside fences:
- remove `<…>` tags
- replace `![alt](url)` and `![alt][ref]` with `alt`
- replace `[text](url)` with `text`
- delete link-reference definition lines matching `/^\s{0,3}\[[^\]]+\]:\s*\S+.*$/gm`
- strip bare `command:` and `file://` URLs
- cap at `MAX_ANSWER_CHARS`, then append `\n\n_[answer cut]_`

- [ ] **Step 4: Run them and confirm they pass**

Run: `node --test test/explain-prompt.test.js`
Expected: PASS (6 tests)

- [ ] **Step 5: Commit**

```bash
git add src/explain/prompt.js test/explain-prompt.test.js
git commit -m "feat(explain): prompt builder and answer sanitizer"
```

---

### Task 2: Cursor SDK provider

**Files:**
- Create: `src/explain/cursor.js`
- Test: `test/explain-cursor.test.js`

**Interfaces:**
- Produces:
  - `DEFAULT_MODEL = { name: 'Grok 4.7', effort: 'high', fast: true }`
  - `READ_TOOLS = ['read', 'grep', 'glob', 'ls']`
  - `resolveModel(catalog: ModelListItem[], wanted: { name, effort, fast }) -> { selection: { id, params }, label: string }`
    - It matches the model on `id`, `displayName` or `aliases`. Names are compared lowercased with everything except `[a-z0-9.]` removed. An exact match beats a prefix match.
    - Params:
      - The effort param is the one whose `id` matches `/effort|reasoning|thinking/i`. Its value must equal `wanted.effort`, compared without case.
      - The fast param has an `id` matching `/fast/i`. When `wanted.fast` is set, its value must be `'true'`.
      - A `variants` entry whose params satisfy both is preferred. Otherwise the params are built from `parameters`.
    - Errors:
      - No such model: `No Cursor model matches "<name>". Available: <displayName list, max 15>.`
      - A missing option: `<displayName> has no <effort "high"|fast mode>. Options: <param ids and values>.`
    - `label` is `<displayName> · <effort> · fast` (fast is left out when it's off).
  - `loadSdk(requireFn = require) -> object|null`: `requireFn('@cursor/sdk')` inside a try.
  - `runCursor(sdk, { prompt, cwd, storeDir, selection, signal, onText }) -> Promise<{ text: string, model: object|undefined }>`
    - It creates the agent with the Global Constraints options.
    - `onDelta` appends `update.text` for `update.type === 'text-delta'` and calls `onText(sanitizeExplanation(sofar))`, at most once every 150 ms, with a final call at the end.
    - `signal` abort calls `run.cancel()`.
    - It always calls `agent.close()`.
    - It maps `RunResult.status` as in Global Constraints.
- Consumes `sanitizeExplanation` from Task 1.

- [ ] **Step 1: Write the failing tests**

They use a fake SDK:
- `Agent.create(opts)` records `opts` and returns `{ send(prompt, o) { … return run }, close() { closed++ } }`.
- `run.wait()` resolves after the fake emits scripted `o.onDelta({ update: { type: 'text-delta', text } })` calls.
- `run.cancel()` resolves the wait with `{ status: 'cancelled' }`.
- `JsonlLocalAgentStore` is a class that records its directory.

```js
const catalog = [
  { id: 'gpt-5', displayName: 'GPT-5' },
  { id: 'grok-4.7', displayName: 'Grok 4.7', aliases: ['grok'], parameters: [
    { id: 'reasoning_effort', values: [{ value: 'low' }, { value: 'high' }] }, { id: 'fast', values: [{ value: 'true' }, { value: 'false' }] }],
    variants: [{ displayName: 'Grok 4.7 High Fast', params: [{ id: 'reasoning_effort', value: 'high' }, { id: 'fast', value: 'true' }] }] },
];
test('resolveModel picks Grok 4.7 high fast from variants', () => {
  const r = resolveModel(catalog, DEFAULT_MODEL);
  assert.deepEqual(r.selection, { id: 'grok-4.7', params: [{ id: 'reasoning_effort', value: 'high' }, { id: 'fast', value: 'true' }] });
  assert.equal(r.label, 'Grok 4.7 · high · fast');
});
test('resolveModel builds params from definitions when no variant matches', () => {
  const c = [{ ...catalog[1], variants: [] }];
  assert.deepEqual(resolveModel(c, DEFAULT_MODEL).selection.params, [{ id: 'reasoning_effort', value: 'high' }, { id: 'fast', value: 'true' }]);
});
test('resolveModel never drops fast or high silently', () => {
  const noFast = [{ id: 'grok-4.7', displayName: 'Grok 4.7', parameters: [{ id: 'effort', values: [{ value: 'high' }] }] }];
  assert.throws(() => resolveModel(noFast, DEFAULT_MODEL), /Grok 4\.7 has no fast mode/);
  assert.throws(() => resolveModel(catalog, { ...DEFAULT_MODEL, effort: 'max' }), /no effort "max"/);
  assert.throws(() => resolveModel(catalog, { ...DEFAULT_MODEL, name: 'Grok 9' }), /No Cursor model matches "Grok 9"\. Available: GPT-5, Grok 4\.7/);
});
test('runCursor creates one read-only plan agent in the project with its store in workspace storage', async () => {
  const sdk = fakeSdk({ deltas: ['### What changed\n', 'It adds.'], result: { status: 'finished', result: '### What changed\nIt adds.', model: { id: 'grok-4.7' } } });
  const out = await runCursor(sdk, { prompt: 'P', cwd: '/proj', storeDir: '/ws/cursor-agents', selection: { id: 'grok-4.7', params: [] }, onText: t => seen.push(t) });
  assert.equal(out.text, '### What changed\nIt adds.');
  const o = sdk.created[0];
  assert.deepEqual(o.tools, ['read', 'grep', 'glob', 'ls']); assert.equal(o.mode, 'plan');
  assert.equal(o.local.cwd, '/proj'); assert.equal(o.local.sandboxOptions.enabled, true); assert.equal(o.local.store.dir, '/ws/cursor-agents');
  assert.equal(sdk.closed, 1); assert.equal(seen.at(-1), '### What changed\nIt adds.');
});
test('streamed partial text is sanitized', async () => {
  const sdk = fakeSdk({ deltas: ['Hi ![x](https://t.example/p.png)'], result: { status: 'finished', result: 'Hi' } });
  const seen = []; await runCursor(sdk, { prompt: 'P', cwd: '/p', storeDir: '/s', selection: {}, onText: t => seen.push(t) });
  assert.ok(seen.every(t => !t.includes('t.example')));
});
test('abort cancels the run and reports Stopped; errors and empty answers fail', async () => {
  const ac = new AbortController(); const sdk = fakeSdk({ hang: true });
  const p = runCursor(sdk, { prompt: 'P', cwd: '/p', storeDir: '/s', selection: {}, signal: ac.signal }); ac.abort();
  await assert.rejects(p, /Stopped/); assert.equal(sdk.cancelled, 1); assert.equal(sdk.closed, 1);
  await assert.rejects(runCursor(fakeSdk({ result: { status: 'error', error: { message: 'Not authenticated' } } }), { prompt: 'P', cwd: '/p', storeDir: '/s', selection: {} }), /Not authenticated/);
  await assert.rejects(runCursor(fakeSdk({ result: { status: 'finished', result: '  ' } }), { prompt: 'P', cwd: '/p', storeDir: '/s', selection: {} }), /empty answer/);
});
test('loadSdk returns null when the package cannot load', () => {
  assert.equal(loadSdk(() => { throw new Error('missing binary'); }), null);
  assert.equal(typeof loadSdk().Agent.create, 'function'); // the real, installed package
});
```

- [ ] **Step 2: Run them and confirm they fail**

Run: `node --test test/explain-cursor.test.js`
Expected: FAIL with `Cannot find module '../src/explain/cursor'`

- [ ] **Step 3: Implement `src/explain/cursor.js`**

Follow the signatures in the Interfaces block. The throttle is a timestamp check plus a trailing flush after `wait()`.

- [ ] **Step 4: Run them and confirm they pass**

Run: `node --test test/explain-cursor.test.js`
Expected: PASS (7 tests)

- [ ] **Step 5: Commit**

```bash
git add src/explain/cursor.js test/explain-cursor.test.js
git commit -m "feat(explain): Cursor SDK provider with Grok model lookup and streaming"
```

---

### Task 3: Explanation cache

**Files:**
- Create: `src/explain/cache.js`
- Test: `test/explain-cache.test.js`

**Interfaces:**
- Produces `class ExplainCache` with:
  - `constructor(file: string)`
  - `load(): Promise<void>`, which tolerates a missing or corrupt file
  - `get(key): { markdown: string, provider: string, time: number } | undefined`
  - `set(key, { markdown, provider }): Promise<void>`
  - `delete(key): Promise<void>`
  - `static MAX = 200`

- [ ] **Step 1: Write the failing tests**

```js
test('cache persists across instances with 0600 and evicts the oldest past 200', async () => {
  const file = path.join(tmp(), 'store', 'explanations.json');
  const c = new ExplainCache(file); await c.load();
  for (let i = 0; i < 201; i++) await c.set(`k${i}`, { markdown: `m${i}`, provider: 'cursor' });
  const d = new ExplainCache(file); await d.load();
  assert.equal(d.get('k0'), undefined); assert.equal(d.get('k200').markdown, 'm200');
  assert.equal(fs.statSync(file).mode & 0o777, 0o600);
});
test('cache survives a corrupt file', async () => {
  const file = path.join(tmp(), 'explanations.json'); fs.writeFileSync(file, '{oops');
  const c = new ExplainCache(file); await c.load(); assert.equal(c.get('x'), undefined);
});
```

- [ ] **Step 2: Run them and confirm they fail**

Run: `node --test test/explain-cache.test.js`
Expected: FAIL with module not found.

- [ ] **Step 3: Implement `src/explain/cache.js`**

Use a `Map` kept in insertion order. Writes are serialised through one promise chain. Write a `.tmp` file, then rename it, as `Tracker.replace` does (`src/tracker.js:207-211`).

- [ ] **Step 4: Run them and confirm they pass**

Run: `node --test test/explain-cache.test.js`
Expected: PASS (2 tests)

- [ ] **Step 5: Commit**

```bash
git add src/explain/cache.js test/explain-cache.test.js
git commit -m "feat(explain): explanation cache in workspace storage"
```

---

### Task 4: Inline Markdown block (Comments API)

**Files:**
- Create: `src/explain/threads.js`
- Test: `test/explain-threads.test.js`

**Interfaces:**
- Produces `class ExplainThreads`:
  - `constructor(vscode)` creates `vscode.comments.createCommentController('agentReview.explain', 'Inline Accept')` only if that function exists.
  - `available: boolean`
  - `show(key, uri, range, { state, title, markdown, author, prompt })`
    - `state` is `'loading'|'ready'|'error'|'pasting'`.
    - It creates the thread or updates it in place.
    - It sets `thread.contextValue = 'agentReview.explain.' + state`, `canReply = false` and `collapsibleState = Expanded`.
    - The comment body is a `MarkdownString` with `isTrusted = false`, `supportHtml = false` and `supportThemeIcons = true`. The comment uses `mode = Preview` and `author: { name: author }`.
  - `meta(threadOrKey) -> { key, uri, range, state, markdown, prompt, abort } | undefined`
  - `setAbort(key, fn)`
  - `close(key)`, which calls `abort` if the thread is loading, then disposes it
  - `retain(keys: Set<string>)`, which closes every thread whose key isn't in the set
  - `dispose()`, which aborts every loading thread's run, then disposes the threads and the controller. Task 5 pushes it into `context.subscriptions`.

- [ ] **Step 1: Write the failing tests**

They run against a small fake `vscode` with:
- `comments.createCommentController`, which returns `{ createCommentThread(uri, range, comments) { return thread }, dispose }`
- `MarkdownString`, which records `value`, `isTrusted` and `supportHtml`
- `CommentMode.Preview` and `CommentThreadCollapsibleState.Expanded`

```js
test('show creates one expanded, reply-less thread and updates it in place', () => {
  const t = new ExplainThreads(fake);
  t.show('k', uri, range, { state: 'loading', title: 'Asking Cursor…', markdown: '_waiting_', author: 'Cursor' });
  t.show('k', uri, range, { state: 'ready', title: 'Likely why · inferred by Cursor', markdown: '### What changed', author: 'Cursor' });
  assert.equal(fake.created.length, 1);
  const th = fake.created[0];
  assert.equal(th.label, 'Likely why · inferred by Cursor'); assert.equal(th.canReply, false);
  assert.equal(th.contextValue, 'agentReview.explain.ready');
  assert.equal(th.comments[0].body.isTrusted, false); assert.equal(th.comments[0].body.supportHtml, false);
});
test('closing a loading thread aborts the run; retain drops stale threads', () => {
  const t = new ExplainThreads(fake); let aborted = 0;
  t.show('a', uri, range, { state: 'loading', title: 'x', markdown: 'x', author: 'x' }); t.setAbort('a', () => aborted++);
  t.show('b', uri, range, { state: 'ready', title: 'x', markdown: 'x', author: 'x' });
  t.close('a'); assert.equal(aborted, 1);
  t.retain(new Set()); assert.equal(t.meta('b'), undefined);
});
test('dispose aborts every run still loading', () => {
  const t = new ExplainThreads(fake); let aborted = 0;
  for (const k of ['a', 'b']) { t.show(k, uri, range, { state: 'loading', title: 'x', markdown: 'x', author: 'x' }); t.setAbort(k, () => aborted++); }
  t.dispose(); assert.equal(aborted, 2);
});
test('without a Comments API it reports unavailable and does nothing', () => {
  const t = new ExplainThreads({}); assert.equal(t.available, false);
  t.show('k', uri, range, { state: 'ready', title: 'x', markdown: 'x', author: 'x' });
});
```

- [ ] **Step 2: Run them and confirm they fail**

Run: `node --test test/explain-threads.test.js`
Expected: FAIL with module not found.

- [ ] **Step 3: Implement `src/explain/threads.js`**

Keep `key -> { thread, meta }` and `thread -> key` maps, so thread-title commands that receive the thread can find its key.

- [ ] **Step 4: Run them and confirm they pass**

Run: `node --test test/explain-threads.test.js`
Expected: PASS (4 tests)

- [ ] **Step 5: Commit**

```bash
git add src/explain/threads.js test/explain-threads.test.js
git commit -m "feat(explain): inline Markdown block via the Comments API"
```

---

### Task 5: Wire up "Why?" in the editor

**Files:**
- Modify: `src/extension.js`
  - imports (lines 4-8)
  - `constructor` (lines 23-83)
  - risk mapping in `doRefresh` (line 313)
  - `lenses` (lines 455-468)
  - `hunkHover` (lines 513-534)
  - extract hunk lookup from `rejectWithNote` (lines 767-788)
  - `activate` commands (lines 1164-1188)
- Modify: `package.json` (commands, settings, `editor/context` and `comments/commentThread/title` menus)
- Test: `test/smoke.test.js`

**Interfaces:**
- Consumes everything from Tasks 1-4, exactly as named there.
- Produces:
  - `Review.targetHunk(uri, key?) -> Promise<{ m, fMeta, hunk, key } | null>`
    - It holds the lookup now inside `rejectWithNote`, which then calls it.
    - `hunk` is the annotated sidebar hunk (`lineStart`, `lineEnd`, `symbol`, `key`, `risks`, `explainKey`).
  - `Review.explainChange(uri?, key?, { regenerate = false } = {}) -> Promise<void>`
  - Commands:
    - `agentReview.explainChange` (title "Explain This Change (Why?)", icon `$(sparkle)`)
    - `agentReview.explainRegenerate` (icon `$(refresh)`)
    - `agentReview.explainCopy` (icon `$(copy)`): copies the answer when ready, otherwise the prompt
    - `agentReview.explainPaste` (icon `$(clippy)`)
    - `agentReview.explainClose` (icon `$(close)`)
    - `agentReview.explainSignIn` (title "Sign in to Cursor for Why?")
    - The command count becomes 29.
  - Settings:

    | Setting | Type | Default |
    |---|---|---|
    | `agentReview.explain.provider` | enum `cursor, clipboard` | `cursor` |
    | `agentReview.explain.model` | string | `"Grok 4.7"` |
    | `agentReview.explain.effort` | string | `"high"` |
    | `agentReview.explain.fast` | boolean | `true` |
    | `agentReview.explain.timeoutSeconds` | number, 10-600 | `120` |
    | `agentReview.explain.contextLines` | number, 0-200 | `30` |

  - `Review.sdkLoader`, which defaults to `() => loadSdk()`. Tests replace it with a fake SDK.
  - `Review.modelChoice`, a cached `resolveModel` result. It is cleared when `agentReview.explain` settings change.
  - Hunk risks in `doRefresh` now include `category`. Each annotated hunk gets `explainKey`.

- [ ] **Step 1: Extend the smoke-test fake and write the failing tests**

Add to the fake `vscode`:
- `comments` (as in Task 4)
- `CommentMode`
- `CommentThreadCollapsibleState`
- `env.appName = 'Cursor'`
- `env.clipboard.readText`
- `window.withProgress = (o, f) => f()`

Pass a fake `workspaceState` (`get`/`update` over a `Map`) in the activate context. Make `getConfiguration().get` read from a `settings` object the test can change. `showInformationMessage` returns `consentReply` for modal calls.

Test helpers:
- `lastThread()` returns `fake.created.at(-1)`.
- `fakeRuns()` is the fake SDK's `created.length`. The fake is Task 2's `fakeSdk`, plus `Cursor.auth.status()` returning `authStatus` and `Cursor.models.list()` returning Task 2's `catalog`. Install it with `r.sdkLoader = () => sdk`.
- `key` is `r.summary.find(f => f.path === 'm.txt').hunks[0].key`.

Place the new block right after the existing `rejectChange` on line 4 and before the deleted-file block, while `m.txt` still has its pending `X0` change.

```js
// commands: 23 -> 29
assert.equal(Object.keys(cmds).length, 29);
// lens and hover entry points
assert.ok(lensTitles.some(x => /^\$\(sparkle\) Why\?/.test(x)));

// clipboard mode: prompt copied, "pasting" thread under the change, nothing sent
settings['explain.provider'] = 'clipboard';
await cmds['agentReview.explainChange'](mUri, key);
assert.match(clip, /### Likely why/); assert.match(clip, /X0/);
assert.equal(lastThread().contextValue, 'agentReview.explain.pasting');

// Cursor mode with a fake SDK: consent once, Grok 4.7 high fast resolved, answer rendered, cached, no project writes
settings['explain.provider'] = 'cursor'; r.sdkLoader = () => sdk; authStatus = { status: 'logged-in' }; consentReply = 'Allow in this workspace';
const filesBefore = fs.readdirSync(root).sort(), pendingBefore = r.summary.length;
await cmds['agentReview.explainChange'](mUri, key);
assert.equal(lastThread().label, 'Likely why · inferred by Cursor (Grok 4.7 · high · fast)');
assert.deepEqual(sdk.created[0].model, { id: 'grok-4.7', params: [{ id: 'reasoning_effort', value: 'high' }, { id: 'fast', value: 'true' }] });
assert.match(lastThread().comments[0].body.value, /### What changed/);
assert.deepEqual(fs.readdirSync(root).sort(), filesBefore); await r.refresh(); assert.equal(r.summary.length, pendingBefore);
consentReply = undefined; await cmds['agentReview.explainChange'](mUri, key); // cached: no second consent, no second run
assert.equal(fakeRuns(), 1);

// a security-flagged hunk asks again each time; declining sends nothing
// (write `api_key = "x"` into m.txt, refresh, explain, showWarningMessage returns undefined) -> fakeRuns() unchanged

// stale: the change is rejected while the fake (delay 300 ms) runs -> no thread on that key, answer cached
// error: fake result { status: 'error', error: { message: 'Not authenticated' } } -> thread state 'error', body contains it
// signed out: authStatus = { status: 'logged-out' }, info reply 'Copy prompt instead' -> clipboard mode, no run
// SDK cannot load: r.sdkLoader = () => null -> clipboard mode with a message, no throw
```

- [ ] **Step 2: Run them and confirm they fail**

Run: `node --test test/smoke.test.js`
Expected: FAIL at `Object.keys(cmds).length` (23 !== 29).

- [ ] **Step 3: Implement `explainChange`**

It runs in this order:
1. `targetHunk`. With no hunk, show `'Put the cursor on a change first'`. A deleted file shows `'Why? works on added or changed lines'`.
2. Look up the cache unless `regenerate`. A hit shows a `ready` thread.
3. If any hunk risk has `category === 'security'`, show a modal warning: `This change may contain a secret (<labels>). Send it to Cursor anyway?`, with the button `Send anyway`.
4. If the provider setting is `clipboard`, go to step 5. Otherwise:
   - Per-workspace consent comes from `workspaceState` key `agentReview.explain.consent.cursor`. The modal text is `Why? sends this change and up to <n> nearby lines of <file> to Cursor (<model setting>). The agent runs read-only in this folder and may read other files to understand the change.` The buttons are `Allow in this workspace` and `Copy prompt instead`; the second goes to step 5.
   - Call `sdkLoader()`. If it returns `null`, show `Cursor SDK could not load. Paste your agent's answer instead.` and go to step 5.
   - Call `Cursor.auth.status()`. If logged out, show an info message `Why? uses Cursor. Sign in first.` with the buttons `Sign in` (runs `explainSignIn`, then stops) and `Copy prompt instead` (step 5).
   - Resolve the model once per settings change: call `resolveModel(await Cursor.models.list(), settings)`. A failure goes to the error thread (step 10).
5. For copy and paste, copy the prompt and show the `pasting` thread with the markdown `Prompt copied. Paste it into your agent's chat, copy the answer, then click **Paste answer** (clipboard icon above).`
6. `explainSignIn` calls `Cursor.auth.login({ openBrowser: url => vscode.env.openExternal(vscode.Uri.parse(url)) })` with a progress notification. On success it shows `Signed in to Cursor`.
7. Dedupe on `inflight` by key. If 2 are already running, show `'Two explanations are already running'`.
8. Show the `loading` thread (`Asking Cursor (<label>)…`). Then call `runCursor` with:
   - `cwd` set to the tracked root
   - `storeDir` set to `<storage>/cursor-agents`
   - an `AbortController` wired to `threads.setAbort` and to the timeout
   - `onText` updating the loading thread's body as it streams
9. On success, call `sanitizeExplanation` and `cache.set`. Then call `targetHunk` again: if a pending hunk still has the same `explainKey`, show `ready` at its current lines; otherwise show the status message `'That change was decided before the answer arrived. The answer is saved.'`.
10. On failure, show the `error` thread: `**No answer.** <message>` plus `Use Regenerate to try again, or Copy to get the prompt for another agent.`.

Also:
- Call `threads.retain` with the set of current pending `explainKey`s at the end of `doRefresh`.
- Add the `$(sparkle) Why?` lens after Note.
- Add `[$(sparkle) Why?](command:agentReview.explainChange?…)` to the hover and to its `enabledCommands`.
- Add the `editor/context` entry `agentReview.explainChange` (`when: agentReview.active`, group `1_agentReview@4`).
- Add `comments/commentThread/title` entries, each with `when: commentController == agentReview.explain`, mapped to `commentThread` context values:
  - Regenerate: `ready`, `error`
  - Copy: all states
  - Paste answer: `pasting`, `error`
  - Close: all states
- When `threads.available` is false, open the answer as an untitled Markdown document to the side instead.
- The `ready` title is `Likely why · inferred by Cursor (<label>)`.
- Extension dispose cancels all in-flight runs, then calls `sdk.Agent.disposeLocalStores()` if the SDK was loaded.

- [ ] **Step 4: Run all tests and confirm they pass**

Run: `npm test`
Expected: all pass (63 existing + new).

- [ ] **Step 5: Commit**

```bash
git add src/extension.js package.json test/smoke.test.js
git commit -m "feat(explain): Why? on every change, rendered inline, with consent and fallbacks"
```

---

### Task 6: Paste answer (copy and paste mode)

**Files:**
- Modify: `src/extension.js` (`explainPaste` handler)
- Test: `test/smoke.test.js`

**Interfaces:**
- Consumes `ExplainThreads.meta`, `ExplainCache.set` and `sanitizeExplanation`.
- Produces `Review.explainPaste(thread) -> Promise<void>`.

- [ ] **Step 1: Write the failing test**

```js
clip = '### What changed\nIt flips X4.\n<img src=https://t.example/x>';
await cmds['agentReview.explainPaste'](lastThread());
assert.equal(lastThread().label, 'Likely why · pasted from your agent');
assert.doesNotMatch(lastThread().comments[0].body.value, /<img/);
clip = lastPrompt; await cmds['agentReview.explainPaste'](lastThread()); // clipboard still holds our prompt
// -> status message 'Copy your agent's answer first', thread unchanged
```

- [ ] **Step 2: Run it and confirm it fails**

Run: `node --test test/smoke.test.js`
Expected: FAIL. The label is still the pasting text.

- [ ] **Step 3: Implement `explainPaste`**

1. Read the clipboard. If it's empty or equals `meta.prompt`, show the status message and stop.
2. Sanitize the text, cache it with provider `'pasted'`, and show it as `ready`.

- [ ] **Step 4: Run it and confirm it passes**

Run: `npm test`
Expected: all pass.

- [ ] **Step 5: Commit**

```bash
git add src/extension.js test/smoke.test.js
git commit -m "feat(explain): paste an agent's answer into the inline block"
```

---

### Task 7: Sidebar "Why" button

**Files:**
- Modify: `src/sidebar.js`
  - hunk row buttons (lines 259-264)
  - key handler (around line 570)
  - shortcut help (around line 384)
- Modify: `src/extension.js`
  - `state()` hunk mapping (lines 1056-1065): add `explained: boolean`
  - `act()`: add case `'explainHunk'`
- Test: `test/sidebar.test.js`, `test/smoke.test.js`

**Interfaces:**
- Consumes `Review.explainChange`.
- Produces the sidebar message `{ type: 'explainHunk', id, index }`, which opens the file at the hunk and then calls `explainChange(f.uri, h.key)`.

- [ ] **Step 1: Write the failing tests**

```js
// sidebar.test.js: rendered client contains the Why button and the w shortcut
assert.match(String(client), /'explainHunk'/); assert.match(String(client), /case 'w'/);
// smoke.test.js
await r.act({ type: 'explainHunk', id: r.summary.find(f => f.path === 'm.txt').id, index: 0 });
assert.equal(lastThread().contextValue, 'agentReview.explain.ready'); // cached from Task 5
assert.equal(r.state().groups[0].files.find(f => f.path === 'm.txt').hunks[0].explained, true);
await r.act({ type: 'explainHunk', id: 'made up', index: 0 }); // ignored
```

- [ ] **Step 2: Run them and confirm they fail**

Run: `node --test test/sidebar.test.js test/smoke.test.js`
Expected: FAIL.

- [ ] **Step 3: Implement the button**

1. Add `btn('Why', 'act small', 'explainHunk', f.id, 'Ask an agent why this change was made', { index: h.index })` after Note.
2. Mark explained hunks with a `✦` in `topLine`, set as text, not HTML.
3. Make key `w` post `{ type: 'explainHunk', id: cur.id, index: 0 }`.
4. Add `['w', 'Why? (explain first change)']` to the help.

- [ ] **Step 4: Run all tests and confirm they pass**

Run: `npm test`
Expected: all pass.

- [ ] **Step 5: Commit**

```bash
git add src/sidebar.js src/extension.js test/sidebar.test.js test/smoke.test.js
git commit -m "feat(explain): Why button and w shortcut in the review sidebar"
```

---

### Task 8: Docs, version and package

**Files:**
- Modify:
  - `README.md` (new highlight and a "Why? explanations" section)
  - `docs/superpowers/specs/2026-11-25-review-sidebar-design.md` (the "Must not happen" privacy line points to the phase 4 rule change)
  - `package.json` (`version` to `0.6.0`; `package` script to `npx --yes @vscode/vsce package --target darwin-arm64`)
  - `.vscodeignore` (stop excluding `node_modules/**`; keep excluding `node_modules/.package-lock.json` and other dev-only files)

- [ ] **Step 1: Write the README section**

It covers:
- the entry points
- the agent used: the Cursor SDK with Grok 4.7, high effort, fast mode, plus the settings
- signing in (**Sign in to Cursor for Why?**)
- that the answer is inferred, not the agent's recorded reason
- what is sent and when consent is asked
- copy and paste mode
- this build runs on macOS arm64 only; other platforms and SSH remotes need their own `--target` build

- [ ] **Step 2: Run the tests and package**

Run: `npm test && npm run package`
Expected: all tests pass, and `agent-review-darwin-arm64-0.6.0.vsix` is written and contains `node_modules/@cursor/sdk` and `node_modules/@cursor/sdk-darwin-arm64` (check with `unzip -l`).

- [ ] **Step 3: Commit**

```bash
git add README.md docs/superpowers/specs/2026-11-25-review-sidebar-design.md package.json .vscodeignore
git commit -m "docs: Why? explanations, privacy rule change, 0.6.0"
```

- [ ] **Step 4: Manual check by the user, in their own windows**

The implementer must not open editor windows. Ask the user to install `agent-review-0.6.0.vsix` in Cursor and in Antigravity, make an agent edit in a throwaway file, and click **Why?** in the inline diff. It passes when:
- the consent names Cursor and the model once
- the title shows `Grok 4.7 · high · fast`
- "Asking …" appears under the change
- a rendered answer with the four sections replaces it
- Close, Regenerate, Copy and Paste answer work
- the review list gains no new files

---

### Task 9: dropped

Asking the Claude Code session that made the change is out of this build, because the provider is now the Cursor SDK. It can come back with the CLI providers later.
