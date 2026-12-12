'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { fixture } = require('./fixture');

function project(t) {
    const f = fixture();
    t.after(f.cleanup);
    const root = path.join(f.dir, 'repo with spaces');
    fs.renameSync(f.root, root);
    const at = file => path.join(root, file);
    for (const name of ['scripts', 'eslint.config.mjs', '.claude/settings.json', '.codex/hooks.json', '.gemini/settings.json',
        '.github/hooks/quality.json', '.githooks']) {
        fs.cpSync(path.join(__dirname, '..', name), at(name), { recursive: true });
    }
    fs.symlinkSync(path.resolve(__dirname, '../node_modules'), at('node_modules'), 'junction');
    fs.mkdirSync(at('test'));
    const write = source => fs.writeFileSync(at('test/example.js'), source);
    function run(program, args, opts = {}) {
        const r = spawnSync(program, args, { cwd: root, encoding: 'utf8', timeout: 30000, ...opts });
        assert.ifError(r.error);
        assert.equal(r.signal, null);
        return r;
    }
    const git = (...args) => run('git', args);
    const install = () => run(process.execPath, ['scripts/install-hooks.cjs']);
    const config = file => JSON.parse(fs.readFileSync(at(file))).hooks;
    return { at, config, git, install, root, run, write };
}

for (const [agent, file, tool] of [
    ['Codex', '.codex/hooks.json', 'apply_patch'],
    ['Claude Code', '.claude/settings.json', 'Write'],
    ['Gemini CLI', '.gemini/settings.json', 'write_file'],
    ['Copilot', '.github/hooks/quality.json', 'edit']
]) {
    test(agent + ' runs the configured edit and stop hooks, reports errors and accepts repairs', t => {
        const { at, config, root, run, write } = project(t);
        const hooks = config(file);
        const copilot = agent === 'Copilot';
        const gemini = agent === 'Gemini CLI';
        const post = (hooks.PostToolUse || hooks.postToolUse || hooks.AfterTool)[0];
        if (!copilot) {
            for (const event of gemini ? [tool, 'replace', 'run_shell_command'] : [tool, 'Edit', 'Bash']) assert.match(event, new RegExp(post.matcher));
        }
        const stop = (hooks.Stop || hooks.agentStop || hooks.AfterAgent)[0];
        function invoke(entry, payload = {}) {
            const command = copilot ? entry.bash : entry.hooks[0].command;
            const r = run('sh', ['-c', command], {
                cwd: copilot ? root : at('test'),
                env: { ...process.env, CLAUDE_PROJECT_DIR: root, GEMINI_PROJECT_DIR: root },
                input: JSON.stringify({ tool_name: tool, toolName: tool,
                    tool_input: { command: 'touch ' + at('never-run'), content: 'dummy-private-input' }, ...payload })
            });
            assert.equal(r.status, 0, r.stderr);
            assert.doesNotMatch(r.stdout + r.stderr, /dummy-private-input/);
            assert.equal(fs.existsSync(at('never-run')), false);
            return JSON.parse(r.stdout);
        }
        write('badReference();\n');
        const result = invoke(post);
        const context = copilot ? result : result.hookSpecificOutput;
        assert.match(context.additionalContext, /example\.js/);
        assert.match(context.additionalContext, /no-undef/);
        const rejected = invoke(stop);
        assert.equal(rejected.decision, gemini ? 'deny' : 'block');
        assert.match(rejected.reason, /badReference/);
        write('module.exports = true;\n');
        assert.deepEqual(invoke(post), {});
        assert.deepEqual(invoke(stop, { stop_hook_active: true }), {});
    });
}

test('stop hook reports missing dependencies and avoids endless blocks', t => {
    const { at, run } = project(t);
    fs.unlinkSync(at('node_modules'));
    const stop = input => JSON.parse(run(process.execPath, ['scripts/agent-lint.cjs', 'stop'], { input }).stdout);
    assert.match(stop('{}').reason, /npm ci/);
    const retry = stop('{"stop_hook_active":true}');
    assert.equal(retry.decision, undefined);
    assert.match(retry.systemMessage, /npm ci/);
});

test('Git checks the staged snapshot in both directions without changing the worktree', t => {
    const { git, write, at, install } = project(t);
    const installed = install();
    assert.equal(installed.status, 0, installed.stderr);
    assert.equal(install().status, 0);
    assert.equal(git('config', '--local', 'core.hooksPath').stdout.trim(), '.githooks');
    assert.equal(git('add', 'eslint.config.mjs').status, 0);
    write('missing();');
    assert.equal(git('add', 'test/example.js').status, 0);
    write('module.exports = true;');
    const bad = git('commit', '-m', 'invalid snapshot');
    assert.notEqual(bad.status, 0);
    assert.match(bad.stderr, /no-undef/);
    assert.equal(fs.readFileSync(at('test/example.js'), 'utf8'), 'module.exports = true;');
    assert.equal(git('add', 'test/example.js').status, 0);
    write('unstagedFailure();');
    const good = git('commit', '-m', 'valid snapshot');
    assert.equal(good.status, 0, good.stderr);
    assert.equal(git('show', 'HEAD:test/example.js').stdout, 'module.exports = true;');
    assert.equal(fs.readFileSync(at('test/example.js'), 'utf8'), 'unstagedFailure();');
});

test('hook installation preserves existing custom hooks and paths', t => {
    const { git, install, at } = project(t);
    fs.writeFileSync(at('.git/hooks/pre-push'), '#!/bin/sh\nexit 1\n', { mode: 0o755 });
    assert.notEqual(install().status, 0);
    assert.equal(git('config', '--local', '--get', 'core.hooksPath').status, 1);
    assert.equal(git('config', 'core.hooksPath', 'custom').status, 0);
    assert.notEqual(install().status, 0);
    assert.equal(git('config', '--get', 'core.hooksPath').stdout.trim(), 'custom');
});

test('Stop always runs lint and never prints malformed or private event data', t => {
    const { run, write } = project(t);
    function stop(input) {
        const result = run(process.execPath, ['scripts/agent-lint.cjs', 'stop'], { input });
        assert.doesNotMatch(result.stdout + result.stderr, /private-sample/);
        assert.equal(result.status, 0, result.stderr);
        return JSON.parse(result.stdout);
    }
    write('missingReference();\n');
    for (const payload of ['{"value":"private-sample"', 'null', ' \n']) {
        const rejected = stop(payload);
        assert.equal(rejected.decision, 'block');
        assert.match(rejected.reason, /missingReference/);
    }
    const retry = stop('\uFEFF{"stop_hook_active":true,"value":"private-sample"}');
    assert.equal(retry.decision, undefined);
    assert.match(retry.systemMessage, /missingReference/);
    write('module.exports = true;\n');
    assert.deepEqual(stop('private-sample'), {});
});

test('Git lints staged files even when the working tree omits them', t => {
    const { git, write, at, install } = project(t);
    assert.equal(install().status, 0);
    write('hiddenError();\n');
    assert.equal(git('add', 'eslint.config.mjs', 'test/example.js').status, 0);
    assert.equal(git('update-index', '--skip-worktree', 'test/example.js').status, 0);
    fs.unlinkSync(at('test/example.js'));
    const result = git('commit', '-m', 'invalid sparse file');
    assert.notEqual(result.status, 0);
    assert.match(result.stderr, /hiddenError/);
    assert.equal(fs.existsSync(at('test/example.js')), false);
    assert.match(git('ls-files', '-v', 'test/example.js').stdout, /^S /);
});

test('reinstalling hooks verifies the configured pre-commit script is still runnable', t => {
    const { at, install } = project(t);
    assert.equal(install().status, 0);
    const hook = at('.githooks/pre-commit');
    if (process.platform !== 'win32') {
        fs.chmodSync(hook, 0o644);
        assert.notEqual(install().status, 0);
    }
    fs.unlinkSync(hook);
    assert.notEqual(install().status, 0);
});

test('TypeScript lint rules run on agent edits and the Git index, ignoring generated files', t => {
    const { at, run, git, install } = project(t);
    assert.equal(install().status, 0);
    fs.mkdirSync(at('src/lib'), { recursive: true });
    fs.mkdirSync(at('dist/lib'), { recursive: true });
    fs.writeFileSync(at('dist/lib/out.js'), 'generatedCode();');
    const file = 'src/lib/example.ts';
    const stop = () => JSON.parse(run(process.execPath, ['scripts/agent-lint.cjs', 'stop'], { input: '{}' }).stdout);
    fs.writeFileSync(at(file), 'export const count: any = 3;');
    assert.match(stop().reason, /@typescript-eslint\/no-explicit-any/);
    assert.equal(git('add', 'eslint.config.mjs', file).status, 0);
    fs.writeFileSync(at(file), 'export const count: number = 3;');
    assert.deepEqual(stop(), {});
    const failure = git('commit', '-m', 'invalid staged TypeScript');
    assert.notEqual(failure.status, 0);
    assert.match(failure.stderr, /@typescript-eslint\/no-explicit-any/);
    assert.equal(git('add', file).status, 0);
    assert.equal(git('commit', '-m', 'typed snapshot').status, 0);
});
