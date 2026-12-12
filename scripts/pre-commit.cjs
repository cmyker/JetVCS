'use strict';

const { execFileSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { lint } = require('./lint.cjs');

async function main() {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'jetvcs-index-'));
    try {
        // Respect GIT_INDEX_FILE, including temporary indexes used by git commit --only.
        const prefix = tmp.split(path.sep).join('/') + '/';
        execFileSync('git', ['checkout-index', '--all', '--ignore-skip-worktree-bits', '--prefix=' + prefix]);
        fs.accessSync(path.join(tmp, 'eslint.config.mjs'));
        fs.symlinkSync(path.resolve(__dirname, '../node_modules'), path.join(tmp, 'node_modules'), 'junction');
        await lint(tmp);
    } finally {
        fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 3 });
    }
}

main().catch(error => {
    console.error(error.message);
    process.exitCode = 1;
});
