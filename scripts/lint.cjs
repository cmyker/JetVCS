'use strict';

const path = require('node:path');
const root = path.resolve(__dirname, '..');

async function lint(cwd = root, cache = false) {
    // Don't install anything or fall back to a globally installed version in a hook.
    const { ESLint } = require(path.join(root, 'node_modules/eslint'));
    const eslint = new ESLint({ cwd, cache, cacheStrategy: 'content', cacheLocation: path.join(cwd, '.eslintcache') });
    const results = await eslint.lintFiles(['.']);
    if (results.some(file => file.errorCount || file.warningCount)) {
        const formatter = await eslint.loadFormatter('stylish');
        throw new Error(await formatter.format(results));
    }
}

if (require.main === module) {
    lint().catch(error => {
        console.error(error.message);
        process.exitCode = 1;
    });
}
module.exports = { lint };
