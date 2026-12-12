'use strict';

const Module = require('node:module');

// Only substitute the VS Code host while the extension and provider load.
// Each Node test file runs in its own process and fills in the APIs it uses.
const vscode = { __esModule: true };
const load = Module._load;
try {
    Module._load = function (id, ...args) {
        return id === 'vscode' ? vscode : load.call(this, id, ...args);
    };
    require('../dist/lib/extension');
} finally {
    Module._load = load;
}
module.exports = vscode;
