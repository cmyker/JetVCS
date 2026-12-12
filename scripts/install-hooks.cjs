'use strict';

const { execFileSync } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');

function git(...args) {
    return execFileSync('git', args, { encoding: 'utf8' }).trimEnd();
}

function install() {
    const root = fs.realpathSync(path.resolve(__dirname, '..'));
    if (fs.realpathSync(git('rev-parse', '--show-toplevel')) !== root) {
        throw new Error('Run hooks:install in the JetVCS checkout.');
    }
    const current = git('config', '--default', '', '--get', 'core.hooksPath');
    const hooks = git('rev-parse', '--git-path', 'hooks');
    const configured = current || (fs.existsSync(hooks) && fs.readdirSync(hooks).some(file => !file.endsWith('.sample')));
    if (configured && current !== '.githooks') {
        throw new Error('Existing Git hooks detected. Keep them and call node scripts/pre-commit.cjs from your pre-commit hook.');
    }
    const hook = path.join(root, '.githooks/pre-commit');
    fs.accessSync(hook, fs.constants.X_OK);
    if (!fs.statSync(hook).isFile()) throw new Error('Expected .githooks/pre-commit to be an executable file.');
    if (current === '.githooks') return;
    git('config', '--local', 'core.hooksPath', '.githooks');
    console.log('JetVCS staged lint enabled for this repository.');
}

try {
    install();
} catch (error) {
    console.error(error.message);
    process.exitCode = 1;
}
