'use strict';
// What the review list shows: groups by time, file categories, tiered risk radar,
// and structured rejection feedback prompts for coding agents.

const SEVERITY_ORDER = { critical: 3, caution: 2, hygiene: 1 };

// Tiered risk patterns for added lines. Preserves all patterns from Cursor Walkthrough
// while distinguishing critical security/destructive edits from debug hygiene.
const RULES = [
  { level: 'critical', category: 'security', re: /\b(private[_-]?key|api[_-]?key|secret|password|passwd|disable[_-]?(?:auth|csrf|ssl|verify)|verify\s*=\s*False|rejectUnauthorized\s*:\s*false|NODE_TLS_REJECT_UNAUTHORIZED)\b/gi },
  { level: 'critical', category: 'exec', re: /\b(eval\(|exec\(|innerHTML|dangerouslySetInnerHTML|DROP\s+TABLE|DELETE\s+FROM|TRUNCATE|rm\s+-rf|shell\s*=\s*True|chmod\s+777|sudo\b)/gi },
  { level: 'caution', category: 'ops', re: /\b(token|ALTER\s+TABLE|chmod|subprocess|child_process)\b/gi },
  { level: 'hygiene', category: 'debug', re: /\b(TODO|FIXME|XXX|HACK|console\.log|debugger)\b|\.only\(/gi },
];

const CRITICAL_FILES = /(^|\/)(\.github\/workflows\/|\.gitlab-ci\.ya?ml$|Dockerfile(\..*)?$|docker-compose.*\.ya?ml$)/i;
const DEP_FILES = /(^|\/)(package\.json|package-lock\.json|pnpm-lock\.yaml|yarn\.lock|requirements.*\.txt|pyproject\.toml|Pipfile|Cargo\.toml|go\.mod|Gemfile|pom\.xml)$/i;
const MIGRATION_FILES = /(^|\/)(migrations?\/|.*\.(sql|prisma)$)/i;

const TEST_FILE = /(^|\/)(__tests__|tests?|spec)\/|\.(test|spec)\.[^/]+$/i;
const DOC_FILE = /\.(md|mdx|txt|rst|adoc)$/i;
const CONFIG_FILE = /(^|\/)(\..*rc(\..+)?$|.*\.(ya?ml|toml|ini|cfg|conf|env\.example)$|package\.json|tsconfig.*\.json|eslint.*|prettier.*|vite\.config.*|webpack\.config.*|Dockerfile.*|Makefile)$/i;
const DATA_FILE = /\.(sql|prisma|graphql|gql|proto|csv|tsv)$/i;
const STYLE_FILE = /\.(css|scss|sass|less|styl)$/i;

function categorize(filePath = '') {
  if (!filePath) return 'source';
  if (TEST_FILE.test(filePath)) return 'test';
  if (DOC_FILE.test(filePath)) return 'docs';
  if (DATA_FILE.test(filePath) || MIGRATION_FILES.test(filePath)) return 'data';
  if (CONFIG_FILE.test(filePath) || CRITICAL_FILES.test(filePath) || DEP_FILES.test(filePath)) return 'config';
  if (STYLE_FILE.test(filePath)) return 'style';
  return 'source';
}

function cleanMatch(m) {
  return m[0].replace(/\($/, '').trim();
}

// Detailed tiered risk report per file and per hunk.
function riskReport(filePath, hunks, kind = 'modified', totalLines = 0) {
  const cat = categorize(filePath);
  const isDoc = cat === 'docs';
  const isTest = cat === 'test';
  const items = [];
  const byHunk = {};
  const seenFile = new Set();

  const addItem = (item) => {
    items.push(item);
    if (item.hunkIndex !== undefined && item.hunkIndex !== null) {
      if (!byHunk[item.hunkIndex]) byHunk[item.hunkIndex] = [];
      byHunk[item.hunkIndex].push(item);
    }
  };

  // Structural file-level signals
  if (filePath) {
    if (CRITICAL_FILES.test(filePath)) addItem({ level: 'critical', label: 'CI/infra config', category: 'infra', hunkIndex: null, line: 0 });
    else if (DEP_FILES.test(filePath)) addItem({ level: 'caution', label: 'dependencies', category: 'deps', hunkIndex: null, line: 0 });
    else if (MIGRATION_FILES.test(filePath)) addItem({ level: 'caution', label: 'schema/SQL', category: 'data', hunkIndex: null, line: 0 });
    if (kind === 'deleted') addItem({ level: 'caution', label: 'file deleted', category: 'delete', hunkIndex: null, line: 0 });
  }

  let removedTotal = 0, addedTotal = 0;
  hunks.forEach((h, hunkIndex) => {
    const oldLines = new Set(h.oldText.split('\n').map(l => l.trim()).filter(Boolean));
    const addedLines = h.newText === '' ? [] : h.newText.split('\n');
    if (h.newText.endsWith('\n')) addedLines.pop();
    addedTotal += addedLines.length;
    removedTotal += h.oldEnd - h.oldStart;

    const seenHunk = new Set();
    addedLines.forEach((line, offset) => {
      const trimmed = line.trim();
      if (!trimmed || oldLines.has(trimmed)) return;
      for (const rule of RULES) {
        if (isDoc && rule.level !== 'critical') continue;
        if (isTest && rule.level === 'hygiene' && !/\.only\(/i.test(line)) continue;
        rule.re.lastIndex = 0;
        let m;
        while ((m = rule.re.exec(line)) !== null) {
          const label = cleanMatch(m);
          if (isTest && rule.category === 'security' && /^(password|passwd|secret|token|api[_-]?key)$/i.test(label)) continue;
          const hk = `${hunkIndex}:${label.toLowerCase()}`;
          if (!seenHunk.has(hk)) {
            seenHunk.add(hk);
            seenFile.add(label.toLowerCase());
            addItem({
              level: rule.level,
              label,
              category: rule.category,
              hunkIndex,
              line: h.newStart + offset,
              snippet: trimmed.slice(0, 80),
            });
          }
        }
      }
    });
  });

  if (kind === 'modified' && totalLines >= 20 && (removedTotal >= totalLines * 0.6 || (addedTotal >= 80 && removedTotal >= 40))) {
    addItem({ level: 'caution', label: 'large rewrite', category: 'scope', hunkIndex: null, line: 0 });
  }

  let level = null;
  for (const it of items) {
    if (!level || SEVERITY_ORDER[it.level] > SEVERITY_ORDER[level]) level = it.level;
  }

  const labels = [];
  const labelSeen = new Set();
  for (const it of items) {
    const k = it.label.toLowerCase();
    if (!labelSeen.has(k)) { labelSeen.add(k); labels.push(it.label); }
  }

  return { level, items, byHunk, labels };
}

// Backward-compatible helper: words on added lines that were not already on the removed ones.
function flags(hunks, filePath = '') {
  const out = new Set();
  const isDoc = filePath && DOC_FILE.test(filePath);
  for (const h of hunks) {
    const oldLines = new Set(h.oldText.split('\n').map(l => l.trim()).filter(Boolean));
    for (const line of h.newText.split('\n')) {
      const trimmed = line.trim();
      if (!trimmed || oldLines.has(trimmed)) continue;
      for (const rule of RULES) {
        if (isDoc && rule.level !== 'critical') continue;
        rule.re.lastIndex = 0;
        let m;
        while ((m = rule.re.exec(line)) !== null) out.add(cleanMatch(m));
      }
    }
  }
  return [...out];
}

// Newest group first. A quiet gap starts a new group; files keep path order.
function groups(files, gap = 120000) {
  const sorted = [...files].sort((a, b) => b.time - a.time);
  const out = [];
  let last;
  for (const f of sorted) {
    if (last === undefined || last - f.time > gap) out.push({ time: f.time, files: [] });
    out[out.length - 1].files.push(f);
    last = f.time;
  }
  for (const g of out) {
    g.files.sort((a, b) => (a.label || a.path).localeCompare(b.label || b.path));
    g.added = g.files.reduce((n, f) => n + (f.added || 0), 0);
    g.removed = g.files.reduce((n, f) => n + (f.removed || 0), 0);
    g.changes = g.files.reduce((n, f) => n + (f.changes || 0), 0);
  }
  return out;
}

// Build a structured prompt from rejected changes + user notes for Claude Code / Antigravity.
function formatFeedbackPrompt(notes) {
  if (!notes || !notes.length) return '';
  const lines = ['I reviewed your changes and rejected the following parts. Please revise them:', ''];
  notes.forEach((n, i) => {
    const loc = n.lineStart != null
      ? (n.lineEnd && n.lineEnd > n.lineStart ? `lines ${n.lineStart + 1}-${n.lineEnd + 1}` : `line ${n.lineStart + 1}`)
      : 'whole file';
    const sym = n.symbol ? `, \`${n.symbol}\`` : '';
    lines.push(`${i + 1}. \`${n.path}\` (${loc}${sym})`);
    if (n.note) lines.push(`   - Reason: ${n.note}`);
    if (n.snippet) lines.push(`   - Rejected snippet: \`${n.snippet.replace(/`/g, "'").slice(0, 120)}\``);
  });
  return lines.join('\n');
}

module.exports = { flags, riskReport, categorize, groups, formatFeedbackPrompt, SEVERITY_ORDER };
