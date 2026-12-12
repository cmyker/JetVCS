'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { diffLines, merge3, splitText, mapRange } = require('../dist/lib/diff3');

// Short repeated lines expose ambiguous alignments. Exhaustive pairs/triples
// avoid relying on one particular tie-break between equally short diffs.
function samples(depth) {
    return depth === 0 ? [[]] : [[], ...samples(depth - 1).flatMap(s => [['a', ...s], ['b', ...s]])];
}

function distance(a, b) {
    // Independent edit-distance oracle. Replacing a line costs one deletion and one insertion.
    let row = Array.from({ length: b.length + 1 }, (_, j) => j);
    for (const line of a) {
        const next = [row[0] + 1];
        for (const [j, other] of b.entries())
            next.push(line === other ? row[j] : Math.min(row[j + 1], next[j]) + 1);
        row = next;
    }
    return row[b.length];
}

test('line diffs are ordered, optimal and lossless across repeated, empty and reordered lines', () => {
    const versions = samples(5);
    for (const a of versions) for (const b of versions) {
        let ai = 0, bi = 0, cost = 0;
        for (const h of diffLines(a, b)) {
            assert.ok(ai <= h.aStart && h.aStart <= h.aEnd && h.aEnd <= a.length);
            assert.ok(bi <= h.bStart && h.bStart <= h.bEnd && h.bEnd <= b.length);
            assert.deepEqual(a.slice(ai, h.aStart), b.slice(bi, h.bStart));
            const edits = h.aEnd - h.aStart + h.bEnd - h.bStart;
            assert.ok(edits > 0);
            cost += edits;
            ai = h.aEnd;
            bi = h.bEnd;
        }
        assert.deepEqual(a.slice(ai), b.slice(bi));
        assert.equal(cost, distance(a, b));
    }
});

test('three-way chunks can reconstruct the base and either side in every order', () => {
    const versions = samples(3);
    for (const base of versions) for (const ours of versions) for (const theirs of versions) {
        const chunks = merge3(base, ours, theirs);
        const recover = key => chunks.flatMap(c => c.type === 'equal' ? c.lines : c[key]);
        assert.deepEqual(recover('base'), base);
        assert.deepEqual(recover('ours'), ours);
        assert.deepEqual(recover('theirs'), theirs);
        if (base === ours || base === theirs || ours === theirs) {
            assert.ok(!chunks.some(c => c.kind === 'conflict'));
        }
    }
});

test('non-overlapping edits retain context and never mutate the original lines', () => {
    const base = Object.freeze(['before', 'middle', 'after']);
    const ours = Object.freeze(['left', 'middle', 'after']);
    const theirs = Object.freeze(['before', 'middle', 'right']);
    assert.deepEqual(merge3(base, ours, theirs), [
        { type: 'change', kind: 'ours', base: ['before'], ours: ['left'], theirs: ['before'] },
        { type: 'equal', lines: ['middle'] },
        { type: 'change', kind: 'theirs', base: ['after'], ours: ['after'], theirs: ['right'] }
    ]);
});

test('same-site insertion shared by both branches stays reversible independently of conflicts', () => {
    const chunks = merge3(['end'], ['shared', 'left', 'end'], ['shared', 'right', 'end']);
    assert.deepEqual(chunks, [
        { type: 'change', kind: 'both', base: [], ours: ['shared'], theirs: ['shared'] },
        { type: 'change', kind: 'conflict', base: [], ours: ['left'], theirs: ['right'] },
        { type: 'equal', lines: ['end'] }
    ]);
});

test('splitText distinguishes empty files, blank lines, missing final newlines and CRLF', () => {
    for (const [text, lines, eol, finalNewline] of [
        ['', [], '\n', false],
        ['\n', [''], '\n', true],
        ['\r\n\r\n', ['', ''], '\r\n', true],
        ['α\nç', ['α', 'ç'], '\n', false],
        ['\uFEFFα\r\nç\r\n', ['\uFEFFα', 'ç'], '\r\n', true]
    ]) assert.deepEqual(splitText(text), { lines, eol, finalNewline });
});

test('mapping excludes insertions just outside the selection in both directions', () => {
    const a = ['target', 'next'];
    const b = ['before', 'target', 'between', 'next', 'after'];
    for (const [hunks, from] of [[diffLines(a, b), 'A'], [diffLines(b, a), 'B']]) {
        assert.deepEqual(mapRange(hunks, 0, 1, from), { a: 1, b: 2, touched: false });
        assert.deepEqual(mapRange(hunks, 1, 2, from), { a: 3, b: 4, touched: false });
        assert.deepEqual(mapRange(hunks, 0, 2, from), { a: 1, b: 4, touched: true });
    }
});

test('selection history for only uncommitted lines does not pick the neighboring committed line', () => {
    const head = ['before', 'after'];
    const edited = ['before', 'new', 'more', 'after'];
    const hunks = diffLines(head, edited);
    assert.deepEqual(mapRange(hunks, 1, 3, 'B'), { a: 1, b: 1, touched: true });
    assert.deepEqual(mapRange(hunks, 3, 4, 'B'), { a: 1, b: 2, touched: false });
    assert.deepEqual(mapRange(diffLines(edited, []), 0, 4, 'A'), { a: 0, b: 0, touched: true });
});

test('mapping expands a partial replacement to the complete corresponding changed block', () => {
    const hunks = diffLines(['a', 'b', 'c'], ['x', 'y']);
    assert.deepEqual(mapRange(hunks, 1, 2, 'A'), { a: 0, b: 2, touched: true });
    assert.deepEqual(mapRange(hunks, 1, 2, 'B'), { a: 0, b: 3, touched: true });
    assert.deepEqual(mapRange(hunks, 1, 1, 'A'), { a: 0, b: 0, touched: false });
});
