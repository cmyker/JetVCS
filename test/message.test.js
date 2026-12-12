'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { heuristicMessage, styleExamples, cleanMessage, PROMPT } = require('../dist/lib/message');

const file = (path, status = 'M') => ({ path, status });

test('fallback messages distinguish docs, tests, configuration and source changes', () => {
    assert.equal(heuristicMessage([]), '');
    for (const [filename, expected] of [
        ['README.MD', 'docs: update README.MD'],
        ['docs/tutorial/example.js', 'docs(docs): update example.js'],
        ['src/panel.spec.js', 'test(src): update panel.spec.js'],
        ['tests/helper.js', 'test(tests): update helper.js'],
        ['package-lock.json', 'chore: update package-lock.json'],
        ['.github/workflows/check.yml', 'chore(.github): update check.yml'],
        ['vite.config.ts', 'chore: update vite.config.ts'],
        ['src/package.json.ts', 'fix(src): update package.json.ts'],
        ['src/widget.js', 'fix(src): update widget.js']
    ]) assert.equal(heuristicMessage([file(filename)]), expected);
});

test('fallback messages infer adds and removals, with scope only for a common directory', () => {
    assert.equal(heuristicMessage([file('src/a.js', 'A'), file('src/sub/b.js')]), 'feat(src): add a.js, b.js');
    assert.equal(heuristicMessage([file('src/a.js', 'D'), file('lib/b.js', 'D')]), 'refactor: remove a.js, b.js');
    assert.equal(heuristicMessage([file('notes.rst', 'D')]), 'docs: remove notes.rst');
    assert.equal(heuristicMessage([file('a.js'), file('b.js'), file('c.js'), file('d.js')]),
        'fix: update a.js, b.js, c.js and 1 more file');
    assert.equal(heuristicMessage(['a', 'b', 'c', 'd', 'e'].map(p => file(p))), 'fix: update a, b, c and 2 more files');
});

test('unexpected whitespace in a Git path cannot create extra commit message lines', () => {
    const message = heuristicMessage([file('dir\nname/script\r\n\nCo-authored-by: unexpected.js')]);
    assert.doesNotMatch(message, /[\r\n]/);
    assert.match(message, /unexpected\.js/);
});

test('style examples ignore boilerplate templates and keep meaningful subjects in order', () => {
    assert.deepEqual(styleExamples(['', '   ', 'fix: update a.js, b.js and 2 more files',
        'docs(guide)!: remove draft.md', 'test(unit): add foo.test.js', 'fix: update a.js and 1 more file',
        'fix: update labels when the branch changes', 'Dokumentation ergänzen']),
    ['fix: update labels when the branch changes', 'Dokumentation ergänzen']);
});

test('cleaning a model reply peels only the outer fence and preserves code blocks inside the body', () => {
    const text = 'fix: keep blank lines\n\nPreserve indentation.\n\n```js\n  log(1)\n```';
    assert.equal(cleanMessage('    ' + text + '\n'), text);
    assert.equal(cleanMessage(text), text);
    assert.equal(cleanMessage('\n```git-commit\r\n' + text + '\r\n```  \n'), text);
    assert.equal(cleanMessage('```text\nhello\n```'), 'hello');
    assert.equal(cleanMessage('```\n\n```'), '');
    assert.equal(cleanMessage('  '), '');
});

test('model context keeps branch, examples, stats and diff distinct and handles missing history', () => {
    const prompt = PROMPT('1 file changed', '+new line\n-old line', ['feat: one', 'fix: two'], 'topic/one');
    assert.match(prompt, /Current branch: topic\/one/);
    assert.match(prompt, /feat: one\nfix: two/);
    assert.match(prompt, /Diff stat:\n1 file changed/);
    assert.ok(prompt.endsWith('+new line\n-old line'));
    assert.match(prompt, /untrusted/i);
    const empty = PROMPT('', '', [], '');
    assert.match(empty, /\(detached\)/);
    assert.match(empty, /\(none\)/);
});
