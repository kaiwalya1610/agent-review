import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import { buildGraph, DEFAULT_EXCLUDE, findModule, flowFrom, globRe, importFlow, makeContext, matchPaths, NODE_H, NODE_W, outline, parseImports, resolveCard, resolveImport, scopeFiles, symbolUsers } from '../src/archgraph';
import { MAP_SCRIPT } from '../src/mapView';
import { classifyBlock, classifyLine, nameVariants, occurrenceRegex, relevance } from '../src/dataflow';
import { matchFrame, parseStackTrace } from '../src/stacktrace';
import { enclosingDefinition, type SymbolHit } from '../src/symbols';
import { Uri } from 'vscode';

describe('stack traces', () => {
  const files = ['src/server/app.ts', 'src/cart/total.ts', 'api/handlers.py', 'api/models.py', 'src/main/java/com/shop/Cart.java', 'cmd/server/main.go', 'internal/cart/cart.go'];

  test('Node/V8: innermost first is reversed to entry → crash; node internals dropped', () => {
    const t = parseStackTrace(`TypeError: Cannot read properties of undefined (reading 'price')
    at total (/app/src/cart/total.ts:12:20)
    at Router.handle (/app/src/server/app.ts:40:5)
    at Layer.handle [as handle_request] (/app/node_modules/express/lib/router/layer.js:95:5)
    at process.processTicksAndRejections (node:internal/process/task_queues:95:5)`);
    assert.equal(t.language, 'javascript');
    assert.match(t.message, /^TypeError: Cannot read/);
    assert.deepEqual(t.frames.map((f) => `${f.file}:${f.line}`), ['/app/node_modules/express/lib/router/layer.js:95', '/app/src/server/app.ts:40', '/app/src/cart/total.ts:12']);
    const m = t.frames.map((f) => matchFrame(f, files, ['/Users/me/shop']));
    assert.deepEqual(m.map((x) => x.kind), ['library', 'workspace', 'workspace']);
    assert.equal((m[2] as { path: string }).path, 'src/cart/total.ts');
  });

  test('Python: already outermost first; message is the last line', () => {
    const t = parseStackTrace(`Traceback (most recent call last):
  File "/srv/app/api/handlers.py", line 18, in create_order
    order = Order(**payload)
  File "/srv/app/api/models.py", line 41, in __init__
    self.total = compute(items)
ZeroDivisionError: division by zero`);
    assert.equal(t.language, 'python');
    assert.equal(t.message, 'ZeroDivisionError: division by zero');
    assert.deepEqual(t.frames.map((f) => f.fn), ['create_order', '__init__']);
    assert.equal((matchFrame(t.frames[1], files, []) as { path: string }).path, 'api/models.py');
  });

  test('Java uses the package to find the file; Go pairs function and location lines', () => {
    const j = parseStackTrace(`java.lang.IllegalStateException: empty cart
	at com.shop.Cart.total(Cart.java:27)
	at com.shop.Checkout.run(Checkout.java:9)`);
    assert.equal(j.frames.at(-1)!.packageDir, 'com/shop');
    assert.equal((matchFrame(j.frames.at(-1)!, files, []) as { path: string }).path, 'src/main/java/com/shop/Cart.java');

    const g = parseStackTrace(`panic: runtime error: index out of range [3] with length 3

goroutine 1 [running]:
example.com/shop/internal/cart.Total(...)
	/home/ci/shop/internal/cart/cart.go:14 +0x1d
main.main()
	/home/ci/shop/cmd/server/main.go:22 +0x25`);
    assert.equal(g.language, 'go');
    assert.match(g.message, /^panic: runtime error/);
    assert.deepEqual(g.frames.map((f) => f.fn), ['main.main', 'example.com/shop/internal/cart.Total']);
    assert.equal((matchFrame(g.frames[1], files, []) as { path: string }).path, 'internal/cart/cart.go');
  });

  test('build output is reported as such, not silently dropped', () => {
    const t = parseStackTrace('Error: boom\n    at run (/Users/me/shop/dist/server.js:10:3)');
    assert.equal(matchFrame(t.frames[0], files, ['/Users/me/shop']).kind, 'build-output');
  });

  test('generic compiler output (file:line:col and file(line,col))', () => {
    const t = parseStackTrace('src/cart/total.ts(12,5): error TS2339: Property price does not exist');
    assert.equal(t.language, 'generic');
    assert.deepEqual([t.frames[0].file, t.frames[0].line, t.frames[0].column], ['src/cart/total.ts', 12, 5]);
  });
});

describe('data flow', () => {
  const v = nameVariants('order.total');

  test('naming variants across layers', () => {
    assert.deepEqual(v.names.sort(), ['ORDER_TOTAL'.toLowerCase(), 'OrderTotal', 'Total', 'orderTotal', 'total'].sort());
    assert.deepEqual(nameVariants('user.emailAddress').names.includes('email_address'), true);
    assert.ok(occurrenceRegex(v).test('row.order_total = 5'));
    assert.ok(!occurrenceRegex(v).test('subtotal = 5'));
  });

  test('relevance drops unrelated "total" variables when an owner is given', () => {
    assert.ok(relevance('let total = 0; // page count', 'src/pager.ts', v) < 2, 'below the keep threshold');
    assert.ok(relevance('order.total = sum(items)', 'src/checkout.ts', v) >= 2);
    assert.ok(relevance('  order_total NUMERIC(10,2) NOT NULL,', 'db/schema.sql', v) >= 2);
  });

  test('stages', () => {
    assert.equal(classifyLine('  total: number;', 'src/types/order.ts', v).stage, 'schema');
    assert.equal(classifyLine('  order_total NUMERIC(10,2) NOT NULL,', 'db/schema.sql', v).stage, 'schema');
    assert.equal(classifyLine('    total = models.DecimalField(max_digits=10)', 'shop/models.py', v).stage, 'schema');
    assert.equal(classifyLine('const { total } = req.body;', 'src/routes/orders.ts', v).stage, 'input');
    assert.equal(classifyLine('if (order.total < 0) throw new Error("neg")', 'src/checkout.ts', v).stage, 'validation');
    const c = classifyLine('order.total = items.reduce((s, i) => s + i.price, 0);', 'src/checkout.ts', v);
    assert.deepEqual(c, { stage: 'transform', write: true });
    assert.equal(classifyLine('await db.query("UPDATE orders SET total = $1", [order.total])', 'src/repo.ts', v).stage, 'persistence');
    assert.equal(classifyLine('return res.json({ total: order.total })', 'src/routes/orders.ts', v).stage, 'output');
    assert.equal(classifyBlock('await db.query("INSERT INTO orders VALUES ($1)", [order.total]);', 'output'), 'persistence');
    assert.equal(classifyBlock('order.total = x;\nawait orderRepo.save(order);', 'transform'), 'transform', 'computing stays computing');
    assert.equal(classifyBlock('const { items } = req.body;\nreturn res.json({ total: order.total });', 'output'), 'output');
  });
});

describe('architecture graph', () => {
  test('imports parse and resolve for JS/TS (incl. aliases and .js→.ts), Python, Go, Rust', () => {
    const files = ['src/app.ts', 'src/services/cart.ts', 'src/services/index.ts', 'src/db/client.ts', 'py/shop/api/views.py', 'py/shop/core/__init__.py', 'py/shop/core/pricing.py', 'src/main.rs', 'src/net/mod.rs', 'src/net/http.rs'];
    const ctx = makeContext(files, [{ prefix: '@/', targets: ['src/'] }], 'example.com/shop');
    const ts = parseImports('src/app.ts', `import { a } from './services/cart.js';\nimport * as s from './services';\nimport db from '@/db/client';\nimport express from 'express';\nconst x = await import('./services/cart');`);
    assert.deepEqual(ts.map((s) => resolveImport(s, 'src/app.ts', ctx)), ['src/services/cart.ts', 'src/services/index.ts', 'src/db/client.ts', undefined, 'src/services/cart.ts']);
    const py = parseImports('py/shop/api/views.py', 'from ..core import pricing\nfrom shop.core.pricing import price\nimport os');
    const resolved = py.map((s) => resolveImport(s, 'py/shop/api/views.py', ctx)).filter(Boolean);
    assert.ok(resolved.includes('py/shop/core/pricing.py'));
    assert.ok(resolved.includes('py/shop/core/__init__.py'));
    assert.equal(resolveImport('example.com/shop/internal/cart', 'cmd/main.go', ctx), 'dir:internal/cart');
    assert.equal(resolveImport('fmt', 'cmd/main.go', ctx), undefined);
    const rs = parseImports('src/main.rs', 'mod net;\nuse crate::net::http::get;');
    assert.deepEqual(rs.map((s) => resolveImport(s, 'src/main.rs', ctx)), ['src/net/mod.rs', 'src/net/http.rs']);
  });

  test('graph groups folders into modules, layers importers above dependencies, flags cycles', () => {
    const files = ['src/routes/orders.ts', 'src/routes/users.ts', 'src/services/order.ts', 'src/services/user.ts', 'src/db/client.ts', 'src/db/models.ts', 'src/util/log.ts', 'src/index.ts'];
    const imports = new Map<string, string[]>([
      ['src/index.ts', ['src/routes/orders.ts', 'src/routes/users.ts']],
      ['src/routes/orders.ts', ['src/services/order.ts']],
      ['src/routes/users.ts', ['src/services/user.ts']],
      ['src/services/order.ts', ['src/db/client.ts', 'src/util/log.ts']],
      ['src/services/user.ts', ['src/db/models.ts']],
      ['src/db/client.ts', ['src/services/order.ts']],
    ]);
    const g = buildGraph(files, imports, { level: 'folders' });
    assert.equal(g.root, 'src');
    assert.deepEqual(g.nodes.map((n) => n.label).sort(), ['routes', 'services', 'db', 'util', 'index.ts'].sort());
    const layer = (l: string) => g.nodes.find((n) => n.label === l)!.layer;
    assert.ok(layer('index.ts') < layer('routes'));
    assert.ok(layer('routes') < layer('services'));
    assert.ok(g.edges.some((e) => e.cycle), 'services ↔ db cycle must be flagged');
    assert.equal(g.edges.find((e) => e.from === 'src/routes' && e.to === 'src/services')!.weight, 2);
    assert.equal(g.moduleOf['src/db/models.ts'], 'src/db');
    assert.equal(findModule(g, 'services')!.id, 'src/services');
    assert.equal(g.nodes.find((n) => n.label === 'index.ts')!.entry, 'src/index.ts');
    assert.equal(g.depth, 1, 'no deeper folders, so depth stays 1');
  });

  test('small projects get one card per file, so imports inside one folder become edges', () => {
    const files = ['app/src/cart.ts', 'app/src/price.ts', 'app/src/db.ts', 'app/test/cart.test.ts', 'app/scripts/seed.ts'];
    const imports = new Map<string, string[]>([
      ['app/src/cart.ts', ['app/src/price.ts', 'app/src/db.ts']],
      ['app/test/cart.test.ts', ['app/src/cart.ts']],
    ]);
    const g = buildGraph(files, imports);
    assert.equal(g.level, 'files');
    assert.deepEqual(g.nodes.map((n) => n.label).sort(), ['cart.test.ts', 'cart.ts', 'db.ts', 'price.ts', 'seed.ts']);
    assert.ok(g.edges.some((e) => e.from === 'app/src/cart.ts' && e.to === 'app/src/price.ts'), 'same-folder import is kept');
    const node = (l: string) => g.nodes.find((n) => n.label === l)!;
    assert.equal(node('price.ts').group, 'app/src');
    assert.ok(node('cart.test.ts').layer < node('cart.ts').layer && node('cart.ts').layer < node('price.ts').layer);
    assert.ok(g.nodes.every((n) => n.label === 'seed.ts' || n.y < node('seed.ts').y), 'unconnected files sit on the bottom row');
    assert.equal(buildGraph(files, imports, { depth: 1 }).level, 'folders', 'an explicit depth means folder boxes');
  });

  test('outline finds functions, classes, methods and their doc comments', () => {
    const ts = outline(
      'src/cart.ts',
      [
        '// Shopping cart totals. Prices come from price.ts.',
        "import { price } from './price';",
        '',
        '/**',
        ' * Sum of item prices after discounts.',
        ' * @param items the cart',
        ' */',
        'export function total(items: Item[]): number {',
        '  return 0;',
        '}',
        '',
        'export class Cart {',
        '  /** Adds one item. */',
        '  add(item: Item): void {',
        '    if (item) {',
        '    }',
        '  }',
        '}',
        'const helper = (x: number) => x * 2;',
      ].join('\n'),
    );
    assert.equal(ts.doc, 'Shopping cart totals.');
    assert.deepEqual(
      ts.symbols.map((s) => [s.name, s.kind, s.container, s.line]),
      [
        ['total', 'function', undefined, 8],
        ['Cart', 'class', undefined, 12],
        ['add', 'method', 'Cart', 14],
        ['helper', 'function', undefined, 19],
      ],
    );
    assert.equal(ts.symbols[0].doc, 'Sum of item prices after discounts.');
    assert.equal(ts.symbols[0].signature, 'export function total(items: Item[]): number');
    assert.equal(ts.symbols[2].doc, 'Adds one item.');
    assert.deepEqual(ts.symbols.map((s) => s.returns), ['number', undefined, 'void', undefined], 'declared return types only, none guessed');

    const py = outline(
      'shop/pricing.py',
      ['"""Pricing rules for the shop."""', 'import os', '', '', 'class Pricer:', '    def apply(self, cart):', '        """Apply every rule to the cart."""', '        return cart', '', '', 'def price(item):', '    return 1'].join('\n'),
    );
    assert.equal(py.doc, 'Pricing rules for the shop.');
    assert.deepEqual(py.symbols.map((s) => [s.name, s.kind, s.container, s.doc]), [
      ['Pricer', 'class', undefined, undefined],
      ['apply', 'method', 'Pricer', 'Apply every rule to the cart.'],
      ['price', 'function', undefined, undefined],
    ]);

    assert.equal(outline('a.ts', '// Copyright 2024 Acme Inc.\nexport function f() {}').doc, undefined, 'licence headers are not descriptions');
    assert.deepEqual(
      outline('view.ts', ['export const SCRIPT = `', 'function insideTheString() {}', '`;', 'export function real() {}'].join('\n')).symbols.map((s) => s.name),
      ['real'],
      'functions inside an embedded template string are text, not definitions',
    );
  });

  test('outline reads return types across languages and multi-line signatures', () => {
    const returns = (file: string, lines: string[]) => outline(file, lines.join('\n')).symbols.map((s) => [s.name, s.returns]);
    assert.deepEqual(
      returns('a.ts', [
        'export function build(',
        '  files: string[],',
        "  opts: { level?: 'files' | 'folders' } = {},",
        '): ArchGraph {',
        '}',
        'export const load = async (p: string): Promise<{ ok: boolean }[]> => {',
        '};',
        'export function shape(): { a: string } {',
        '}',
        'export function make(cb: (x: number) => void): (y: string) => number {',
        '}',
      ]),
      [
        ['build', 'ArchGraph'],
        ['load', 'Promise<{ ok: boolean }[]>'],
        ['shape', '{ a: string }'],
        ['make', '(y: string) => number'],
      ],
    );
    assert.deepEqual(returns('a.py', ['def f(a: int) -> Dict[str, int]:', '    pass', 'def g(x): return x']), [['f', 'Dict[str, int]'], ['g', undefined]]);
    assert.deepEqual(returns('a.go', ['func (r *T) Name(a int) (string, error) {', '}', 'func H() {', '}']), [['Name', '(string, error)'], ['H', undefined]]);
    assert.deepEqual(returns('a.rs', ['pub fn f(a: u8) -> Result<Vec<u8>, E> where E: X {', '}']), [['f', 'Result<Vec<u8>, E>']]);
  });

  test('import flow: the names each file takes from the files it imports', () => {
    const files = ['app/main.py', 'app/db/__init__.py', 'app/db/queries.py', 'app/db/pool.py', 'app/util.py', 'web/api.ts', 'web/cart.ts', 'web/price.ts', 'web/log.js'];
    const ctx = makeContext(files);
    const py = importFlow(
      'app/main.py',
      [
        'from app.db import (',
        '    get_user,  # who is asking',
        '    save as persist,',
        ')',
        'from app.db import pool',
        'import app.util as u',
        'import json',
        'pool.connect()',
        'u.slugify(x); u.slugify(y); self.u.nope()',
      ].join('\n'),
      ctx,
    );
    assert.deepEqual(py['app/db/__init__.py'], ['get_user', 'save'], 'parenthesized names, provider name not the alias');
    assert.deepEqual(py['app/db/pool.py'], ['connect'], 'from pkg import submodule, then submodule.fn()');
    assert.deepEqual(py['app/util.py'], ['slugify'], 'import a.b as m, then m.fn (self.u.x is not a use)');
    assert.equal(Object.keys(py).length, 3, 'external imports give nothing');

    const ts = importFlow(
      'web/api.ts',
      [
        "import Cart, { add as addItem, type Item } from './cart';",
        "import * as price from './price';",
        "const { info, warn: w } = require('./log');",
        'price.total(); price.tax;',
      ].join('\n'),
      ctx,
    );
    assert.deepEqual(ts['web/cart.ts'], ['add', 'Item', 'Cart']);
    assert.deepEqual(ts['web/price.ts'], ['total', 'tax']);
    assert.deepEqual(ts['web/log.js'], ['info', 'warn']);

    // A name the package re-exports counts as used in the module that defines it.
    const users = symbolUsers({
      'app/main.py': py,
      'app/db/__init__.py': importFlow('app/db/__init__.py', 'from .queries import get_user, save', ctx),
    });
    assert.deepEqual(users['app/db/queries.py'].get_user, ['app/db/__init__.py', 'app/main.py']);
    assert.deepEqual(users['app/db/pool.py'].connect, ['app/main.py']);
  });

  test('arrows that skip rows are routed around cards, never across them', () => {
    // A chain a → b → c → d plus shortcuts from a that would otherwise cut straight through b and c.
    const files = ['a.ts', 'b.ts', 'c.ts', 'd.ts', 'side1.ts', 'side2.ts'];
    const imports = new Map<string, string[]>([
      ['a.ts', ['b.ts', 'c.ts', 'd.ts']],
      ['b.ts', ['c.ts']],
      ['c.ts', ['d.ts', 'b.ts']],
      ['side1.ts', ['d.ts']],
      ['side2.ts', ['c.ts']],
    ]);
    const g = buildGraph(files, imports, { level: 'files' });
    const inside = (x: number, y: number) => g.nodes.some((n) => x > n.x + 1 && x < n.x + NODE_W - 1 && y > n.y + 1 && y < n.y + NODE_H - 1);
    for (const e of g.edges) {
      const p = e.points;
      const from = g.nodes.find((n) => n.id === e.from)!, to = g.nodes.find((n) => n.id === e.to)!;
      assert.equal(p[1], from.y + NODE_H, 'starts at the bottom of the importer');
      assert.equal(p[p.length - 1], to.y, 'ends at the top of what it imports');
      for (let i = 0; i + 3 < p.length; i += 2) {
        for (let t = 0; t <= 1; t += 0.05) assert.ok(!inside(p[i] + (p[i + 2] - p[i]) * t, p[i + 1] + (p[i + 3] - p[i + 1]) * t), `${e.from} → ${e.to} crosses a card`);
      }
    }
    assert.ok(g.edges.some((e) => e.points.length > 4), 'some arrows need a lane');
    assert.ok(g.edges.some((e) => e.cycle && e.points.length > 4), 'cycle arrows go back up through a lane');
    assert.ok(g.nodes.every((n) => n.x >= 0 && n.x + NODE_W <= g.width && n.y + NODE_H <= g.height));
  });

  test('each starting point gets its own flow: only what it reaches, start on top, shared cards once', () => {
    // Three scripts share resolve → taxonomy → db (with a resolve ↔ taxonomy cycle), a.py also calls db
    // directly, direct.py calls only db, and lone.py has no arrows at all.
    const files = ['scripts/a.py', 'scripts/b.py', 'scripts/c.py', 'scripts/direct.py', 'lib/resolve.py', 'lib/taxonomy.py', 'lib/db.py', 'lone.py'];
    const imports = new Map<string, string[]>([
      ['scripts/a.py', ['lib/resolve.py', 'lib/db.py']],
      ['scripts/b.py', ['lib/resolve.py']],
      ['scripts/c.py', ['lib/resolve.py']],
      ['scripts/direct.py', ['lib/db.py']],
      ['lib/resolve.py', ['lib/taxonomy.py']],
      ['lib/taxonomy.py', ['lib/db.py', 'lib/resolve.py']],
    ]);
    const g = buildGraph(files, imports, { level: 'files' });
    assert.deepEqual(g.flows.map((f) => f.start), ['scripts/a.py', 'scripts/b.py', 'scripts/c.py', 'scripts/direct.py', 'lone.py']);
    const flow = (start: string) => g.flows.find((f) => f.start === start)!;
    const a = flow('scripts/a.py');
    assert.deepEqual(a.nodes.map((n) => n.id).sort(), ['lib/db.py', 'lib/resolve.py', 'lib/taxonomy.py', 'scripts/a.py']);
    assert.equal(a.edges.filter((e) => e.to === 'lib/db.py').length, 2, 'db is drawn once, with an arrow from each caller');
    assert.ok(a.edges.some((e) => e.from === 'lib/taxonomy.py' && e.to === 'lib/resolve.py' && e.cycle), 'the loop back up is the cycle');
    assert.deepEqual(flow('scripts/direct.py').nodes.map((n) => n.id), ['scripts/direct.py', 'lib/db.py']);
    assert.deepEqual(flow('lone.py').nodes.map((n) => n.id), ['lone.py']);
    assert.equal(flow('lone.py').edges.length, 0);

    for (const f of g.flows) {
      const top = f.nodes.find((n) => n.id === f.start)!;
      assert.ok(f.nodes.every((n) => n.id === f.start || n.y > top.y), `${f.start} is alone on the top row`);
      const inside = (x: number, y: number) => f.nodes.some((n) => x > n.x + 1 && x < n.x + NODE_W - 1 && y > n.y + 1 && y < n.y + NODE_H - 1);
      for (const e of f.edges) {
        const p = e.points;
        for (let i = 0; i + 3 < p.length; i += 2) {
          for (let t = 0; t <= 1; t += 0.05) assert.ok(!inside(p[i] + (p[i + 2] - p[i]) * t, p[i + 1] + (p[i + 3] - p[i + 1]) * t), `${f.start}: ${e.from} → ${e.to} crosses a card`);
        }
      }
      assert.ok(f.nodes.every((n) => n.x >= 0 && n.x + NODE_W <= f.width && n.y + NODE_H <= f.height));
    }
    assert.ok(g.edges.every((e) => e.points.length >= 4), "laying out the flows leaves the whole map's routes alone");
  });

  // A cron imported only by its tests, the change's helpers, and plumbing (logging, db) around them.
  const repo = {
    files: [
      'daily_insights_orchestrator.py',
      'test_daily_insights_cpu_optimizations.py',
      'tests/test_daily_insights_v2_recurring.py',
      'lib/recurring_due.py',
      'lib/detector.py',
      'lib/effective.py',
      'lib/cadence.py',
      'lib/logging_utils.py',
      'lib/notify_queue.py',
      'db/database.py',
      'api/other_script.py',
    ],
    imports: new Map<string, string[]>([
      ['test_daily_insights_cpu_optimizations.py', ['daily_insights_orchestrator.py']],
      ['tests/test_daily_insights_v2_recurring.py', ['daily_insights_orchestrator.py', 'lib/logging_utils.py']],
      ['daily_insights_orchestrator.py', ['lib/recurring_due.py', 'lib/logging_utils.py', 'lib/notify_queue.py']],
      ['lib/recurring_due.py', ['lib/detector.py', 'lib/cadence.py']],
      ['lib/detector.py', ['lib/effective.py', 'lib/logging_utils.py']],
      ['lib/effective.py', ['db/database.py']],
      ['lib/notify_queue.py', ['db/database.py']],
      ['api/other_script.py', ['db/database.py']],
    ]),
  };

  test('globs: **/ matches zero or more folders, * stays in one segment', () => {
    assert.ok(globRe('**/test_*.py').test('test_a.py'));
    assert.ok(globRe('**/test_*.py').test('a/b/test_a.py'));
    assert.ok(!globRe('**/test_*.py').test('a/contest_a.py'));
    assert.ok(globRe('**/tests/**').test('tests/x/y.py'));
    assert.ok(globRe('**/*.test.*').test('extension/test/a.test.ts'));
    assert.ok(!globRe('src/*.ts').test('src/a/b.ts'));
  });

  test('default exclude leaves tests out, so a cron imported only by tests is a starting point', () => {
    const scoped = scopeFiles(repo.files, undefined, DEFAULT_EXCLUDE).files;
    assert.ok(!scoped.some((f) => /test/.test(f)), 'no test files');
    const g = buildGraph(scoped, repo.imports, { level: 'files' });
    assert.ok(g.flows.some((f) => f.start === 'daily_insights_orchestrator.py' && f.edges.length), 'the cron starts a flow');
    const withTests = buildGraph(repo.files, repo.imports, { level: 'files' });
    assert.ok(!withTests.flows.some((f) => f.start === 'daily_insights_orchestrator.py'), 'with tests counted, it is hidden');
  });

  test('include draws exactly the named files and only the real imports between them', () => {
    const m = matchPaths(['daily_insights_orchestrator.py', 'recurring_due.py', 'lib/detector.py', 'lib/effective.py', 'cadence.py', 'db/database.py', 'nope.py'], repo.files);
    assert.deepEqual(m.unknown, ['nope.py']);
    assert.equal(m.files.length, 6);
    const g = buildGraph(m.files, repo.imports);
    assert.equal(g.level, 'files');
    assert.deepEqual(g.nodes.map((n) => n.id).sort(), m.files);
    assert.deepEqual(g.edges.map((e) => `${e.from}>${e.to}`).sort(), [
      'daily_insights_orchestrator.py>lib/recurring_due.py',
      'lib/detector.py>lib/effective.py',
      'lib/effective.py>db/database.py',
      'lib/recurring_due.py>lib/cadence.py',
      'lib/recurring_due.py>lib/detector.py',
    ]);
    const top = g.nodes.find((n) => n.id === 'daily_insights_orchestrator.py')!;
    assert.ok(g.nodes.every((n) => n === top || n.y > top.y), 'the cron is on top');
    // A folder names every file in it.
    assert.equal(matchPaths(['lib'], repo.files).files.length, 6);
    // An ambiguous plain name keeps every match and says so.
    assert.deepEqual(Object.keys(matchPaths(['database.py'], [...repo.files, 'old/db/database.py']).ambiguous), ['database.py']);
  });

  test('indirect links show calls that pass through files left out, only when asked', () => {
    const files = ['daily_insights_orchestrator.py', 'db/database.py'];
    assert.equal(buildGraph(files, repo.imports).edges.length, 0);
    const g = buildGraph(files, repo.imports, { indirect: true });
    assert.equal(g.edges.length, 1);
    assert.deepEqual(g.edges[0].via, ['lib/notify_queue.py']);
  });

  test('a flow can start at any card and stop after max_depth imports', () => {
    const g = buildGraph(repo.files, repo.imports, { level: 'files' });
    const f = flowFrom(g, 'lib/recurring_due.py');
    assert.deepEqual(f.nodes.map((n) => n.id).sort(), ['db/database.py', 'lib/cadence.py', 'lib/detector.py', 'lib/effective.py', 'lib/logging_utils.py', 'lib/recurring_due.py']);
    const near = flowFrom(g, 'daily_insights_orchestrator.py', { maxDepth: 1 });
    assert.deepEqual(near.nodes.map((n) => n.id).sort(), ['daily_insights_orchestrator.py', 'lib/logging_utils.py', 'lib/notify_queue.py', 'lib/recurring_due.py']);
    assert.equal(near.maxDepth, 1);
    const top = near.nodes.find((n) => n.id === near.start)!;
    assert.ok(near.nodes.every((n) => n.id === near.start || n.y > top.y));
  });

  test('cards resolve exactly or by a unique suffix, never fuzzily', () => {
    const g = buildGraph([...repo.files, 'old/db/database.py'], repo.imports, { level: 'files' });
    assert.equal(resolveCard(g, 'recurring_due.py').id, 'lib/recurring_due.py');
    assert.equal(resolveCard(g, 'db/database.py').id, 'db/database.py');
    const amb = resolveCard(g, 'database.py');
    assert.equal(amb.id, undefined);
    assert.ok(amb.ambiguous && amb.candidates.length === 2);
    const none = resolveCard(g, 'does_not_exist.py');
    assert.equal(none.id, undefined);
    assert.ok(!none.ambiguous);
    assert.equal(resolveCard(g, 'orchestrator').id, undefined, 'a part of a name is not a match');
    assert.ok(resolveCard(g, 'daily_insights.py').candidates.includes('daily_insights_orchestrator.py'), 'but it is suggested');
  });

  test('the map script is valid JavaScript', () => {
    assert.doesNotThrow(() => new Function('acquireVsCodeApi', MAP_SCRIPT));
  });
});

describe('enclosingDefinition', () => {
  const uri = Uri.parse('file:///a.ts') as unknown as SymbolHit['uri'];
  const sym = (name: string, kind: string, start: number, end: number, depth = 0): SymbolHit => ({
    name,
    kind,
    path: 'a.ts',
    uri,
    start,
    end,
    depth,
    source: 'lsp',
  });

  test('picks smallest enclosing definition, skips non-definitions, and handles boundaries', () => {
    const outline: SymbolHit[] = [
      sym('outer', 'Function', 10, 210, 0),
      sym('inner', 'Function', 70, 100, 1),
      sym('localVar', 'Variable', 78, 80, 2),
    ];
    const snapshot = outline.map((s) => ({ ...s }));
    assert.equal(enclosingDefinition(outline, 78, 80)?.name, 'inner');
    assert.equal(enclosingDefinition(outline, 99, 102)?.name, 'outer');
    assert.equal(enclosingDefinition(outline, 209, 211), undefined);
    assert.equal(enclosingDefinition(outline, 70, 100)?.name, 'inner');
    assert.equal(enclosingDefinition(outline, 10, 210)?.name, 'outer');
    assert.equal(enclosingDefinition(outline, 79, 79)?.name, 'inner');
    assert.deepEqual(outline, snapshot);
    assert.equal(enclosingDefinition([], 1, 1), undefined);
  });

  test('breaks ties by deeper depth, then original order, and handles sibling selections inside a class', () => {
    const tied: SymbolHit[] = [
      sym('firstOuter', 'Function', 20, 60, 0),
      sym('deeperInner', 'Function', 20, 60, 1),
      sym('secondSameDepth', 'Function', 20, 60, 1),
    ];
    assert.equal(enclosingDefinition(tied, 25, 30)?.name, 'deeperInner');

    const cls: SymbolHit[] = [
      sym('Cart', 'Class', 1, 80, 0),
      sym('add', 'Method', 5, 30, 1),
      sym('remove', 'Method', 35, 60, 1),
    ];
    assert.equal(enclosingDefinition(cls, 20, 40)?.name, 'Cart');
    assert.equal(enclosingDefinition(cls, 10, 20)?.name, 'add');
  });
});

