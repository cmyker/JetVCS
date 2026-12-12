'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { computeGraph } = require('../dist/lib/graph');

function commit(hash, ...parents) {
    return Object.freeze({ hash, parents: Object.freeze(parents) });
}

// Follow the geometry as the renderer does, independent of lane assignment.
// Every drawn line must reach its own parent node or leave the visible page.
function checkGraph(commits, rows) {
    assert.equal(rows.length, commits.length);
    const order = new Map(commits.map((c, i) => [c.hash, i]));
    const targets = new Map();
    for (const [i, row] of rows.entries()) {
        assert.ok(row.width > row.col && row.col >= 0);
        const incoming = row.edges.filter(e => e.y1 === 0);
        const outgoing = row.edges.filter(e => e.y1 === 0.5);
        assert.equal(outgoing.length, commits[i].parents.length);
        assert.equal(incoming.length, targets.size);
        const next = new Map();
        const connect = (edge, parent) => {
            assert.equal(edge.y2, 1);
            if (next.has(edge.x2)) assert.equal(next.get(edge.x2), parent);
            next.set(edge.x2, parent);
        };
        for (const e of row.edges) {
            assert.ok(e.x1 >= 0 && e.x1 < row.width && e.x2 >= 0 && e.x2 < row.width);
            assert.ok(Number.isInteger(e.color) && e.color >= 0);
        }
        for (const edge of incoming) {
            assert.ok(targets.has(edge.x1));
            const parent = targets.get(edge.x1);
            targets.delete(edge.x1);
            if (order.get(parent) === i) {
                assert.equal(edge.x2, row.col);
                assert.equal(edge.y2, 0.5);
            } else connect(edge, parent);
        }
        assert.equal(targets.size, 0);
        outgoing.forEach((edge, j) => {
            assert.equal(edge.x1, row.col);
            connect(edge, commits[i].parents[j]);
        });
        for (const [lane, parent] of next) targets.set(lane, parent);
    }
    for (const parent of targets.values()) assert.ok(!order.has(parent));
}

test('empty logs, independent roots and linear history use no extra lanes', () => {
    assert.deepEqual(computeGraph([]), []);
    const commits = [commit('a', 'b'), commit('b', 'c'), commit('c'), commit('other')];
    const rows = computeGraph(commits);
    checkGraph(commits, rows);
    assert.deepEqual(rows.map(r => [r.width, r.col, r.color]), [[1, 0, 0], [1, 0, 0], [1, 0, 0], [1, 0, 1]]);
});

test('branches folding into the main line preserve its color and release empty lanes', () => {
    const commits = [
        commit('merge', 'left', 'right'), commit('right', 'base'), commit('left', 'base'),
        commit('base', 'root'), commit('root')
    ];
    const rows = computeGraph(commits);
    checkGraph(commits, rows);
    assert.deepEqual(rows.map(r => r.col), [0, 1, 0, 0, 0]);
    assert.deepEqual(rows.map(r => r.width), [2, 2, 2, 1, 1]);
    assert.equal(rows[3].color, rows[0].color);
    assert.notEqual(rows[1].color, rows[0].color);
});

test('octopus merges retain every path and extending a page leaves earlier rows stable', () => {
    const children = Array.from({ length: 22 }, (_, i) => 'branch' + i);
    const commits = [commit('merge', ...children), ...children.map(c => commit(c, 'base')), commit('base')];
    const rows = computeGraph(commits);
    assert.equal(rows[0].width, children.length);
    checkGraph(commits, rows);
    const page = commits.slice(0, 7);
    checkGraph(page, computeGraph(page));
    assert.deepEqual(computeGraph(page), rows.slice(0, page.length));
});

test('lane continuity and parent routing hold in deterministic histories with cross-merges', () => {
    let seed = 41;
    const random = () => (seed = Math.imul(seed, 1664525) + 1013904223 >>> 0);
    for (let k = 0; k < 100; k++) {
        const count = 20 + random() % 30;
        const commits = Object.freeze(Array.from({ length: count }, (_, i) => {
            const parents = new Set();
            if (i < count - 1) {
                const remaining = count - i - 1;
                const numParents = random() % 4;
                for (let j = 0; j < numParents; j++) parents.add(String(i + 1 + random() % remaining));
            }
            return commit(String(i), ...parents);
        }));
        const rows = computeGraph(commits);
        checkGraph(commits, rows);
        assert.deepEqual(computeGraph(commits), rows);
    }
});
