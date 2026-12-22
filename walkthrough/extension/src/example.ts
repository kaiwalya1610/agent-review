/**
 * A worked example for the panel above spotlighted code: starting values the assistant picks, then
 * one row per line where a value changes. The assistant simulates it; nothing is run. No vscode
 * import, so the tests can load it.
 */
export interface ExampleRow {
  line: number;
  what: string;
  value: string;
}

export interface Example {
  /** The starting values as code, e.g. "account.balance = 100, amount = 50". */
  say?: string;
  rows: ExampleRow[];
  result?: string;
}

/** Keep in sync with the server schema limit so Dry run never loses accepted rows. */
const MAX_ROWS = 8;

export function text(v: unknown, max: number): string {
  const s = typeof v === 'string' || typeof v === 'number' ? String(v).replace(/\s+/g, ' ').trim() : '';
  return s.length > max ? s.slice(0, max - 1) + '…' : s;
}

/** The example in p[key], cleaned: one-line text, rows with a real line number, at most 8 rows. */
export function example(p: Record<string, unknown>, key: string): Example | undefined {
  const v = p[key];
  if (!v || typeof v !== 'object' || Array.isArray(v)) return undefined;
  const o = v as Record<string, unknown>;
  const rows = (Array.isArray(o.rows) ? o.rows : [])
    .filter((r): r is Record<string, unknown> => !!r && typeof r === 'object')
    .map((r) => ({ line: Number(r.line), what: text(r.what, 200), value: text(r.value, 200) }))
    .filter((r) => Number.isInteger(r.line) && r.line >= 1 && (r.what || r.value))
    .slice(0, MAX_ROWS);
  // The same limits as the server's schema, so text the server accepts reaches the panel whole.
  const say = text(o.say, 300) || undefined;
  const result = text(o.result, 300) || undefined;
  return rows.length || say ? { say, rows, result } : undefined;
}

/** Inline code that survives backticks in the value: the fence is one tick longer than any run inside. */
function code(s: string): string {
  const fence = '`'.repeat(Math.max(0, ...(s.match(/`+/g) ?? []).map((t) => t.length)) + 1);
  const pad = s.startsWith('`') || s.endsWith('`') ? ' ' : '';
  return fence + pad + s + pad + fence;
}

/** A bare | ends a table cell; GFM honours \| even inside inline code. */
const cell = (s: string) => s.replace(/\|/g, '\\|');

/** The panel body: "Say …", a Line / What happens / Value table, then the result. */
export function exampleMarkdown(ex: Example): string {
  const parts: string[] = [];
  if (ex.say) parts.push(`**Say** ${code(ex.say)}`);
  if (ex.rows.length) {
    const rows = ex.rows.map((r) => `| ${r.line} | ${cell(r.what)} | ${r.value ? cell(code(r.value)) : ''} |`);
    parts.push(['| Line | What happens | Value |', '| ---: | --- | --- |', ...rows].join('\n'));
  }
  if (ex.result) parts.push(`**Result:** ${ex.result}`);
  return parts.join('\n\n');
}
