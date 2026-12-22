import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import { changeBullets } from '../src/changes';

describe('what-changed panel for diff steps', () => {
  test('pairs a removed line with the added line that replaced it', () => {
    const b = changeBullets([
      {
        newStart: 78,
        context: 'async def feature_vote(item: FeatureVoteItem, request: Request):',
        lines: [' data = {"vote": vote}', ' _log(u, start, "success")', ' logger.info("vote")', '-return _json({"data": data, "error": ""})', '+return _json({"data": data, "error": None})', ' ', ' except Exception:'],
      },
    ]);
    assert.equal(b[0], '**Inside** `async def feature_vote(item: FeatureVoteItem, request: Request):`');
    assert.match(b[1], /^\*\*Changed\*\* line 81: `return _json\({"data": data, "error": ""}\)` → `return _json\({"data": data, "error": None}\)`$/);
    assert.equal(b.length, 2);
  });

  test('pure additions and removals; extra lines summed; risky lines last; at most 4', () => {
    const b = changeBullets(
      [{ newStart: 10, context: '', lines: [' a', '+b = 1', '+c = 2', '+d = 3', ' e', '-old()', ' f'] }],
      { risky: [12] },
    );
    assert.deepEqual(b, [
      '**Added** line 11: `b = 1`',
      '**Added** line 12: `c = 2`',
      '… and 2 more changed lines (marked in the code)',
      '**Check** line 12: secrets, shell/eval, destructive SQL, debug leftovers or TODOs',
    ]);
  });

  test('removal points at the line it sat above; blank churn is ignored', () => {
    assert.deepEqual(changeBullets([{ newStart: 5, context: '', lines: [' x', '-gone()', '-', ' y'] }]), ['**Removed** above line 6: `gone()`']);
    assert.deepEqual(changeBullets([{ newStart: 5, context: '', lines: [' x', '+', ' y'] }]), ['Only whitespace or blank lines changed here.']);
  });

  test('new files say so instead of listing every line', () => {
    assert.deepEqual(changeBullets([{ newStart: 1, context: '', lines: ['+a', '+b'] }], { newFile: true, lines: 2 }), ['**New file** with 2 lines: everything here is added.']);
  });
});
