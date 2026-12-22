import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import type { CallToolResult, ToolAnnotations } from '@modelcontextprotocol/sdk/types.js';
import { z } from 'zod';
import { BridgeError, callBridge, callBridgeExact, getPreference, listBridges, setPreference } from './bridgeClient.js';
import { SERVER_INSTRUCTIONS, walkthroughPrompt } from './instructions.js';

export const SERVER_NAME = 'cursor-walkthrough';
export const SERVER_VERSION = '0.2.0';

/**
 * Navigation never edits code. readOnlyHint matters: ChatGPT treats tools without it as write
 * actions and asks for confirmation on every call, which breaks a voice walkthrough.
 */
const READ: ToolAnnotations = { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false };
const WRITE_FILE: ToolAnnotations = { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false };

const path = z.string().describe('Workspace-relative file path, e.g. "src/server/app.ts".');
const line = z.number().int().min(1);
const style = z
  .enum(['focus', 'related', 'warning'])
  .optional()
  .describe('focus = what you are explaining (default), related = supporting code, warning = bug or risk.');
const noteDescription = 'The question this step answers, max ~8 words: "Who checks the password?". Title of the panel, and the "Up next" teaser on the step before.';
const note = z.string().max(120).optional().describe(noteDescription);
const from = z
  .string()
  .max(200)
  .optional()
  .describe('On step 1, name the trigger and input. Later, name the caller or earlier setup and the value or condition that reached these lines.');
const ask = z
  .string()
  .max(200)
  .optional()
  .describe(
    'A question the user answers before the explanation is shown; Next reveals it. Use on at most two surprising steps per tour. Needs explain or example on the same step; keep the answer out of note, title, scenario, from, ask, and say.',
  );
const explain = z
  .array(z.string().max(300))
  .max(8)
  .optional()
  .describe(
    'The short explanation above the code. Send one or two brief sentences even when values change. Say what these lines do and who uses the result.',
  );
const example = z
  .object({
    say: z.string().max(300).optional().describe('The starting values, written as code: "account.balance = 100, amount = 50".'),
    rows: z
      .array(
        z.object({
          line: line.describe('A line inside the highlighted range, from code you have already read.'),
          what: z.string().max(200).optional().describe('What that line does, in plain words: "add the deposit".'),
          value: z.string().max(200).optional().describe('The value right after it runs: "balance = 150".'),
        }),
      )
      .max(8)
      .describe('Up to 8 rows, one per line where a value changes, in execution order. For a loop, show the first two rounds.'),
    result: z.string().max(300).optional().describe('What comes out at the end: "150, then the lock is let go."'),
  })
  .optional()
  .describe(
    'Optional starting values and up to eight ordered rows. The editor prefers explain. Tour Dry run can replay the rows when no dry_run is supplied.',
  );

const dryRun = z
  .object({
    inputs: z.unknown().describe('The dummy input for this step, e.g. {"cart": {"items": [{"price": 20, "qty": 2}]}}.'),
    steps: z
      .array(
        z.object({
          line: line.describe('Line executed (1-based, inside this step\'s range, from code you have read).'),
          values: z.record(z.string(), z.unknown()).optional().describe('Variables after this line runs.'),
          note: z.string().max(160).optional(),
        }),
      )
      .min(1)
      .max(60),
    output: z.unknown().optional(),
  })
  .describe('A prepared dry run (same shape as show_dry_run) that the user plays with the Dry run button under the code.');

/** Render a bridge result: metadata as compact JSON, numbered code as a fenced block the model can quote. */
function format(result: unknown, headline?: string): CallToolResult {
  const parts: string[] = [];
  if (headline) parts.push(headline);
  if (result && typeof result === 'object' && !Array.isArray(result)) {
    const { code, diff, ...rest } = result as Record<string, unknown>;
    const meta = Object.fromEntries(Object.entries(rest).filter(([, v]) => v !== undefined && v !== null));
    if (Object.keys(meta).length) parts.push(JSON.stringify(meta, null, 1));
    if (typeof code === 'string') parts.push('```\n' + code + '\n```');
    if (typeof diff === 'string') parts.push('```diff\n' + diff + '\n```');
  } else {
    parts.push(JSON.stringify(result, null, 1));
  }
  return { content: [{ type: 'text', text: parts.join('\n\n') }] };
}

function fail(e: unknown): CallToolResult {
  const msg = e instanceof BridgeError ? e.message : `Unexpected error: ${(e as Error).message}`;
  return { isError: true, content: [{ type: 'text', text: msg }] };
}

function bridged(method: string, headline?: (r: Record<string, unknown>) => string, timeoutMs?: number) {
  return async (args: Record<string, unknown>): Promise<CallToolResult> => {
    try {
      const r = (await callBridge(method, args, timeoutMs)) as Record<string, unknown>;
      return format(r, headline?.(r));
    } catch (e) {
      return fail(e);
    }
  };
}

/** Tours that scan the repo or run git get longer than the default 30s. */
const SLOW = 150_000;

const hiddenAnswer = ' The question is on screen and the answer is hidden: ask it, stop, and call tour_step next to reveal.';

const tourHeadline = (r: Record<string, unknown>) =>
  `Tour "${r.tour}" started — step ${r.step}/${r.total} is on screen${r.view === 'diff' ? ' as a side-by-side diff' : ''}.${r.answer === 'hidden' ? hiddenAnswer : ''}`;

const shownHeadline = (r: Record<string, unknown>) =>
  `Now showing ${r.path} lines ${r.start_line}-${r.end_line} (of ${r.total_lines}) highlighted in Cursor.`;

export function createServer(): McpServer {
  const server = new McpServer({ name: SERVER_NAME, version: SERVER_VERSION }, { instructions: SERVER_INSTRUCTIONS });

  // ---- connection -------------------------------------------------------------------------

  server.registerTool(
    'ide_status',
    {
      title: 'IDE status',
      description: 'Which Cursor window/project is connected, the active file, visible lines, cursor and tour state. Call this first.',
      annotations: READ,
    },
    async () => {
      try {
        const r = (await callBridge('status')) as Record<string, unknown>;
        return format({ ...r, pinned_window: getPreference() ?? 'auto (most recently focused)', open_windows: listBridges().length });
      } catch (e) {
        return fail(e);
      }
    },
  );

  server.registerTool(
    'list_windows',
    { title: 'List Cursor windows', description: 'List open Cursor windows that have the walkthrough bridge running.', annotations: READ },
    async () =>
      format({
        pinned: getPreference() ?? 'auto',
        windows: listBridges().map((b, i) => ({
          pid: b.pid,
          window_id: b.windowId ?? null,
          protocol_version: b.protocolVersion ?? 0,
          capabilities: b.capabilities ?? [],
          app: b.app,
          workspace: b.workspaceFolders,
          most_recently_focused: i === 0,
        })),
      }),
  );

  server.registerTool(
    'use_window',
    {
      title: 'Choose Cursor window',
      description: 'Pin the walkthrough to one Cursor window by project folder name/path or pid. Use "auto" to follow the focused window.',
      inputSchema: { workspace: z.string().describe('Folder name, path fragment, pid, or "auto".') },
      annotations: READ,
    },
    async ({ workspace }) => {
      setPreference(workspace.trim().toLowerCase() === 'auto' ? undefined : workspace.trim());
      try {
        const r = (await callBridge('status')) as Record<string, unknown>;
        return format({ pinned: getPreference() ?? 'auto', now_connected_to: r.workspace_folders });
      } catch (e) {
        setPreference(undefined);
        return fail(e);
      }
    },
  );

  // ---- read-only exploration (does not move the editor) -----------------------------------

  server.registerTool(
    'list_files',
    {
      title: 'List files',
      description: 'List workspace files matching a glob (build/vendor folders excluded). Does not change the editor.',
      inputSchema: {
        glob: z.string().optional().describe('Glob such as "src/**/*.ts" or "**/*.py". Default: all files.'),
        limit: z.number().int().min(1).max(1000).optional(),
      },
      annotations: READ,
    },
    bridged('listFiles'),
  );

  server.registerTool(
    'search_code',
    {
      title: 'Search code',
      description: 'Text or regex search across the workspace. Returns path:line matches. Does not change the editor.',
      inputSchema: {
        query: z.string().min(1),
        regex: z.boolean().optional(),
        case_sensitive: z.boolean().optional(),
        glob: z.string().optional().describe('Limit to files matching this glob.'),
        limit: z.number().int().min(1).max(300).optional(),
      },
      annotations: READ,
    },
    bridged('searchCode'),
  );

  server.registerTool(
    'read_code',
    {
      title: 'Read code',
      description: 'Read numbered source lines (includes unsaved edits). For planning; does NOT move or highlight the editor.',
      inputSchema: { path, start_line: line.optional(), end_line: line.optional() },
      annotations: READ,
    },
    bridged('readCode'),
  );

  server.registerTool(
    'list_symbols',
    {
      title: 'List symbols',
      description: 'Outline of a file: classes, functions, methods with their line ranges.',
      inputSchema: { path },
      annotations: READ,
    },
    bridged('listSymbols'),
  );

  // ---- on-screen navigation ----------------------------------------------------------------

  server.registerTool(
    'show_lines',
    {
      title: 'Show & highlight lines',
      description:
        'Open the file in Cursor, scroll the range into view, spotlight it with a short explanation above the code (no tour bar), and return numbered code. Put prior setup and downstream use in explain. Call this BEFORE explaining those lines.',
      inputSchema: {
        path,
        start_line: line,
        end_line: line.optional().describe('Defaults to start_line.'),
        note,
        explain,
        example,
        style,
        keep_previous: z.boolean().optional().describe('Keep earlier highlights instead of replacing them.'),
        select: z.boolean().optional().describe('Also select the range (moves the cursor).'),
      },
      annotations: READ,
    },
    bridged('showLines', shownHeadline),
  );

  server.registerTool(
    'show_symbol',
    {
      title: 'Show function/class',
      description:
        'Find a function, method or class by name (e.g. "parseConfig" or "UserService.save"), open it in Cursor, spotlight its whole body and return the code. Best for short definitions or explicit navigation; prefer show_lines or start_tour for long functions.',
      inputSchema: {
        name: z.string().min(1),
        path: path.optional().describe('Restrict the search to this file.'),
        note,
        explain,
        example,
        style,
        keep_previous: z.boolean().optional(),
      },
      annotations: READ,
    },
    bridged('showSymbol', shownHeadline),
  );

  server.registerTool(
    'open_file',
    {
      title: 'Open file',
      description: 'Open a file in Cursor at a line (centered) without highlighting.',
      inputSchema: { path, line: line.optional() },
      annotations: READ,
    },
    bridged('openFile', (r) => `Opened ${r.path} at line ${r.line}.`),
  );

  server.registerTool(
    'clear_highlights',
    {
      title: 'Clear highlights',
      description: 'Remove walkthrough highlights from one file or all files.',
      inputSchema: { path: path.optional() },
      annotations: READ,
    },
    bridged('clearHighlights'),
  );

  server.registerTool(
    'find_references',
    {
      title: 'Find references',
      description:
        'Where is a symbol used/called? Give "symbol" alone (it is located first), or "path"+"line" (+ optional "column" or "symbol" on that line).',
      inputSchema: {
        symbol: z.string().optional(),
        path: path.optional(),
        line: line.optional(),
        column: line.optional(),
        limit: z.number().int().min(1).max(300).optional(),
      },
      annotations: READ,
    },
    bridged('findReferences'),
  );

  server.registerTool(
    'go_to_definition',
    {
      title: 'Go to definition',
      description:
        'Resolve what a call/identifier refers to via the language server and (by default) show it highlighted. Give "path"+"line"+"symbol" (and optional "column") for the usage site, or just "symbol". Set show: false to verify call edges silently while planning.',
      inputSchema: {
        symbol: z.string().optional(),
        path: path.optional(),
        line: line.optional(),
        column: line.optional(),
        show: z.boolean().optional().describe('Open and highlight the definition (default true).'),
        note,
        explain,
        example,
      },
      annotations: READ,
    },
    bridged('goToDefinition'),
  );

  server.registerTool(
    'get_user_focus',
    {
      title: "What the user is looking at",
      description:
        'The code the user has selected in Cursor, or (if nothing is selected) the lines around their cursor, plus the enclosing symbol (function/class/method) for both selections and cursors. Use for "explain this".',
      annotations: READ,
    },
    bridged('getUserFocus'),
  );

  // ---- tours -------------------------------------------------------------------------------

  server.registerTool(
    'start_tour',
    {
      title: 'Start guided tour',
      description:
        'Start a multi-step walkthrough along a verified path. Each step uses explicit path + start_line/end_line (aim for 3-10 lines) or a symbol name. Shows step 1 immediately and returns its code. Under each step\'s code Cursor shows Previous / Next / Dry run / End buttons (Dry run when the step has dry_run or example rows), so give every step its note, from, and explain (plus optional dry_run or example) up front: the user can click through without you. Advance with tour_step.',
      inputSchema: {
        title: z.string().min(1),
        scenario: z.string().max(200).optional().describe('The one spoiler-free case this tour follows, shown under every step: "Ana buys 2 mugs with code SAVE10". Reuse its values across steps.'),
        steps: z
          .array(
            z.object({
              path: path.optional(),
              symbol: z.string().optional().describe('Function/class name; used if start_line is omitted.'),
              start_line: line.optional(),
              end_line: line.optional(),
              title: z.string().optional().describe('Step title shown in the status bar.'),
              note: z.string().optional().describe(noteDescription),
              from,
              ask,
              explain,
              example,
              dry_run: dryRun
                .optional()
                .describe(
                  'A prepared dry run (same shape as show_dry_run) that the user plays with the Dry run button under the code, without asking you. Fill it for steps where values change; without it the button replays the step\'s example rows.',
                ),
            }),
          )
          .min(1)
          .max(60),
        start_at: line.optional().describe('1-based step to start from (default 1).'),
      },
      annotations: READ,
    },
    bridged('startTour', tourHeadline),
  );

  server.registerTool(
    'tour_step',
    {
      title: 'Tour navigation',
      description:
        'Move through the running tour: next, prev, goto (with index), current (resync after manual navigation; re-showing clears active dry run), annotate (fill from / ask / explain / example / dry_run for many steps at once without changing order or ranges; the editor stays put), or stop.',
      inputSchema: {
        action: z.enum(['next', 'prev', 'goto', 'current', 'annotate', 'stop']).default('next'),
        index: line.optional().describe('1-based step number for goto.'),
        steps: z
          .array(
            z.object({
              step: line.describe('1-based step number from the outline.'),
              from,
              ask,
              explain,
              example,
              dry_run: dryRun.optional(),
            }),
          )
          .max(60)
          .optional()
          .describe(
            'With action "annotate": 1-based step entries filling from, ask, explain, example, or dry_run for grounded steps without changing order or ranges or moving the editor. Use it right after start_diff_tour / start_history_tour / start_stacktrace_tour / start_dataflow_tour so every step already has its panel and Dry run when the user clicks Next.',
          ),
        dry_run: dryRun.optional().describe('A prepared dry run for the step this call shows (the Dry run button under the code plays it).'),
        explain: explain.describe(
          'Short explanation (1-2 brief sentences) for the step this call shows, in the panel above its code. For generated tours, read the step first, then call tour_step with action "annotate" or "current" and this explanation.',
        ),
        example: example.describe(
          'Optional starting values and up to eight ordered rows for the step this call shows. The editor prefers explain; Dry run can replay these rows when no dry_run is supplied.',
        ),
      },
      annotations: READ,
    },
    bridged('tourStep', (r) => r.step
      ? r.answer === 'revealed'
        ? `Step ${r.step}/${r.total}: the answer is now on screen.`
        : `Step ${r.step}/${r.total}${r.is_last ? ' (last)' : ''} is on screen.${r.answer === 'hidden' ? hiddenAnswer : ''}`
      : ''),
  );

  server.registerTool(
    'export_codetour',
    {
      title: 'Save tour as CodeTour',
      description: 'Write the current tour to .tours/<title>.tour (CodeTour extension format) so it can be replayed or committed.',
      inputSchema: { title: z.string().optional() },
      annotations: WRITE_FILE,
    },
    bridged('exportCodeTour'),
  );

  // ---- generated tours ---------------------------------------------------------------------

  server.registerTool(
    'start_diff_tour',
    {
      title: 'Tour a diff / PR',
      description:
        'Walk through code changes in Cursor\'s side-by-side diff view, one changed region per step, ordered so a file comes after the changed files it imports (tests and docs last). Added lines are marked; risky-looking ones (secrets, eval/shell, destructive SQL, debug leftovers, TODOs) are flagged. Default: on a feature branch, the whole branch vs the default branch from the merge-base (PR view, includes uncommitted work); on the default branch, uncommitted changes, else the last commit. Advance with tour_step.',
      inputSchema: {
        base: z
          .string()
          .optional()
          .describe('"uncommitted", or a branch/tag/commit to compare the working tree against, e.g. "main", "origin/main", "HEAD~3", "v1.2.0".'),
        direct: z.boolean().optional().describe('Compare against base itself instead of the merge-base with HEAD.'),
        path_prefix: z.string().optional().describe('Only changes under this folder, e.g. "src/billing".'),
        order: z.enum(['flow', 'files']).optional().describe('flow (default) = dependencies first; files = alphabetical.'),
        max_steps: z.number().int().min(1).max(60).optional(),
      },
      annotations: READ,
    },
    bridged('startDiffTour', tourHeadline, SLOW),
  );

  server.registerTool(
    'start_history_tour',
    {
      title: 'Tour a function\'s history',
      description:
        '"Why does this code look like this?" Steps through the commits that changed one function (git log -L), oldest first: each step is a diff of the function at that commit with the commit message (and PR number if any) in "detail", ending on today\'s version. Explain the WHY from commit messages; do not invent reasons.',
      inputSchema: {
        symbol: z.string().optional().describe('Function/class/method name, e.g. "applyDiscount" or "Cart.total".'),
        path: path.optional().describe('File containing it (narrows the symbol search), or the file for start_line/end_line.'),
        start_line: line.optional(),
        end_line: line.optional(),
        max_commits: z.number().int().min(1).max(30).optional().describe('Most recent N commits (default 8).'),
        newest_first: z.boolean().optional(),
      },
      annotations: READ,
    },
    bridged('startHistoryTour', tourHeadline, SLOW),
  );

  server.registerTool(
    'start_stacktrace_tour',
    {
      title: 'Tour a stack trace',
      description:
        'Turn an error/stack trace (JS/TS, Python, Java/Kotlin, C#, Go, Rust, Ruby, PHP, or file:line compiler output) into a tour from the entry point down to the line that threw, which is marked as a warning. Frames in libraries are skipped; container/CI paths are matched to local files by path suffix. If "trace" is omitted, the text the user has selected in Cursor is used.',
      inputSchema: {
        trace: z.string().max(60_000).optional().describe('The pasted error output, verbatim.'),
        max_steps: z.number().int().min(1).max(40).optional().describe('Keep the N frames closest to the error (default 12).'),
      },
      annotations: READ,
    },
    bridged('startStackTraceTour', tourHeadline, SLOW),
  );

  server.registerTool(
    'start_dataflow_tour',
    {
      title: 'Tour a value\'s data flow',
      description:
        'Follow a field/value through the codebase, e.g. "order.total": finds where it is defined (types/schema/columns), comes in (API/input), is validated, computed, saved/loaded and used, across naming variants (orderTotal, order_total, Total). One step per function, in that order. Stages are heuristic. Pass path+line of one usage to add exact language-server references.',
      inputSchema: {
        expression: z.string().min(1).describe('"order.total", "user.email", "totalCents", …'),
        path: path.optional().describe('A file where it is used (with "line") to seed exact references.'),
        line: line.optional(),
        glob: z.string().optional().describe('Limit the search, e.g. "src/**".'),
        include_tests: z.boolean().optional(),
        max_steps: z.number().int().min(1).max(40).optional(),
      },
      annotations: READ,
    },
    bridged('startDataFlowTour', tourHeadline, SLOW),
  );

  // ---- panels ------------------------------------------------------------------------------

  server.registerTool(
    'show_architecture_map',
    {
      title: 'Architecture map',
      description:
        'Open a live flowchart beside the code and return what it shows as text. Cards are files (or folders in big projects); arrows point from the caller to what it calls, labelled with the calls and their declared return types ("buildGraph() → ArchGraph"). YOU choose what is drawn, so keep it small: for a change or one feature, pass "include" with just the files involved (paths, folders or globs) and the map shows exactly those cards and the real imports between them; pass "flow" with the card to put on top (any card, not only entry points) and "max_depth" to follow imports only a few steps from it. Test files are left out by default ("exclude"), so they never hide entry points or crowd a flow; pass "exclude": [] to keep them. Use "functions" to pick which functions a card lists and the Play tour spotlights. Without "include" the map covers the whole project, one flow at a time (starting_points). The result lists only what is on screen; "compact": true returns just names. An unknown "flow" is an error, never a silent switch. Write one plain sentence per card in "notes" for without_description and functions_without_description, and "highlight" a path in narration order; the user can press Play tour to step through it.',
      inputSchema: {
        include: z
          .array(z.string())
          .max(80)
          .optional()
          .describe('Draw only these files: workspace-relative paths, a unique path suffix ("recurring_due.py"), a folder, or globs ("src/billing/**"). Only arrows between them are drawn. Kept across calls; [] goes back to the whole project.'),
        exclude: z
          .array(z.string())
          .max(40)
          .optional()
          .describe('Globs of files to leave off the map; they also stop counting as callers. Default: test files ("**/test_*.py", "**/tests/**", "**/*.test.*", …). [] keeps everything. Files named in "include" are never excluded.'),
        flow: z.string().optional().describe('The card to start from, put on top: any file on the map (path or unique suffix), not only an entry point. "all" shows the whole map (with "include": all chosen files). An unknown name returns an error with suggestions.'),
        max_depth: z.number().int().min(1).max(10).optional().describe('Follow imports at most this many steps from the flow\'s start, e.g. 2, so logging and DB plumbing stay off the map.'),
        functions: z
          .record(z.string(), z.array(z.string()).max(6))
          .optional()
          .describe('Which functions a card lists and the Play tour spotlights, in order: {"src/cart.ts": ["total", "Cart.applyDiscount"]}. [] goes back to the most-used ones. Kept across calls.'),
        compact: z.boolean().optional().describe('Return only flow, card names, arrows, highlighted, unknown and warnings (a few hundred bytes), not descriptions and starting points.'),
        indirect: z.boolean().optional().describe('With "include": also draw dotted "via …" arrows between chosen files that reach each other only through files left out. Off by default.'),
        highlight: z.array(z.string()).max(12).optional().describe('Card names/paths to light up, in narration order. [] clears the path.'),
        notes: z
          .record(z.string(), z.string().max(240))
          .optional()
          .describe('Plain descriptions shown on the cards: {"src/cart.ts": "Adds up the cart and applies discounts.", "src/cart.ts#total": "Sums item prices."}. Kept across calls.'),
        examples: z
          .record(z.string(), example.unwrap())
          .optional()
          .describe(
            'Optional worked examples for the map\'s Play tour, keyed like notes ("path#function", or "path" for a card). Play tour shows map prose first and may summarize a matching example as a short fallback when no prose is available. Row lines are 1-based lines in that file from code you have read. Kept across calls.',
          ),
        level: z.enum(['files', 'folders']).optional().describe('One card per file or per folder (auto by default).'),
        root: z.string().optional().describe('Map only this folder, e.g. "src" or "packages/api".'),
        depth: z.number().int().min(1).max(6).optional().describe('Folder depth that defines a folder card (implies level "folders").'),
        refresh: z.boolean().optional().describe('Rebuild after code changed.'),
      },
      annotations: READ,
    },
    bridged('showArchitectureMap', (r) => `Architecture map is open beside the code (${(r.cards as unknown[] | undefined)?.length ?? 0} ${r.level === 'files' ? 'files' : 'folders'}).`, SLOW),
  );

  server.registerTool(
    'show_dry_run',
    {
      title: 'Dry run with dummy data',
      description:
        'Show a step-by-step dry run of the highlighted code using dummy data YOU choose. Cursor shows each line\'s variable values inline (like a debugger) and a step table with the inputs and output in a side panel. Target: path+start_line/end_line, or omit them to use the code currently spotlighted. Read the exact lines first (show_lines returns them); use small realistic inputs that exercise the interesting branch; one step per executed line, repeating lines for each loop iteration; values = variables changed by that line. Then narrate with dry_run_step.',
      inputSchema: {
        path: path.optional(),
        start_line: line.optional(),
        end_line: line.optional(),
        title: z.string().max(80).optional().describe('e.g. "applyDiscount with a 3-item cart"'),
        inputs: z.unknown().describe('The dummy input, e.g. {"cart": {"items": [{"price": 20, "qty": 2}]}, "code": "SAVE10"}.'),
        steps: z
          .array(
            z.object({
              line: line.describe('Line executed at this step (1-based, from tool output).'),
              values: z.record(z.string(), z.unknown()).optional().describe('Variables after this line runs, e.g. {"subtotal": 40}.'),
              note: z.string().max(160).optional().describe('What happens, e.g. "loop 2/3", "branch taken: code is valid".'),
            }),
          )
          .min(1)
          .max(300),
        output: z.unknown().optional().describe('Return value / final result.'),
        progressive: z.boolean().optional().describe('Reveal values step by step (default true). false shows every value at once.'),
      },
      annotations: READ,
    },
    bridged('showDryRun', (r) => `Dry run is on screen at step ${r.step}/${r.total} (line ${r.line}).`),
  );

  server.registerTool(
    'dry_run_step',
    {
      title: 'Dry run navigation',
      description: 'Move through the dry run: next, prev, goto (index), all (show every value), or clear. Narrate the values for the current line.',
      inputSchema: {
        action: z.enum(['next', 'prev', 'goto', 'all', 'clear']).default('next'),
        index: line.optional().describe('1-based step for goto.'),
      },
      annotations: READ,
    },
    bridged('dryRunStep', (r) => (r.step ? `Dry run step ${r.step}/${r.total}${r.is_last ? ' (last)' : ''}, line ${r.line}.` : '')),
  );

  // ---- integrated visual request channel (version 1) -------------------------------------

  server.registerTool(
    'get_walkthrough_request',
    {
      title: 'Fetch approved walkthrough request',
      description:
        'Fetch one approved pending walkthrough request packet from an exact window (never falls back to another window). Returns only the scoped evidence approved by the user.',
      inputSchema: {
        window_id: z.string().min(1).max(128).describe('Exact window_id from list_windows or the copied instruction.'),
        request_id: z.string().min(1).max(128).describe('Exact request_id from the copied instruction.'),
      },
      annotations: READ,
    },
    async ({ window_id, request_id }) => {
      try {
        const r = await callBridgeExact(window_id, 'getWalkthroughRequest', { window_id, request_id });
        return format(r);
      } catch (e) {
        return fail(e);
      }
    },
  );

  server.registerTool(
    'submit_walkthrough',
    {
      title: 'Submit validated walkthrough answer',
      description:
        'Submit a version-1 walkthrough or needsEvidence answer for an approved pending request on the exact window. Never falls back to another window and cannot run review decisions.',
      inputSchema: {
        window_id: z.string().min(1).max(128).describe('Exact window_id matching the request.'),
        request_id: z.string().min(1).max(128).describe('Exact request_id matching the request.'),
        answer: z.unknown().describe('Version-1 walkthrough or needsEvidence JSON object echoing version, requestId and scopeId.'),
      },
      annotations: READ,
    },
    async ({ window_id, request_id, answer }) => {
      try {
        const r = await callBridgeExact(window_id, 'submitWalkthrough', { window_id, request_id, answer });
        return format(r);
      } catch (e) {
        return fail(e);
      }
    },
  );

  // ---- prompts -----------------------------------------------------------------------------

  server.registerPrompt(
    'walkthrough',
    {
      title: 'Code walkthrough in Cursor',
      description: 'Start a guided walkthrough of the project open in Cursor.',
      argsSchema: {
        topic: z.string().optional().describe('What to walk through, e.g. "the auth flow" or "src/billing".'),
        depth: z.string().optional().describe('quick | normal | deep'),
      },
    },
    ({ topic, depth }) => ({
      messages: [{ role: 'user', content: { type: 'text', text: walkthroughPrompt(topic, depth) } }],
    }),
  );

  return server;
}
