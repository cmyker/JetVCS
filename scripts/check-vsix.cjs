'use strict';

const fs = require('node:fs');
const JSZip = require('jszip');

async function checkPackage(zip, expected) {
    for (const [name, entry] of Object.entries(zip.files)) {
        if (!entry.dir && !expected.has(name)) throw new Error('Unexpected packaged file ' + name);
    }
    for (const [name, source] of expected) {
        const entry = zip.file(name);
        if (!entry) throw new Error('Missing packaged file ' + name);
        if (source && !source.equals(await entry.async('nodebuffer'))) {
            throw new Error('Stale packaged file ' + name);
        }
    }
}

async function main() {
    // VSCE generates these files or rewrites their metadata and Markdown links.
    const expected = new Map(['extension.vsixmanifest', '[Content_Types].xml', 'extension/package.json',
        'extension/readme.md', 'extension/changelog.md'].map(name => [name, null]));
    const ship = file => expected.set('extension/' + file, fs.readFileSync(file));
    ship('LICENSE.txt');
    // Derive the allowlist from source, never from dist. A deleted or renamed
    // source must not leave a stale script in a package built from a working tree.
    for (const file of fs.readdirSync('src', { recursive: true })) {
        if (file.endsWith('.ts') && !file.endsWith('.d.ts'))
            ship('dist/' + file.replaceAll('\\', '/').replace(/\.ts$/, '.js'));
    }
    for (const file of fs.readdirSync('media')) {
        if (/\.(css|png|svg)$/.test(file)) ship('media/' + file);
    }
    for (const file of ['dist/codicon.css', 'dist/codicon.ttf', 'LICENSE', 'LICENSE-CODE']) {
        ship('node_modules/@vscode/codicons/' + file);
    }
    const zip = await JSZip.loadAsync(fs.readFileSync('jetvcs.vsix'), { checkCRC32: true });
    await checkPackage(zip, expected);
    const manifest = JSON.parse(await zip.file('extension/package.json').async('string'));
    const source = require('../package.json');
    for (const key of ['publisher', 'name', 'main', 'version', 'description']) {
        if (manifest[key] !== source[key]) throw new Error('Incorrect packaged ' + key);
    }
    console.log('Verified ' + expected.size + ' VSIX files for ' + manifest.name + ' ' + manifest.version);
}

if (require.main === module) {
    main().catch(error => {
        console.error(error.message);
        process.exitCode = 1;
    });
}

module.exports = { checkPackage };
