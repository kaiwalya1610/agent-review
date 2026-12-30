'use strict';
// Result files: parsing, sampling, comparing two runs, the prompt profile and the files a question names.
const test = require('node:test'), assert = require('node:assert/strict');
const fs = require('fs'), os = require('os'), path = require('path');
const { readResults, profileFor, pageData, mentionedFiles } = require('../src/story/data');

const tmp = () => fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'art-story-')));
const put = (root, rel, text) => { fs.mkdirSync(path.dirname(path.join(root, rel)), { recursive: true }); fs.writeFileSync(path.join(root, rel), text); return path.join(root, rel); };
const csv = rows => rows.map(r => r.join(',')).join('\n') + '\n';
const day = i => new Date(Date.UTC(2024, 0, 1 + i)).toISOString().slice(0, 10);
const column = (d, name) => d.columns.find(c => c.name === name);
const cells = (d, name) => d.rows.map(r => r[d.columns.findIndex(c => c.name === name)]);

test('pandas CSV: unnamed index, quotes, embedded newlines, percent, thousands, NaN', async () => {
  const root = tmp();
  const file = put(root, 'a.csv', '\uFEFF,date,note,ret,cash,x\r\n0,2024-03-01,"line one\nline ""two"", ok",12.5%,"1,234.5",1e-5\r\n1,2024-03-02 09:15:00+05:30,plain,-3%,"2,000",NaN\r\n2,2024-03-03,,nan,5,-0\r\n');
  const { datasets: [d] } = await readResults([file]);
  assert.deepEqual(d.columns.map(c => c.name), ['index', 'date', 'note', 'ret', 'cash', 'x']);
  assert.deepEqual(d.columns.map(c => c.type), ['number', 'date', 'text', 'number', 'number', 'number']);
  assert.equal(d.rows[0][2], 'line one\nline "two", ok');
  assert.deepEqual(cells(d, 'ret'), [12.5, -3, null]);
  assert.equal(column(d, 'ret').unit, '%');
  assert.deepEqual(cells(d, 'cash'), [1234.5, 2000, 5]);
  assert.deepEqual(cells(d, 'x'), [1e-5, null, 0]);
  assert.equal(column(d, 'date').max, '2024-03-03');
  assert.equal(column(d, 'note').empty, 1);
});

test('sampling keeps the first, last and extreme rows', async () => {
  const root = tmp();
  const rows = Array.from({ length: 5000 }, (_, i) => [i, i === 1234 ? -999 : i === 4321 ? 999 : i % 7]);
  const { datasets: [d] } = await readResults([put(root, 'a.csv', csv([['ts_row', 'v'], ...rows]))]);
  assert.equal(d.sampled, true);
  assert.equal(d.rowCount, 5000);
  assert.ok(d.rows.length <= 600);
  assert.deepEqual([d.rows[0][0], d.rows.at(-1)[0]], [0, 4999]);
  assert.ok(cells(d, 'v').includes(-999) && cells(d, 'v').includes(999));
  assert.equal(column(d, 'v').min, -999);
});

function backtests() {
  const root = tmp(), n = 2000, breaks = 1001; // row 1001 is not one the 600-row sample keeps
  for (const run of ['runA', 'runB']) {
    const b = run === 'runB';
    put(root, `${run}/equity.csv`, csv([['date', 'equity', 'position'], ...Array.from({ length: n }, (_, i) => [day(i), 1000 + i + (b && i >= breaks ? 50 : 0), i % 3])]));
    const trades = Array.from({ length: 5 }, (_, i) => [`T${i}`, day(i), 10 * i]);
    if (b) trades.push(['T5', day(6), 70], ['T6', day(8), -5]);
    put(root, `${run}/trades.csv`, csv([['trade_id', 'symbol_date', 'pnl'], ...trades]));
    put(root, `${run}/metrics.json`, `{"sharpe": ${b ? 2 : 1}, "trades": ${b ? 7 : 5}, "max_dd": -0.2, "bad": NaN, "from_zero": ${b ? 3 : 0}}`);
  }
  return { root, breaks, paths: [path.join(root, 'runA'), path.join(root, 'runB')] };
}

test('two backtest folders: pairing, extra trades, first divergence, metric changes', async () => {
  const { paths, breaks } = backtests();
  const { datasets, comparisons, skipped } = await readResults(paths);
  assert.deepEqual(skipped, []);
  assert.deepEqual(datasets.map(d => d.name), ['runA/equity.csv', 'runB/equity.csv', 'runA/metrics.json', 'runB/metrics.json', 'runA/trades.csv', 'runB/trades.csv']);
  const [equity, metrics, trades] = comparisons;
  assert.equal(equity.key, 'date');
  assert.deepEqual([equity.shared, equity.onlyInA, equity.onlyInB, equity.identical], [2000, 0, 0, false]);
  const d = equity.firstDivergence;
  assert.deepEqual([d.at, d.column, d.a, d.b], [day(breaks), 'equity', 2001, 2051]);
  assert.deepEqual(d.before.map(r => r.at), [day(998), day(999), day(1000)]);
  assert.equal(d.after.length, 5);
  assert.deepEqual(d.after[0], { at: day(breaks), a: { date: day(breaks), equity: 2001, position: 2 }, b: { date: day(breaks), equity: 2051, position: 2 } });
  assert.ok(!cells(datasets[0], 'date').includes(day(breaks)), 'compared on the full data, not the sample');
  const col = equity.columns.find(c => c.name === 'equity');
  assert.deepEqual([col.firstDiff.row, col.biggestGap.gap, col.lastA, col.lastB, col.sumB - col.sumA], [breaks + 1, 50, 2999, 3049, 50 * (2000 - breaks)]);
  assert.equal(col.sameShare, breaks / 2000);
  assert.equal(trades.key, 'symbol_date');
  assert.deepEqual([trades.shared, trades.onlyInA, trades.onlyInB, trades.firstDivergence], [5, 0, 2, null]);
  assert.equal(trades.identical, false);
  assert.equal(trades.examples.onlyInB[0].trade_id, 'T5');
  assert.deepEqual(metrics.changes.map(c => [c.key, c.ratio]), [['from_zero', null], ['sharpe', 1], ['trades', 0.4]]);
  assert.equal(metrics.same, 2);

  const profile = profileFor({ datasets, comparisons, skipped });
  assert.ok(!JSON.stringify(profile).includes(os.tmpdir()) && !JSON.stringify(profile).includes(paths[0]));
  assert.ok(Buffer.byteLength(JSON.stringify(profile)) <= 24000);
  assert.equal(profile.comparisons[0].firstDivergence.at, day(breaks));
  assert.equal(profile.datasets[0].sample.length, 12);
  const page = pageData(datasets[0]);
  assert.deepEqual([page.columns, page.types], [['date', 'equity', 'position'], ['date', 'number', 'number']]);
  assert.ok(!JSON.stringify(datasets.map(pageData)).includes(paths[0]));
});

test('column order does not matter; identical runs are identical; a text change is not', async () => {
  const root = tmp();
  put(root, 'a/r.csv', 'id,x,side\n1,5,long\n2,6,short\n3,7,long\n');
  put(root, 'b/r.csv', 'side,x,id\nlong,5,1\nshort,6,2\nlong,7,3\n');
  put(root, 'c/r.csv', 'id,x,side\n1,5,long\n2,6,long\n3,7,long\n');
  const run = async other => (await readResults([path.join(root, 'a/r.csv'), path.join(root, other)])).comparisons[0];
  const reordered = await run('b/r.csv');
  assert.deepEqual([reordered.identical, reordered.firstDivergence, reordered.key], [true, null, 'id']);
  const text = await run('c/r.csv');
  assert.deepEqual([text.identical, text.firstDivergence.column, text.firstDivergence.at], [false, 'side', 2]);
  assert.deepEqual((await readResults([path.join(root, 'a/r.csv'), path.join(root, 'a/r.csv')])).datasets.length, 1);
});

test('repeated timestamps stay separate rows; epoch columns are dates', async () => {
  const root = tmp();
  put(root, 'a/f.csv', 'ts,px\n1700000000,1\n1700000000,2\n1700000060,3\n1700000120,4\n1700000180,5\n1700000240,6\n1700000300,7\n1700000360,8\n1700000420,9\n1700000480,10\n');
  put(root, 'b/f.csv', fs.readFileSync(path.join(root, 'a/f.csv'), 'utf8').replace('000,2\n', '000,9\n'));
  const { datasets, comparisons: [c] } = await readResults([path.join(root, 'a'), path.join(root, 'b')]);
  assert.equal(column(datasets[0], 'ts').type, 'date');
  assert.deepEqual([c.shared, c.onlyInA, c.firstDivergence.a, c.firstDivergence.b], [10, 0, 2, 9]);
});

test('missing, binary, secret, unknown and broken files are skipped with a reason', async () => {
  const root = tmp();
  put(root, 'ok.csv', 'a,b,c\n1,2,3\n');
  put(root, 'bin.csv', Buffer.from([65, 0, 66]));
  put(root, '.env', 'X=1');
  put(root, 'secrets.json', '{"a":1}');
  put(root, 'broken.json', '{');
  put(root, 'plot.png', 'x');
  put(root, '.hidden/x.csv', 'a\n1\n');
  put(root, 'node_modules/x.csv', 'a\n1\n');
  const folder = await readResults([root, path.join(root, 'gone.csv'), path.join(root, '.env')]);
  assert.deepEqual(folder.datasets.map(d => path.basename(d.file)), ['ok.csv']);
  const why = Object.fromEntries(folder.skipped.map(s => [path.basename(s.name), s.why]));
  assert.deepEqual(why, { 'gone.csv': 'not found or not readable', '.env': 'looks like it holds secrets', 'bin.csv': 'binary file', 'broken.json': 'not valid JSON', 'plot.png': 'not a supported data file type', 'secrets.json': 'looks like it holds secrets' });
  assert.ok(!folder.skipped.some(s => s.why.includes(root)));
});

test('nested JSON, columnar, pandas columns, JSONL, metric CSV and logs', async () => {
  const root = tmp();
  const paths = [
    put(root, 'n.json', '{"name":"x","stats":{"sharpe":1.5},"trades":[{"id":1,"pnl":2}],"curve":[{"t":"2024-01-01","v":1}]}'),
    put(root, 'col.json', '{"a":[1,2],"b":[3,4]}'),
    put(root, 'pd.json', '{"open":{"0":1,"1":2},"close":{"0":3,"1":4}}'),
    put(root, 'l.jsonl', '{"a":1}\n{"a":2,"b":"z"}\n'),
    put(root, 's.csv', 'metric,value\nsharpe,1.2\nwin rate,55%\n'),
    put(root, 'run.log', 'start\nTotal return: 12.3%\nsharpe = 1.1\ntrades    42\n'),
  ];
  const { datasets } = await readResults(paths);
  assert.deepEqual(datasets.map(d => [d.name, d.kind]), [['n.json › trades', 'table'], ['n.json › curve', 'table'], ['n.json', 'metrics'], ['col.json', 'table'], ['pd.json', 'table'], ['l.jsonl', 'table'], ['s.csv', 'metrics'], ['run.log', 'text']]);
  assert.deepEqual(datasets[2].values, [{ key: 'name', value: 'x' }, { key: 'stats.sharpe', value: 1.5 }]);
  assert.deepEqual(datasets[4].rows, [[0, 1, 3], [1, 2, 4]]);
  assert.deepEqual(datasets[5].rows, [[1, null], [2, 'z']]);
  assert.deepEqual(datasets[6].values, [{ key: 'sharpe', value: 1.2 }, { key: 'win rate', value: 55 }]);
  assert.deepEqual(datasets[7].numbers, [{ key: 'Total return', value: 12.3 }, { key: 'sharpe', value: 1.1 }, { key: 'trades', value: 42 }]);
});

test('names collide, the cap of 12 takes pairs from both runs', async () => {
  const root = tmp();
  for (const run of ['A', 'B']) for (let i = 0; i < 9; i++) put(root, `${run}/f${i}.csv`, 'x,y,z\n1,2,3\n');
  const two = await readResults([path.join(root, 'A/f0.csv'), path.join(root, 'B/f0.csv')]);
  assert.deepEqual(two.datasets.map(d => d.name), ['A/f0.csv', 'B/f0.csv']);
  const capped = await readResults([path.join(root, 'A'), path.join(root, 'B')]);
  assert.equal(capped.datasets.length, 12);
  assert.equal(capped.comparisons.length, 6);
  assert.equal(capped.skipped.length, 6);
});

test('budget holds for wide multibyte data and keeps the first divergence; secrets are redacted', async () => {
  const root = tmp(), key = 'sk-abcdefghijklmnopqrstuvwx';
  const names = Array.from({ length: 500 }, (_, i) => `colonne_é_${i}`);
  for (const run of ['A', 'B']) {
    put(root, `${run}/wide.csv`, csv([['date', ...names, 'api_key', 'note'], ...Array.from({ length: 50 }, (_, r) => [day(r), ...names.map((_, i) => i + r + (run === 'B' && r > 20 ? 1 : 0)), 'abcd1234efgh5678', key])]));
    put(root, `${run}/out.log`, `${'é'.repeat(900)}\n`.repeat(200) + `token ${key}\n-----BEGIN PRIVATE KEY-----\nMIIEsecretbody\n`);
  }
  const results = await readResults([path.join(root, 'A'), path.join(root, 'B')]);
  const full = JSON.stringify(profileFor(results, 1e7));
  assert.ok(!full.includes(key) && !full.includes('abcd1234efgh5678') && !full.includes('MIIEsecretbody'));
  for (const budget of [24000, 6000, 1500, 700, 200, 20, 2]) {
    const profile = profileFor(results, budget);
    assert.ok(Buffer.byteLength(JSON.stringify(profile)) <= budget, `budget ${budget}`);
    if (budget >= 700) assert.equal(profile.comparisons.find(c => c.kind === 'table').firstDivergence.at, day(21), `budget ${budget}`);
  }
});

test('mentionedFiles finds exact relative paths inside the roots only', () => {
  const base = tmp(), root = path.join(base, 'ws');
  put(root, 'runs/a.csv', 'x\n1\n');
  put(root, 'runs/b/equity.csv', 'x\n1\n');
  put(root, 'data/r.json', '{}');
  put(root, 'code/x.js', '1');
  put(root, 'my results/c.csv', 'x\n1\n');
  put(base, 'outside.csv', 'x\n1\n');
  fs.symlinkSync(path.join(base, 'outside.csv'), path.join(root, 'link.csv'));
  const at = rel => path.join(root, rel);
  assert.deepEqual(mentionedFiles("why doesn't the data in runs/a.csv match `runs/b`? see 'my results/c.csv' and runs/a.csv.", [root]), [at('runs/a.csv'), at('runs/b'), at('my results/c.csv')]);
  assert.deepEqual(mentionedFiles(`../outside.csv runs/../../outside.csv ${path.join(base, 'outside.csv')} link.csv a.csv code code/x.js . ./`, [root]), []);
});

test('mixed metric summaries, text ids in row order, an all-NaN column', async () => {
  const root = tmp();
  for (const [run, sharpe, hit, v] of [['A', '1.20', 'x', 1], ['B', '1.5', 'y', 9]]) {
    put(root, `${run}/s.csv`, `metric,value\nrun_id,${hit}\nstart,2024-01-01\nsharpe,${sharpe}\n`);
    put(root, `${run}/t.csv`, csv([['trade_id', 'pnl', 'z'], ...Array.from({ length: 12 }, (_, i) => [`T${i + 1}`, i === 1 || i === 9 ? v : 0, run === 'A' ? i : 'NaN'])]));
  }
  const { comparisons: [summary, trades] } = await readResults([path.join(root, 'A'), path.join(root, 'B')]);
  assert.deepEqual(summary.changes.map(c => [c.key, c.ratio && +c.ratio.toFixed(9)]), [['sharpe', 0.25], ['run_id', null]]);
  assert.equal(summary.same, 1);
  const z = trades.columns.find(c => c.name === 'z');
  assert.deepEqual([z.firstDiff.at, z.firstDiff.a, z.firstDiff.b, z.sumB], ['T1', 0, null, 0]);
  assert.deepEqual(trades.columns.find(c => c.name === 'pnl').firstDiff.at, 'T2');
});

test('text changes are listed and a side flip beats a later or same-row numeric gap', async () => {
  const root = tmp();
  const rows = b => csv([['date', 'pnl', 'side', 'tag'], ...Array.from({ length: 60 }, (_, i) =>
    [day(i), b && i >= 40 ? 9 : 1, b && (i === 39 || i === 50) ? 'short' : 'long', b && i >= 45 ? 'y' : 'x'])]);
  put(root, 'A/t.csv', rows(false));
  put(root, 'B/t.csv', rows(true));
  const results = await readResults([path.join(root, 'A'), path.join(root, 'B')]);
  const [c] = results.comparisons;
  assert.deepEqual([c.firstDivergence.column, c.firstDivergence.at, c.firstDivergence.a, c.firstDivergence.b], ['side', day(39), 'long', 'short']);
  assert.deepEqual(c.changedText, [{ name: 'side', count: 2, first: { at: day(39), row: 40, a: 'long', b: 'short' } }, { name: 'tag', count: 15, first: { at: day(45), row: 46, a: 'x', b: 'y' } }]);
  assert.equal(profileFor(results).comparisons[0].changedText[0].name, 'side');
  put(root, 'C/t.csv', 'date,pnl,side\n2024-01-01,1,long\n');
  put(root, 'D/t.csv', 'date,pnl,side\n2024-01-01,2,short\n');
  assert.equal((await readResults([path.join(root, 'C/t.csv'), path.join(root, 'D/t.csv')])).comparisons[0].firstDivergence.column, 'side');
});

test('row counters are not a divergence unless there is nothing else', async () => {
  const root = tmp();
  put(root, 'A/t.csv', ',date,trade_id,pnl\n0,2024-01-01,1,5\n1,2024-01-03,2,6\n');
  put(root, 'B/t.csv', ',date,trade_id,pnl\n0,2024-01-01,1,5\n1,2024-01-02,2,9\n2,2024-01-03,3,6\n');
  const [c] = (await readResults([path.join(root, 'A'), path.join(root, 'B')])).comparisons;
  assert.deepEqual([c.counters, c.firstDivergence, c.identical, c.onlyInB], [['index', 'trade_id'], null, false, 1]);
  const id = c.columns.find(x => x.name === 'trade_id');
  assert.deepEqual([id.firstDiff, id.biggestGap], [null, null]);
  put(root, 'C/n.csv', 'x,y,z\n1,1,1\n2,2,2\n');
  put(root, 'D/n.csv', 'x,y,z\n5,1,1\n6,2,2\n');
  const [all] = (await readResults([path.join(root, 'C/n.csv'), path.join(root, 'D/n.csv')])).comparisons;
  assert.deepEqual([all.counters, all.firstDivergence.column], [[], 'x']);
});

test('one folder: run-like name parts and shared array keys pair files, earlier first', async () => {
  const pairsOf = async files => {
    const root = tmp();
    for (const [name, text] of Object.entries(files)) put(root, name, text);
    const { datasets, comparisons } = await readResults([root]);
    const label = id => datasets.find(d => d.id === id).name.replace(`${path.basename(root)}/`, '');
    return comparisons.map(c => [label(c.a), label(c.b)]).sort();
  };
  const eq = 'date,equity\n2024-01-01,1\n', tr = 'symbol,qty,px\nx,1,2\ny,1,2\n';
  assert.deepEqual(await pairsOf({ 'equity_v1.csv': eq, 'equity_v2.csv': eq, 'trades_v1.csv': tr, 'trades_v2.csv': tr }),
    [['equity_v1.csv', 'equity_v2.csv'], ['trades_v1.csv', 'trades_v2.csv']]);
  assert.deepEqual(await pairsOf({ 'base_equity.csv': eq, 'new_equity.csv': eq, 'other.tsv': 'a\tb\tc\n1\t2\t3\n', 'pnl-after.csv': tr, 'pnl-before.csv': tr }),
    [['base_equity.csv', 'new_equity.csv'], ['pnl-before.csv', 'pnl-after.csv']]);
  const doc = '{"equity":[{"t":"2024-01-01","v":1}],"sharpe":1}';
  assert.deepEqual(await pairsOf({ 'new.json': doc, 'old.json': doc }), [['old.json › equity', 'new.json › equity'], ['old.json', 'new.json']]);
  assert.deepEqual(await pairsOf({ 'alpha.json': doc, 'gamma.json': doc }), [['alpha.json › equity', 'gamma.json › equity'], ['alpha.json', 'gamma.json']]);
});

test('3.5: exact integer comparisons, non-numeric cells vs blanks, shared DD/MM order, empty quoted CSV, and cut-off JSONL last line', async () => {
  const root = tmp();
  const cmp = async (dir, a, b, ext = 'csv') => {
    put(root, `${dir}/before/r.${ext}`, a);
    put(root, `${dir}/after/r.${ext}`, b);
    return readResults([path.join(root, `${dir}/before`), path.join(root, `${dir}/after`)]);
  };

  // Large integers (ids in metrics and tables, and 1s ms timestamps) differing by 1 are never identical.
  const ids = (await cmp('ids', 'name,order\na,1700000001\nb,1700000005\nc,3\n', 'name,order\na,1700000002\nb,1700000005\nc,3\n')).comparisons[0];
  assert.equal(ids.identical, false);
  assert.deepEqual([ids.changes[0].key, ids.changes[0].a, ids.changes[0].b], ['a', 1700000001, 1700000002]);
  const idsTable = (await cmp('ids2', 'name,order,qty\na,1700000001,1\nb,1700000005,1\n', 'name,order,qty\na,1700000002,1\nb,1700000005,1\n')).comparisons[0];
  assert.equal(idsTable.identical, false);
  assert.equal(idsTable.firstDivergence.column, 'order');

  const ts = (await cmp('ts', 'day,filled\n2024-01-01,2024-01-01 10:00:00\n2024-01-02,2024-01-02 11:00:00\n', 'day,filled\n2024-01-01,2024-01-01 10:00:01\n2024-01-02,2024-01-02 11:00:00\n')).comparisons[0];
  assert.equal(ts.identical, false);
  assert.equal(ts.firstDivergence.column, 'filled');

  // Unreadable numeric cells (inf vs -inf, ERROR vs blank) stay distinct from blanks and each other.
  const inf = (await cmp('inf', 'day,pf,x\n' + '1,1.5,1\n'.repeat(20) + '21,inf,1\n', 'day,pf,x\n' + '1,1.5,1\n'.repeat(20) + '21,-inf,1\n')).comparisons[0];
  assert.equal(inf.identical, false);
  assert.deepEqual([inf.firstDivergence.a, inf.firstDivergence.b], ['inf', '-inf']);

  const err = (await cmp('err', 'day,pnl\n' + Array.from({ length: 20 }, (_, i) => `${i + 1},5`).join('\n') + '\n21,ERROR\n', 'day,pnl\n' + Array.from({ length: 20 }, (_, i) => `${i + 1},5`).join('\n') + '\n21,\n')).comparisons[0];
  assert.equal(err.identical, false);
  assert.deepEqual([err.firstDivergence.a, err.firstDivergence.b], ['ERROR', null]);

  // DD/MM settled by one file in a compared pair applies to the ambiguous file too.
  const rows = n => 'date,eq\n' + Array.from({ length: n }, (_, i) => `${String(i + 1).padStart(2, '0')}/03/2024,${100 + i}`).join('\n') + '\n';
  const dm = (await cmp('dmy', rows(20), rows(12))).comparisons[0];
  assert.deepEqual([dm.key, dm.shared, dm.onlyInA, dm.onlyInB], ['date', 12, 8, 0]);
  // Works in reverse order too (short ambiguous run first, long run second).
  const dmRev = (await cmp('dmy2', rows(12), rows(20))).comparisons[0];
  assert.deepEqual([dmRev.key, dmRev.shared, dmRev.onlyInA, dmRev.onlyInB], ['date', 12, 0, 8]);

  // CSV holding only "" reports "empty file" instead of throwing.
  const qcsv = put(root, 'empty-quote.csv', '""\n');
  const qres = await readResults([qcsv]);
  assert.equal(qres.datasets.length, 0);
  assert.deepEqual(qres.skipped, [{ name: 'empty-quote.csv', why: 'empty file' }]);

  // JSONL with a truncated last line keeps earlier rows and records a note; a bad middle line still rejects the file.
  const jl = await cmp('jsonl', '{"a":1}\n{"a":2}\n', '{"a":1}\n{"a":', 'jsonl');
  assert.equal(jl.datasets.length, 2);
  assert.equal(jl.comparisons.length, 1);
  assert.equal(jl.comparisons[0].identical, false);
  assert.ok(jl.skipped.some(s => s.name.endsWith('after/r.jsonl') && /last line/i.test(s.why)));

  const badMid = put(root, 'bad-mid.jsonl', '{"a":1}\n{bad\n{"a":2}\n');
  const badRes = await readResults([badMid]);
  assert.equal(badRes.datasets.length, 0);
  assert.deepEqual(badRes.skipped, [{ name: 'bad-mid.jsonl', why: 'not valid JSON lines' }]);
});

test('a page gets days as year-month-day whatever the file wrote, and a gap where a number or a day should be', async () => {
  const days = Array.from({ length: 12 }, (_, i) => `${String(i + 10).padStart(2, '0')}/03/2024`), root = tmp();
  const file = put(root, 'r.csv', `date,at,pnl\n${days.map((d, i) => `${d},${d} 09:30,${i === 3 ? 'ERROR' : i}`).join('\n')}\nn/a,,5\n`);
  const { datasets: [d] } = await readResults([file]), page = pageData(d);
  assert.deepEqual(page.types, ['date', 'date', 'number']);
  assert.deepEqual([page.rows[0], page.rows[3], page.rows[12]], [['2024-03-10', '2024-03-10T09:30:00', 0], ['2024-03-13', '2024-03-13T09:30:00', null], [null, null, 5]]);
  assert.equal(d.rows[3][2], 'ERROR'); // the model is still told what the file says
});
