import assert from 'node:assert/strict';
import { afterEach, beforeEach, describe, test } from 'node:test';
import * as vscode from 'vscode';
import { dimmedLineRanges, Highlighter, progressBar, spotlightLayout } from '../src/highlights';
import { cursor, Range, window as stubWindow } from './vscode-stub';

const fileA = vscode.Uri.parse('file:///a.py');
const fileB = vscode.Uri.parse('file:///b.py');
const explained = (note: string, start = 5) => ({ start, end: start + 2, style: 'focus' as const, note, explain: ['plain words'] });
const toured = (note: string, step: number, total: number) => ({ ...explained(note), nav: { step, total } });

describe('decoration-only embedded highlighter', () => {
  let hl: Highlighter;

  beforeEach(() => {
    cursor.reset();
    hl = new Highlighter();
  });

  afterEach(() => {
    hl.dispose();
  });

  test('creates zero comment controllers and zero extra panels across set, focus, clear and dispose', () => {
    hl.set(fileA, [toured('step 1', 1, 2)], false);
    hl.set(fileB, [toured('step 2', 2, 2)], false);
    hl.set(fileA, [explained('related', 10)], true);
    hl.clear(fileA);
    hl.clear();
    assert.equal(cursor.controllersCreated, 0);
    assert.deepEqual(cursor.panels(), []);
    assert.deepEqual(hl.files(), []);
  });

  test('retains source decoration state and respects keepPrevious and clear', () => {
    hl.set(fileA, [explained('first')], false);
    assert.deepEqual(hl.files(), [fileA.toString()]);
    hl.set(fileA, [explained('second', 20)], true);
    assert.equal(hl.rangesFor(fileA).length, 2);
    hl.set(fileB, [explained('other')], false);
    assert.deepEqual(hl.files(), [fileB.toString()]);
    hl.clear(fileB);
    assert.deepEqual(hl.files(), []);
  });

  test('spotlightLayout centers short ranges and pulls controls up on oversized ranges', () => {
    assert.deepEqual(spotlightLayout(50, 180, 200, 30, 14, true, true), { overflow: true, navLine: 55, revealStart: 47, revealEnd: 47 });
    assert.deepEqual(spotlightLayout(50, 55, 200, 30, 14, true, true), { overflow: false, revealStart: 49, revealEnd: 68 });
    assert.equal(spotlightLayout(1, 50, 100, 15, 14, true, true).navLine, 2);
    assert.equal(spotlightLayout(1, 1, 1, 10, 14, true, true).navLine, 1);
    assert.deepEqual(spotlightLayout(95, 98, 100, 30, 14, true, false), { overflow: false, revealStart: 94, revealEnd: 99 });
  });

  test('dimmedLineRanges keeps 2 neighboring context lines and honors dimOtherLines', () => {
    const explainedRange = { start: 10, end: 15, style: 'focus' as const, explain: ['Handles input.'] };
    const auxMark = { start: 25, end: 25, style: 'related' as const, note: 'Caller' };
    assert.deepEqual(dimmedLineRanges([explainedRange, auxMark], 30), [
      [1, 7],
      [18, 24],
      [26, 30],
    ]);

    const calls: { deco: { opts?: Record<string, unknown> }; ranges: Range[] }[] = [];
    const fakeEditor = {
      document: {
        uri: fileA,
        lineCount: 30,
        lineAt: (l: number) => ({ range: new Range(l, 0, l, 10) }),
      },
      setDecorations(deco: { opts?: Record<string, unknown> }, ranges: Range[]) {
        calls.push({ deco, ranges });
      },
    };
    stubWindow.visibleTextEditors = [fakeEditor];
    hl.set(fileA, [explainedRange], false);
    const focusCall = calls.find((c) => c.deco.opts?.borderColor === 'rgba(255, 176, 0, 0.95)')!;
    const dimCall = calls.find((c) => c.deco.opts?.opacity === '0.42')!;
    assert.deepEqual(focusCall.ranges.map((r) => [r.startLine, r.endLine]), [[9, 14]]);
    assert.deepEqual(dimCall.ranges.map((r) => [r.startLine, r.endLine]), [[0, 6], [17, 29]]);

    calls.length = 0;
    cursor.dimOtherLines = false;
    hl.set(fileA, [explainedRange], false);
    const dimOffCall = calls.find((c) => c.deco.opts?.opacity === '0.42')!;
    assert.deepEqual(dimOffCall.ranges, []);
  });

  test('progressBar clamps between 1 and width blocks', () => {
    assert.equal(progressBar(1, 5, 10).length, 10);
    assert.equal(progressBar(5, 5, 10), '▰▰▰▰▰▰▰▰▰▰');
  });
});
