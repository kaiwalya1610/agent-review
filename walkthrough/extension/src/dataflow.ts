/**
 * Heuristics for "follow order.total from the API to the database": naming variants across
 * layers (orderTotal / order_total / Total), relevance scoring and lifecycle-stage classification.
 * Pure (no vscode) so it is unit-tested directly.
 */

export type Stage = 'schema' | 'input' | 'validation' | 'transform' | 'persistence' | 'output';

export const STAGE_ORDER: Stage[] = ['schema', 'input', 'validation', 'transform', 'persistence', 'output'];

export const STAGE_LABEL: Record<Stage, string> = {
  schema: 'Defined',
  input: 'Comes in',
  validation: 'Validated',
  transform: 'Computed / changed',
  persistence: 'Saved / loaded',
  output: 'Used / returned',
};

function words(s: string): string[] {
  return s
    .replace(/([a-z0-9])([A-Z])/g, '$1 $2')
    .replace(/([A-Z]+)([A-Z][a-z])/g, '$1 $2')
    .split(/[\s_\-]+/)
    .filter(Boolean)
    .map((w) => w.toLowerCase());
}
const cap = (w: string) => w.charAt(0).toUpperCase() + w.slice(1);
const camel = (ws: string[]) => ws.map((w, i) => (i === 0 ? w : cap(w))).join('');
const pascal = (ws: string[]) => ws.map(cap).join('');
const snake = (ws: string[]) => ws.join('_');

export interface Variants {
  field: string;
  owner?: string;
  /** Every spelling to search for. */
  names: string[];
  /** Spellings that include the owner (orderTotal, order_total) and so are unambiguous. */
  qualified: string[];
}

export function nameVariants(expression: string): Variants {
  const segs = expression
    .split(/::|->|\?\.|[.\[\]'"`\s()]+/)
    .map((s) => s.trim())
    .filter((s) => /^[A-Za-z_$][\w$]*$/.test(s));
  if (segs.length === 0) throw new Error(`"${expression}" does not look like a field or variable name.`);
  const field = segs[segs.length - 1];
  const owner = segs.length > 1 ? segs[segs.length - 2] : undefined;
  const fw = words(field);
  const names = new Set([field, camel(fw), pascal(fw), snake(fw)]);
  const qualified = new Set<string>();
  if (owner) {
    const ow = words(owner);
    for (const q of [camel([...ow, ...fw]), pascal([...ow, ...fw]), snake([...ow, ...fw])]) qualified.add(q);
  }
  return { field, owner, names: [...names, ...qualified], qualified: [...qualified] };
}

const esc = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

export function occurrenceRegex(v: Variants): RegExp {
  return new RegExp(`(?<![\\w$])(?:${v.names.map(esc).join('|')})(?![\\w$])`);
}

/**
 * How likely a line is to be about this value rather than an unrelated variable with the same
 * name. 0 = drop. A bare "total" in an unrelated file scores 0 when an owner ("order") is given.
 */
export function relevance(text: string, path: string, v: Variants): number {
  if (!v.owner) return 2;
  let score = 0;
  if (v.qualified.some((q) => new RegExp(`(?<![\\w$])${esc(q)}(?![\\w$])`).test(text))) score += 3;
  const ownerWords = words(v.owner);
  const ownerRe = new RegExp(`(?<![A-Za-z])(?:${ownerWords.map(esc).join('[_]?')})s?(?![a-z])`, 'i');
  if (ownerRe.test(text)) score += 2;
  if (ownerRe.test(path)) score += 1;
  const f = v.names.filter((n) => !v.qualified.includes(n)).map(esc).join('|');
  if (new RegExp(`(?:\\.|\\?\\.|->|\\[['"])(?:${f})\\b|\\b(?:${f})['"]?\\s*[:=]`).test(text)) score += 1;
  return score;
}

const TYPE_TOKEN =
  '(?:number|string|boolean|bigint|Decimal|BigDecimal|Date|int|float|double|long|Int|Long|Double|Float|Integer|Money|[A-Z][\\w.]*(?:<[^>]*>)?(?:\\[\\])?)';

function schemaPatterns(n: string): RegExp[] {
  return [
    new RegExp(`^\\s*(?:readonly\\s+|public\\s+|private\\s+|protected\\s+|val\\s+|var\\s+)?${n}\\??\\s*:\\s*${TYPE_TOKEN}(?:\\s*[|&][^=;]*)?\\s*[;,]?\\s*(?:\\/\\/.*)?$`),
    new RegExp(`^\\s*${n}\\s*:\\s*(?:Optional\\[)?(?:int|float|str|Decimal|bool|date|datetime|[A-Z]\\w*)\\]?\\s*(?:=\\s*(?:Field|Column|mapped_column)\\(.*)?$`),
    new RegExp(`\\b${n}\\s*(?::\\s*[\\w\\[\\]]+\\s*)?=\\s*(?:models\\.\\w+Field|Column|mapped_column|db\\.Column|fields\\.\\w+|Field|sa\\.Column)\\(`),
    new RegExp(`^\\s*${n}\\s+[\\w.*\\[\\]]+\\s*(?:\`[^\`]*\`)?\\s*(?:\\/\\/.*)?$`),
    new RegExp(`^\\s*"?${n}"?\\s+(?:NUMERIC|DECIMAL|INT|INTEGER|BIGINT|SMALLINT|FLOAT|REAL|DOUBLE|MONEY|VARCHAR|CHAR|TEXT|BOOLEAN|DATE|TIMESTAMP|SERIAL|UUID|JSONB?)\\b`, 'i'),
    new RegExp(`^\\s*${n}\\s+(?:Int|Float|Decimal|String|Boolean|DateTime|BigInt|Json)\\b`),
    new RegExp(`(?:private|public|protected)\\s+(?:final\\s+)?[\\w<>\\[\\]]+\\s+${n}\\s*(?:;|=)`),
    new RegExp(`\\b(?:int32|int64|uint32|uint64|double|float|string|bool)\\s+${n}\\s*=\\s*\\d+;`),
    new RegExp(`\\badd_column\\b.*\\b${n}\\b|\\b(?:t|table)\\.\\w+\\(['"]${n}['"]`),
  ];
}

const VALIDATION = /\b(?:validat\w*|yup\.|joi\.|Joi\.|invariant|ensure\w*|assert\w*|ValidationError|BadRequest|raise|throw)\b|\bz\.\w+\(|@(?:Min|Max|Valid|Positive|PositiveOrZero|NotNull|IsNumber|IsPositive|DecimalMin)\b|\bconint\(|\bconfloat\(/;
const PERSISTENCE = /\b(?:insert\w*|update\w*|upsert\w*|save\w*|persist\w*|commit|execute\w*|query|rawQuery|sql|repository|repo|dao|knex|prisma|sequelize|typeorm|mongoose|findOne|findMany|findBy\w*|findUnique|session\.add|objects\.(?:create|update|filter|get)|bulk_create|SELECT|INSERT|UPDATE|DELETE)\b|\bdb\.|\btx\.|\bcursor\./i;
const INPUT = /\b(?:req\.(?:body|query|params)|request\.(?:json|form|data|args|get_json|body|GET|POST|query_params)|ctx\.request|params\[|formData|getParameter|json\.loads|JSON\.parse|deserializ\w*|unmarshal|Unmarshal|BindJSON|ShouldBind\w*|argv|process\.env|os\.environ)\b|@(?:Body|Query|Param|RequestBody|RequestParam|PathVariable)\b/;
const OUTPUT = /\b(?:return|res\.(?:json|send)|render|print|println|console\.log|logger?\.\w+|log\.\w+|jsonify|Response|serialize\w*|toJSON|format|display|innerText|textContent|emit|publish|send)\b|\{\{|\$\{|f"/;
const RETURNED = /\b(?:return|res\.(?:json|send)|jsonify|render|Response)\b/;
const API_PATH = /(^|\/)(routes?|controllers?|handlers?|api|endpoints?|views?|resolvers?|graphql)(\/|\.|_|$)/i;
const DB_PATH = /(^|\/)(repositor(?:y|ies)|daos?|db|database|stores?|persistence|migrations?|sql|queries)(\/|\.|_|$)|\.sql$/i;

export interface Classified {
  stage: Stage;
  write: boolean;
}

export function classifyLine(text: string, path: string, v: Variants): Classified {
  const n = `(?:${v.names.map(esc).join('|')})`;
  const t = text.replace(/\/\/.*$|#(?!\{).*$/, '');
  if (schemaPatterns(n).some((re) => re.test(t))) return { stage: 'schema', write: false };
  const write =
    new RegExp(`(?<![\\w$])${n}\\s*(?:[+\\-*/%]|\\?\\?|\\|\\||&&)?=(?![=>])`).test(t) ||
    new RegExp(`(?<![\\w$])['"]?${n}['"]?\\s*:\\s*(?!${TYPE_TOKEN}\\s*[;,]?\\s*$)\\S`).test(t) ||
    new RegExp(`\\bset${n}\\s*\\(`, 'i').test(t);
  if (VALIDATION.test(t) || new RegExp(`${n}\\s*(?:<=?|>=?)\\s*0\\b`).test(t)) return { stage: 'validation', write };
  if (PERSISTENCE.test(t) || (DB_PATH.test(path) && !write)) return { stage: 'persistence', write };
  if (INPUT.test(t)) return { stage: 'input', write };
  // "return { total: order.total }" builds a response; it doesn't change the value.
  if (RETURNED.test(t)) return { stage: 'output', write: false };
  if (write) return { stage: API_PATH.test(path) && /\b(?:body|payload|dto|input|data)\b/i.test(t) ? 'input' : 'transform', write };
  if (OUTPUT.test(t)) return { stage: 'output', write };
  return { stage: API_PATH.test(path) ? 'input' : 'output', write };
}

/** A function that only reads the value but hands it to the database (e.g. saveOrder(order) → INSERT … total) is where it gets saved. */
export function classifyBlock(body: string, current: Stage): Stage {
  return current === 'output' && PERSISTENCE.test(body) ? 'persistence' : current;
}

export function stageRank(s: Stage): number {
  return STAGE_ORDER.indexOf(s);
}
