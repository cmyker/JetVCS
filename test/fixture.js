'use strict';

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const { Git } = require('../dist/lib/git');

function fixture() {
    // All Git operations, including spawned extension hosts, see only fixture configuration.
    for (const key of Object.keys(process.env)) {
        if (/^GIT_/i.test(key)) delete process.env[key];
    }
    process.env.GIT_CONFIG_NOSYSTEM = '1';
    process.env.GIT_CONFIG_GLOBAL = os.devNull;
    process.env.GIT_TERMINAL_PROMPT = '0';
    process.env.LC_ALL = 'C';
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'jetvcs-test-'));
    const root = path.join(dir, 'workspace');
    const remote = path.join(dir, 'upstream');
    const repo = (cwd, ...args) => execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['pipe', 'pipe', 'pipe'] }).trimEnd();
    const local = (...args) => repo(root, ...args);
    const upstream = (...args) => repo(remote, ...args);
    repo(dir, 'init', '-b', 'release', remote);
    function identity(run) {
        run('config', 'user.name', 'JetVCS Test');
        run('config', 'user.email', 'test@example.invalid');
    }
    identity(upstream);
    fs.writeFileSync(path.join(remote, 'tracked'), 'original\n');
    upstream('add', '.');
    upstream('commit', '-m', 'Initial commit');
    repo(dir, 'clone', '-o', 'team', remote, root);
    identity(local);
    local('branch', '-m', 'main');
    local('switch', '-c', 'feature');
    fs.writeFileSync(path.join(root, 'tracked'), 'staged\n');
    local('add', 'tracked');
    fs.appendFileSync(path.join(root, 'tracked'), 'unstaged\n');
    fs.writeFileSync(path.join(root, 'untracked'), Buffer.from([0, 255, 17]));
    const original = local('rev-parse', 'main');
    const fetchHead = path.join(root, '.git', 'FETCH_HEAD');
    fs.writeFileSync(fetchHead, 'sentinel\n');
    function editorState() {
        return [local('rev-parse', 'HEAD'), local('rev-parse', '--abbrev-ref', 'HEAD'),
            local('ls-files', '--stage'), local('diff', '--binary'), local('diff', '--cached', '--binary'),
            fs.readFileSync(path.join(root, 'tracked')), fs.readFileSync(path.join(root, 'untracked')),
            fs.readFileSync(fetchHead), local('stash', 'list')];
    }
    upstream('commit', '--allow-empty', '-m', 'Incoming commit');
    return { dir, root, local, upstream, git: new Git(root), editorState, original,
        tip: upstream('rev-parse', 'HEAD'), cleanup: () => fs.rmSync(dir, { recursive: true, force: true, maxRetries: 3 }) };
}

module.exports = { fixture };
