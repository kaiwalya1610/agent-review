/**
 * The HTML-flavoured markdown inside the explanation panel above spotlighted code. No vscode import,
 * so the tests can load it.
 *
 * Cursor renders a panel (a comment thread) with a sanitizer that only lets `style` through on a
 * <span>, and only as `color:…;background-color:…;border-radius:Npx;` with `var(--vscode-…)` colours,
 * in that order. It gives every <code> the editor font (the user's Fira Code), and leaves inline code
 * unstyled. So: prose goes inside <code> to get the editor font, and inline code becomes a padded chip.
 */
import type { Example } from './example';

export interface Story {
  from?: string;
  ask?: string;
  hidden?: boolean;
}

export interface InlinePanelInput extends Story {
  explain?: string[];
  example?: Example;
  heading?: string;
}

export interface InlinePanelResult {
  body: string;
  lines: number;
}

/** Theme colours the panel uses; all exist in every theme, so no fallback is needed. */
const C = {
  dim: 'descriptionForeground',
  code: 'textPreformat-foreground',
  codeBg: 'textPreformat-background',
  say: 'charts-yellow',
} as const;

/** Text safe in HTML. Markdown still applies (bold, links), as it did before the panel took HTML. */
function html(s: string): string {
  return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

/** Code shown verbatim: every symbol as an entity, so markdown (emphasis, autolinks) never touches it. */
function verbatim(s: string): string {
  return s.replace(/[^A-Za-z0-9 \u0080-\uffff]/g, (c) => `&#${c.charCodeAt(0)};`);
}

const icon = (name: string, tone: string) => `<span class="codicon codicon-${name}" style="color:var(--vscode-${tone});"></span>`;

/** Past this a chip is split, since a chip never wraps. */
const CHIP_MAX = 40;

/**
 * Inline code as a chip: tinted background, rounded, a space of padding each side, editor font.
 * Cursor gives every <span> in a panel `white-space:pre`, so a chip never wraps; long code becomes
 * several chips, split at spaces, and the line can break between them.
 */
export function chip(code: string): string {
  const pieces = width(code) > CHIP_MAX ? wrap(code, CHIP_MAX) : [code];
  return pieces
    .map((p) => `<span style="color:var(--vscode-${C.code});background-color:var(--vscode-${C.codeBg});border-radius:4px;"> <code>${verbatim(p)}</code> </span>`)
    .join(' ');
}

/**
 * Prose with `code spans` turned into chips, ready to sit inside a <code>. Spans follow CommonMark:
 * a run of N backticks closes on the next run of exactly N; a lone backtick stays a backtick.
 */
export function inline(src: string): string {
  let out = '';
  let i = 0;
  while (i < src.length) {
    const open = src.indexOf('`', i);
    if (open < 0) break;
    const run = /^`+/.exec(src.slice(open))![0];
    const close = new RegExp(`(?<!\`)${run}(?!\`)`).exec(src.slice(open + run.length));
    if (!close) {
      out += html(src.slice(i, open)) + verbatim(run);
      i = open + run.length;
      continue;
    }
    let code = src.slice(open + run.length, open + run.length + close.index);
    if (/^ .*[^ ].* $/.test(code)) code = code.slice(1, -1);
    out += html(src.slice(i, open)) + (code.trim() ? chip(code) : verbatim(run + code + run));
    i = open + run.length + close.index + run.length;
  }
  return out + html(src.slice(i));
}

/**
 * "a = 1, b = [1, 2]" → ["a = 1", "b = [1, 2]"]: one chip per starting value, split on the commas and
 * semicolons that sit outside brackets and quotes.
 */
export function splitValues(say: string): string[] {
  const parts: string[] = [];
  let depth = 0;
  let quote = '';
  let start = 0;
  for (let i = 0; i < say.length; i++) {
    const c = say[i];
    if (quote) {
      if (c === '\\') i++;
      else if (c === quote) quote = '';
    } else if (c === '"' || c === "'" || c === '`') quote = c;
    else if ('([{'.includes(c)) depth++;
    else if (')]}'.includes(c)) depth = Math.max(0, depth - 1);
    else if ((c === ',' || c === ';') && depth === 0) {
      parts.push(say.slice(start, i));
      start = i + 1;
    }
  }
  parts.push(say.slice(start));
  return parts.map((p) => p.trim()).filter(Boolean);
}

const width = (s: string) => [...s].length;

/** Words wrapped to `w` columns; a word longer than a line is cut. */
export function wrap(src: string, w: number): string[] {
  const lines: string[] = [];
  let line = '';
  for (let word of src.split(' ').filter(Boolean)) {
    while (width(word) > w) {
      if (line) lines.push(line);
      const chars = [...word];
      lines.push(chars.slice(0, w).join(''));
      word = chars.slice(w).join('');
      line = '';
    }
    if (!word) continue;
    if (!line) line = word;
    else if (width(line) + 1 + width(word) <= w) line += ' ' + word;
    else {
      lines.push(line);
      line = word;
    }
  }
  if (line || !lines.length) lines.push(line);
  return lines;
}

/** Local non-mutating slice of an example for display within [start, end]. */
export function localExample(ex: Example | undefined, start: number, end: number): Example | undefined {
  if (!ex) return undefined;
  const rows = ex.rows.filter((r) => r.line >= start && r.line <= end);
  if (ex.rows.length > 0 && rows.length === 0) {
    return ex.say?.trim() ? { say: ex.say, rows: [] } : undefined;
  }
  if (ex.rows.length > 0 && rows.length < ex.rows.length) {
    return { say: ex.say, rows };
  }
  if (rows.length === 0 && !ex.say?.trim() && !ex.result?.trim()) return undefined;
  return { say: ex.say, rows, result: ex.result };
}

/** True when a local example carries answer content beyond starting values alone. */
export function hasExampleAnswer(ex?: Example): boolean {
  return Boolean(ex && (ex.result?.trim() || ex.rows.some((r) => r.what.trim() || r.value.trim())));
}

function pickExplain(items: string[] | undefined, generated: boolean): string[] {
  const clean = (items ?? []).map((s) => s.trim()).filter(Boolean);
  if (!generated || clean.length <= 2) return clean;
  const check = clean.find((s, i) => i > 0 && /^\*\*Check\*\*/.test(s));
  return check ? [clean[0], check] : clean.slice(0, 2);
}

const oneLine = (s: string) => s.replace(/\s+/g, ' ').trim();

/** Single short inline panel formatter and visible-line estimator. */
export function inlinePanel(input: InlinePanelInput): InlinePanelResult {
  const parts: { md: string; plain: string }[] = [];
  const push = (md: string, plain: string) => parts.push({ md, plain });
  const pushSay = (say: string) =>
    push(`${icon('symbol-variable', C.say)} <code>**Say**</code>&nbsp; ${splitValues(say).map(chip).join(' ')}`, `Say ${say}`);

  const from = input.from?.trim();
  const ask = input.ask?.trim();
  const ex = input.example;
  const say = ex?.say?.trim();

  if (from) push(`${icon('arrow-small-right', C.dim)} <code>${verbatim(from)}</code>`, from);

  if (input.hidden) {
    if (say) pushSay(say);
    if (ask) push(`${icon('question', C.say)} <code>**${verbatim(ask)}**</code>`, ask);
  } else {
    if (ask) push(`${icon('question', C.say)} <code>**${verbatim(ask)}**</code>`, ask);

    const explainItems = pickExplain(input.explain, Boolean(input.heading));
    if (explainItems.length > 0) {
      if (input.heading) {
        for (const item of explainItems) push(`<code>${inline(item)}</code>`, item);
      } else {
        push(`<code>${explainItems.map(inline).join(' ')}</code>`, explainItems.join(' '));
      }
    } else if (ex && hasExampleAnswer(ex)) {
      const firstWhat = ex.rows.find((r) => r.what.trim());
      const res = ex.result?.trim();
      if (firstWhat) {
        const w = oneLine(`Line ${firstWhat.line}: ${firstWhat.what}`);
        push(`<code>${verbatim(w)}</code>`, w);
      }
      if (res) {
        const r = oneLine(res);
        if (!firstWhat || firstWhat.what.trim().toLowerCase() !== res.toLowerCase()) {
          push(`<code>${inline(r)}</code>`, r);
        }
      } else {
        const lastVal = [...ex.rows].reverse().find((r) => r.value.trim());
        if (lastVal && !(firstWhat && lastVal.line === firstWhat.line && lastVal.value.trim().toLowerCase() === firstWhat.what.trim().toLowerCase())) {
          const v = oneLine(`After line ${lastVal.line}: ${lastVal.value}`);
          push(`<code>${verbatim(v)}</code>`, v);
        }
      }
    } else if (ask) {
      const missing = 'No answer was supplied for these lines.';
      push(`<code>${verbatim(missing)}</code>`, missing);
    } else if (say) {
      pushSay(say);
    }
  }

  return {
    body: parts.map((p) => p.md).join('\n\n'),
    lines: parts.reduce((n, p) => n + Math.max(1, Math.ceil(width(p.plain) / 90)), 0),
  };
}
