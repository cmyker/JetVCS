'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const { createServer } = require('node:http');
const path = require('node:path');
const { spawn, execFileSync } = require('node:child_process');
const { setTimeout: delay } = require('node:timers/promises');
const { chromium } = require('playwright-core');
const { downloadAndUnzipVSCode, resolveCliArgsFromVSCodeExecutablePath } = require('@vscode/test-electron');
const { fixture } = require('./fixture');

function runnerFlags(platform, env) {
    // Match @vscode/test-electron for unpacked Electron on GitHub's temporary
    // Ubuntu VMs. Keep local editors and self-hosted runners at their defaults.
    return platform === 'linux' && env.GITHUB_ACTIONS === 'true' && env.RUNNER_ENVIRONMENT === 'github-hosted'
        ? ['--no-sandbox', '--disable-gpu-sandbox'] : [];
}

function readDebugPort(child, file) {
    if (child.signalCode || child.exitCode !== null) {
        throw new Error('VS Code stopped before opening its debugging port (' +
            (child.signalCode || 'exit code ' + child.exitCode) + ').');
    }
    if (!fs.existsSync(file)) return;
    const port = Number(fs.readFileSync(file, 'utf8').split(/\r?\n/)[0]);
    if (Number.isInteger(port) && port > 0 && port <= 65535) return port;
}

async function waitFor(description, check) {
    const until = Date.now() + 45000;
    do {
        const value = await check();
        if (value) return value;
        await delay(200);
    } while (Date.now() < until);
    throw new Error('Timed out waiting for ' + description);
}

async function main() {
    const executable = process.env.VSCODE_EXECUTABLE_PATH || await downloadAndUnzipVSCode();
    const f = fixture();
    f.local('branch', 'no-upstream');
    fs.mkdirSync(path.join(f.root, 'docs', 'guide'), { recursive: true });
    fs.writeFileSync(path.join(f.root, 'docs/guide/topic-note'), 'On the topic branch\n');
    f.local('add', 'docs/guide/topic-note');
    const topic = f.local('commit-tree', f.local('write-tree'), '-p', f.original, '-m', 'Topic-only change', '-m', 'Longer explanation\nwith a second line.');
    f.local('branch', 'review/topic', topic);
    let child, browser, page;
    try {
        const userData = path.join(f.dir, 'profile');
        const profile = ['--user-data-dir=' + userData, '--extensions-dir=' + path.join(f.dir, 'extensions')];
        fs.mkdirSync(path.join(userData, 'User'), { recursive: true });
        fs.writeFileSync(path.join(userData, 'User', 'settings.json'), JSON.stringify({
            'workbench.colorTheme': process.env.JETVCS_THEME || 'Default Dark Modern',
            'workbench.startupEditor': 'none', 'git.autofetch': false, 'extensions.autoUpdate': false,
            'window.newWindowDimensions': 'maximized', 'window.dialogStyle': 'custom', 'telemetry.telemetryLevel': 'off'
        }));
        const [cli, ...cliArgs] = resolveCliArgsFromVSCodeExecutablePath(executable, { reuseMachineInstall: true });
        const vsix = path.resolve(__dirname, '../jetvcs.vsix');
        execFileSync(cli, [...cliArgs, ...profile, '--install-extension', vsix], { stdio: 'inherit', shell: process.platform === 'win32' });
        child = spawn(executable, [...runnerFlags(process.platform, process.env), ...profile,
            '--new-window', '--remote-debugging-port=0', '--disable-workspace-trust',
            '--skip-welcome', '--skip-release-notes', '--disable-updates', f.root], { stdio: ['ignore', 'ignore', 'pipe'] });
        let startupLog = '';
        child.stderr.on('data', data => { startupLog = (startupLog + data).slice(-2000); });
        let startupError;
        child.once('error', error => { startupError = error; });
        const portFile = path.join(userData, 'DevToolsActivePort');
        const port = await waitFor('VS Code debugging port', () => {
            if (startupError) throw startupError;
            return readDebugPort(child, portFile);
        }).catch(error => {
            if (startupLog) console.error(startupLog);
            throw error;
        });
        browser = await chromium.connectOverCDP('http://127.0.0.1:' + port);
        page = await waitFor('VS Code workbench', () => browser.contexts()[0].pages().find(p => p.url().includes('workbench.html')));
        page.setDefaultTimeout(20000);
        // The command palette snapshots contributions when opened. Wait until
        // extension registration and the fixture's initial Git scan have finished.
        await page.locator('.monaco-workbench .part.statusbar').getByText(/feature/).first().waitFor();
        await page.keyboard.press('F1');
        const input = page.locator('.quick-input-widget input').first();
        await input.fill('>JetVCS: Open Log');
        await page.locator('.quick-input-list .monaco-list-row').filter({ hasText: 'JetVCS: Open Log' }).first().click();
        const view = await waitFor('JetVCS branch list', async () => {
            for (const frame of page.frames()) {
                if (await frame.locator('.b-item .nm').count()) return frame;
            }
        });
        await page.getByText('JetVCS Log', { exact: true }).first().waitFor();
        assert.equal(await view.locator('.tabs, .tab, #commitTab').count(), 0);
        assert.equal(await view.locator('.toolbar button.sync:visible').count(), 2);
        if (await view.locator('#app.narrow, #app.drawer').count()) await view.locator('.br-toggle').click();
        const row = name => view.locator('.b-item').filter({ has: view.getByText(name, { exact: true }) }).first();
        await row('feature').click({ button: 'right' });
        assert.ok(await view.locator('.mi:not(.off)').getByText('Pull', { exact: true }).count());
        await view.locator('.menu').press('Escape');
        await row('no-upstream').click({ button: 'right' });
        assert.ok(await view.locator('.mi.off').getByText('Update', { exact: true }).count());
        await view.locator('.menu').press('Escape');
        await row('release').click({ button: 'right' });
        assert.ok(await view.locator('.mi.off').getByText('Pull', { exact: true }).count());
        await view.locator('.menu').press('Escape');
        const before = f.editorState();
        await row('main').click({ button: 'right' });
        const update = view.locator('.mi').filter({ has: view.getByText('Update', { exact: true }) });
        assert.equal(await update.getAttribute('title'), "Fetch from 'team/release' and fast-forward 'main' if possible.");
        await update.click();
        await waitFor('main to advance', () => f.local('rev-parse', 'main') === f.tip);
        await page.getByText('Updated main from team/release.', { exact: true }).first().waitFor();
        await waitFor('refreshed commit log', () => view.getByText('Incoming commit', { exact: true }).count());
        assert.deepEqual(f.editorState(), before);
        const pull = view.locator('button.sync').first();
        const push = view.locator('button.sync').last();
        assert.equal(await pull.getAttribute('title'), 'Pull');
        assert.equal(await push.isEnabled(), true);

        // Log filtering uses the same history and never changes the checkout.
        const subjects = view.locator('#rows .st-txt');
        const search = view.getByRole('textbox', { name: 'Text or hash' });
        const logButton = name => view.getByRole('button', { name, exact: true });
        const clearLogFilters = async () => {
            await logButton('Clear Log Filters').click();
            await subjects.filter({ hasText: 'Incoming commit' }).waitFor();
            assert.equal(await search.inputValue(), '');
        };
        await search.fill('topic-only');
        await search.press('Enter');
        await subjects.filter({ hasText: 'Incoming commit' }).waitFor({ state: 'detached' });
        assert.deepEqual(await subjects.allTextContents(), ['Topic-only change']);
        await logButton('Match Case').click();
        await view.locator('#rows .empty').waitFor();
        await logButton('Use Regular Expression').click();
        await search.fill('[');
        await search.press('Enter');
        await view.getByRole('alert').filter({ hasText: 'Invalid regular expression' }).waitFor();
        await search.fill('^Topic-.*change$');
        await search.press('Enter');
        await subjects.filter({ hasText: 'Topic-only change' }).waitFor();
        assert.deepEqual(await subjects.allTextContents(), ['Topic-only change']);
        await clearLogFilters();
        await logButton('Filter by Date or Path').click();
        await view.getByLabel('Repository path').fill('docs/guide');
        await view.getByLabel('From date').fill('2000-01-01');
        await view.getByLabel('Through date').fill('2100-01-01');
        await logButton('Apply Filters').click();
        await subjects.filter({ hasText: 'Incoming commit' }).waitFor({ state: 'detached' });
        assert.deepEqual(await subjects.allTextContents(), ['Topic-only change']);
        await clearLogFilters();

        // A combined review uses the selected chain's true endpoints, even with other branches in between.
        const logRow = hash => view.locator('#rows .row[data-h="' + hash + '"]');
        const multiSelect = { modifiers: [process.platform === 'darwin' ? 'Meta' : 'Control'] };
        await logRow(topic).click();
        await view.locator('#details .subject').filter({ hasText: 'Topic-only change' }).waitFor();
        await logRow(f.original).click(multiSelect);
        const details = view.locator('#details');
        await details.getByText('2 commits selected', { exact: true }).waitFor();
        assert.equal(await details.locator('.commit-message').count(), 2);
        assert.match(await details.innerText(), /Longer explanation\s+with a second line\./);
        assert.ok(!(await details.innerText()).includes('Incoming commit'));
        await details.getByTitle('Group by directory').click();
        await details.getByText('docs/guide', { exact: true }).waitFor();
        const trackedChange = details.locator('.file').filter({ hasText: 'tracked' });
        assert.equal(await trackedChange.locator('.st').innerText(), 'A');
        await trackedChange.click();
        await page.locator('.monaco-diff-editor .modified .view-line').filter({ hasText: 'staged' }).first().waitFor();
        await page.locator('.tabs-container .tab').filter({ hasText: 'EMPTY → ' + topic.slice(0, 8) }).first().waitFor();
        await logRow(topic).click(multiSelect);
        await details.locator('.subject').filter({ hasText: 'Initial commit' }).waitFor();
        await logRow(f.original).click(multiSelect);
        if (!await row('main').isVisible()) await view.locator('.br-toggle').click();
        assert.deepEqual(f.editorState(), before);
        console.log('Verified multi-commit messages, combined file tree and native diff without changing the checkout.');

        // Favorites survive a branch list refresh and the menu works from the keyboard.
        await row('main').hover();
        await row('main').getByRole('button', { name: 'Mark as Favorite' }).click();
        f.local('branch', '--track', 'spare', 'team/release');
        f.local('branch', '-f', 'spare', f.original);
        await view.locator('.toolbar [title="Refresh"]').click();
        await row('spare').locator('.trk').waitFor();
        await row('main').hover();
        await row('main').getByRole('button', { name: 'Remove from Favorites' }).waitFor();
        await row('main').press('Shift+F10');
        await update.waitFor();
        await page.keyboard.press('Escape');
        await view.locator('.menu').waitFor({ state: 'detached' });
        if (process.env.JETVCS_SCREENSHOTS)
            await page.locator('.part.panel').screenshot({ path: path.join(process.env.JETVCS_SCREENSHOTS, 'log.png'), scale: 'css' });

        // Both local branches track the same upstream. One is already current.
        await row('main').click();
        await row('spare').click({ modifiers: [process.platform === 'darwin' ? 'Meta' : 'Control'] });
        await row('spare').click({ button: 'right' });
        await view.locator('.menu').getByText('Update Selected', { exact: true }).click();
        await waitFor('second selected branch to advance', () => f.local('rev-parse', 'spare') === f.tip);
        await row('spare').locator('.trk').waitFor({ state: 'detached' });
        assert.equal(f.local('rev-parse', 'main'), f.tip);
        assert.deepEqual(f.editorState(), before);
        await view.locator('.toolbar select[title="Branch"]').selectOption('');
        await subjects.filter({ hasText: 'Topic-only change' }).waitFor();
        console.log('Verified log filters, branch favorites, keyboard context menu and Update Selected.');

        // Hold the fetch open so the in-progress UI can be observed independently of host speed.
        let pendingResponse;
        const remote = createServer((_request, response) => { pendingResponse = response; });
        try {
            await new Promise(resolve => remote.listen(0, '127.0.0.1', resolve));
            f.local('remote', 'set-url', 'team', `http://127.0.0.1:${remote.address().port}/repo`);
            await row('main').click({ button: 'right' });
            await update.click();
            await waitFor('update to reach the remote', () => pendingResponse);
            await pull.filter({ hasText: 'Updating main…' }).waitFor();
            const animation = await pull.locator('.spin').evaluate(node => node.ownerDocument.defaultView.getComputedStyle(node).animationName);
            assert.equal(animation, 'jg-spin');
            assert.equal(await pull.isDisabled(), true);
            assert.equal(await push.isDisabled(), true);
            pendingResponse.writeHead(503).end('Test remote unavailable');
            await page.getByText(/^Branch update failed:/).first().waitFor();
            await pull.locator('.spin').waitFor({ state: 'detached' });
            assert.equal(await pull.getAttribute('title'), 'Pull');
            assert.equal(await pull.isDisabled(), true); // feature has no upstream
            assert.equal(await push.isEnabled(), true);
        } finally {
            remote.closeAllConnections();
            remote.close();
        }
        // Compare two inactive branches in a dirty workspace and verify both directions.
        await row('main').click();
        await row('review/topic').click({ modifiers: [process.platform === 'darwin' ? 'Meta' : 'Control'] });
        await row('main').click({ button: 'right' });
        await view.getByText('Compare Branches', { exact: true }).click();
        await view.getByText('1 commit only in review/topic', { exact: true }).waitFor();
        assert.deepEqual(await subjects.allTextContents(), ['Topic-only change']);
        await view.getByRole('button', { name: 'Swap Branches · 1 only in main' }).click();
        await view.getByText('1 commit only in main', { exact: true }).waitFor();
        assert.deepEqual(await subjects.allTextContents(), ['Incoming commit']);
        await view.getByRole('button', { name: 'Show Files Diff' }).click();
        const files = view.getByRole('region', { name: 'Branch file comparison' });
        const filter = files.getByRole('textbox', { name: 'Filter changed files' });
        await files.getByText('Changes on main since its common ancestor with review/topic', { exact: true }).waitFor();
        await files.getByText('No file differences between these revisions.').waitFor();
        await files.getByRole('combobox', { name: 'Comparison basis' }).selectOption('tips');
        await files.getByText('review/topic → main', { exact: true }).waitFor();
        const folder = files.locator('button.dirrow[title="docs/guide"]');
        const treeToggle = files.getByRole('button', { name: 'Tree', exact: true });
        const listToggle = files.getByRole('button', { name: 'List', exact: true });
        await folder.waitFor();
        assert.equal(await treeToggle.getAttribute('aria-pressed'), 'true');
        await folder.press('Enter');
        assert.equal(await folder.getAttribute('aria-expanded'), 'false');
        assert.equal(await files.getByText('topic-note', { exact: true }).count(), 0);
        await filter.fill('docs/guide');
        await files.getByText('topic-note', { exact: true }).waitFor();
        await filter.fill('');
        assert.equal(await folder.getAttribute('aria-expanded'), 'false');
        await listToggle.click();
        await files.getByText('docs/guide/topic-note', { exact: true }).waitFor();
        await treeToggle.click();
        await folder.click();
        await filter.fill('nomatch');
        await files.getByText('No matching files.').waitFor();
        await filter.fill('track');
        await filter.press('Enter');
        const diff = page.locator('.monaco-diff-editor').first();
        await diff.waitFor();
        await diff.locator('.original .view-line').filter({ hasText: 'staged' }).first().waitFor();
        await diff.locator('.modified .view-line').filter({ hasText: 'original' }).first().waitFor();
        assert.equal(await filter.inputValue(), 'track');
        assert.equal(await page.locator('.quick-input-widget:visible').count(), 0);
        await filter.fill('');
        await files.getByRole('button', { name: /topic-note/ }).click();
        await page.locator('.monaco-diff-editor:visible .original .view-line').filter({ hasText: 'On the topic branch' }).first().waitFor();
        await files.getByRole('button', { name: 'Back to Log' }).click();
        await view.getByText('1 commit only in main', { exact: true }).waitFor();
        await view.getByRole('button', { name: 'Close comparison' }).click();
        await view.locator('.comparison').waitFor({ state: 'hidden' });
        // A tracking badge and a two-branch comparison measure different commit ranges.
        const tree = f.local('rev-parse', 'main^{tree}');
        const localCommit = f.local('commit-tree', tree, '-p', f.tip, '-m', 'Only on ahead-one');
        f.local('branch', 'ahead-one', localCommit);
        let upstreamTip = f.tip;
        for (let i = 1; i <= 3; i++)
            upstreamTip = f.local('commit-tree', tree, '-p', upstreamTip, '-m', 'Remote change ' + i);
        f.local('update-ref', 'refs/remotes/team/release', upstreamTip);
        await view.locator('button[title="Refresh"]').click();
        await row('main').locator('.trk[title="main vs upstream team/release: behind 3"]').waitFor();
        await row('ahead-one').click();
        await row('main').click({ modifiers: [process.platform === 'darwin' ? 'Meta' : 'Control'] });
        await row('main').click({ button: 'right' });
        await view.getByText('Compare Branches', { exact: true }).click();
        await view.getByText('1 commit only in ahead-one', { exact: true }).waitFor();
        assert.deepEqual(await subjects.allTextContents(), ['Only on ahead-one']);
        await view.getByRole('button', { name: 'Swap Branches · 0 only in main' }).click();
        await view.getByText('Every commit in main is already in ahead-one.', { exact: true }).waitFor();
        await view.getByRole('button', { name: 'Swap Branches · 1 only in ahead-one' }).waitFor();
        await view.getByRole('button', { name: 'Close comparison' }).click();
        await view.locator('.comparison').waitFor({ state: 'hidden' });
        await row('ahead-one').click();
        await row('main').click({ modifiers: [process.platform === 'darwin' ? 'Meta' : 'Control'] });
        await row('main').click({ button: 'right' });
        await view.locator('.menu').getByText('Show Files Diff', { exact: true }).click();
        await files.getByText('No file differences between these revisions.').waitFor();
        await filter.press('Escape');
        await files.waitFor({ state: 'hidden' });
        // The base removed a shared file after the fork. The topic edited that file.
        const removed = f.local('commit-tree', f.local('mktree'), '-p', f.original, '-m', 'Remove tracked');
        f.local('branch', 'removed-on-base', removed);
        await view.locator('button[title="Refresh"]').click();
        await row('removed-on-base').click();
        await row('review/topic').click({ modifiers: [process.platform === 'darwin' ? 'Meta' : 'Control'] });
        await row('review/topic').click({ button: 'right' });
        await view.locator('.menu').getByText('Show Files Diff', { exact: true }).click();
        await files.locator('button[title="tracked"] .st-M').waitFor();
        await files.locator('button[title="tracked"]').click();
        const editor = page.locator('.monaco-diff-editor:visible');
        await editor.locator('.original .view-line').filter({ hasText: 'original' }).first().waitFor();
        await editor.locator('.modified .view-line').filter({ hasText: 'staged' }).first().waitFor();
        await files.getByRole('button', { name: 'Swap Branches' }).click();
        await files.locator('button[title="tracked"] .st-D').waitFor();
        await files.getByRole('button', { name: 'Back to Log' }).click();
        // Direct comparison reviews the checked-out branch even if it was selected first.
        await row('feature').click();
        await row('review/topic').click({ modifiers: [process.platform === 'darwin' ? 'Meta' : 'Control'] });
        await row('feature').click({ button: 'right' });
        await view.locator('.menu').getByText('Show Files Diff', { exact: true }).click();
        await files.getByText('Changes on feature since its common ancestor with review/topic', { exact: true }).waitFor();
        await files.getByText('No file differences between these revisions.').waitFor();
        assert.deepEqual(f.editorState(), before);
        await page.keyboard.press('F1');
        await input.fill('>JetVCS: Open Commit');
        await page.locator('.quick-input-list .monaco-list-row').filter({ hasText: 'JetVCS: Open Commit' }).first().click();
        const commit = await waitFor('dedicated Commit view', async () => {
            for (const frame of page.frames()) if (await frame.locator('.review-name:visible').count()) return frame;
        });
        await page.getByText('JetVCS Commit', { exact: true }).first().waitFor();
        assert.equal(await commit.locator('.tab, #log').count(), 0);
        const preview = commit.getByRole('region', { name: 'Change preview' });
        await commit.locator('[data-key="file:tracked"]').click();
        await preview.locator('pre').filter({ hasText: '+unstaged' }).waitFor();
        if (process.env.JETVCS_SCREENSHOTS)
            await page.locator('.part.panel').screenshot({ path: path.join(process.env.JETVCS_SCREENSHOTS, 'commit.png'), scale: 'css' });
        const openDiff = async key => {
            await commit.locator(`[data-key="${key}"]`).click({ button: 'right' });
            await commit.locator('.menu').getByText('Open Changes in Diff Editor', { exact: true }).click();
        };
        const diffLine = (side, text) => editor.locator('.' + side + ' .view-line').filter({ hasText: text }).first();
        const unchanged = f.editorState();
        const box = name => commit.getByRole('checkbox', { name, exact: true });
        const isMixed = name => box(name).evaluate(input => input.indeterminate);
        assert.equal(await commit.locator('[data-key="file:tracked"]').count(), 1);
        assert.equal(await commit.getByText('Included in commit', { exact: false }).count(), 0);
        assert.ok(await isMixed('Changes'));
        assert.ok(await isMixed('tracked'));
        assert.equal(await box('Unversioned Files').isChecked(), false);
        const tool = name => commit.getByRole('button', { name, exact: true });
        const fileSearch = commit.getByRole('searchbox', { name: 'Filter changed files' });
        const message = commit.locator('#msg');
        const sash = commit.getByRole('separator', { name: 'Resize changes list' });
        const startWidth = (await commit.locator('.review-sidebar').boundingBox()).width;
        await sash.press('ArrowRight');
        assert.ok((await commit.locator('.review-sidebar').boundingBox()).width > startWidth);
        await sash.press('Enter');
        await message.fill('Test message\n'.repeat(20));
        assert.ok((await commit.locator('.review-files').boundingBox()).height >= 50);
        await tool('Recent Commit Messages').click();
        const previousMessage = page.locator('.quick-input-list .monaco-list-row').filter({ hasText: 'Initial commit' });
        await previousMessage.first().waitFor();
        await page.keyboard.press('Escape');
        assert.equal(await message.inputValue(), 'Test message\n'.repeat(20));
        await tool('Recent Commit Messages').click();
        await previousMessage.first().click();
        await waitFor('reused commit message', async () => await message.inputValue() === 'Initial commit');
        await message.fill('');
        assert.ok(await box('docs/guide folder').isChecked());
        await tool('View as List').click();
        assert.equal(await box('docs/guide folder').count(), 0);
        await tool('View as Tree').click();
        await tool('Collapse All').click();
        assert.equal(await commit.locator('.review-name').count(), 0);
        await tool('Expand All').click();
        await tool('Unversioned Files').click();
        await fileSearch.fill('topic-note');
        assert.equal(await commit.locator('.review-name').count(), 1);
        assert.equal(await box('Changes').isChecked(), true);
        await fileSearch.press('Escape');
        await tool('Next File').click();
        await preview.locator('pre').filter({ hasText: '+unstaged' }).waitFor();
        await tool('Previous File').click();
        await tool('docs/guide/topic-note').press('ArrowDown');
        await preview.locator('pre').filter({ hasText: '+unstaged' }).waitFor();
        assert.deepEqual(f.editorState(), unchanged);
        await preview.getByRole('button', { name: 'Staged', exact: true }).click();
        await preview.locator('pre').filter({ hasText: '-original' }).waitFor();
        await openDiff('file:tracked');
        await page.getByText('tracked (staged)', { exact: true }).first().waitFor();
        await diffLine('original', /^original$/).waitFor();
        await diffLine('modified', /^staged$/).waitFor();
        assert.equal(await diffLine('modified', /^unstaged$/).count(), 0);
        await preview.getByRole('button', { name: 'Remaining', exact: true }).click();
        await openDiff('file:tracked');
        await diffLine('original', /^staged$/).waitFor();
        await diffLine('modified', /^unstaged$/).waitFor();
        await fileSearch.fill('topic-note');
        await tool('Select Active File').click();
        await preview.locator('pre').filter({ hasText: '+unstaged' }).waitFor();
        assert.equal(await fileSearch.inputValue(), '');
        console.log('Verified review layout, tree, navigation, active file reveal and native commit history.');
        assert.deepEqual(f.editorState(), unchanged);
        await preview.getByRole('checkbox', { name: 'Include change 1', exact: true }).click();
        await waitFor('included hunk', () => f.local('show', ':tracked') === 'staged\nunstaged');
        fs.appendFileSync(path.join(f.root, 'tracked'), 'roll this back\n');
        await commit.getByRole('button', { name: 'Refresh', exact: true }).click();
        await commit.locator('[data-key="file:tracked"]').click();
        await preview.locator('pre').filter({ hasText: '+roll this back' }).waitFor();
        await preview.getByRole('button', { name: 'Open in Diff Editor', exact: true }).click();
        await diffLine('original', /^unstaged$/).waitFor();
        await diffLine('modified', /roll.this.back/).waitFor();
        await preview.getByRole('button', { name: 'Roll back change…', exact: true }).click();
        await page.getByRole('button', { name: 'Roll Back', exact: true }).click();
        await waitFor('confirmed working-tree hunk rollback', () => fs.readFileSync(path.join(f.root, 'tracked'), 'utf8') === 'staged\nunstaged\n');
        assert.equal(f.local('show', ':tracked'), 'staged\nunstaged');
        await waitFor('fully checked tracked group', () => box('Changes').isChecked());
        await box('docs/guide/topic-note').click();
        await waitFor('unstaged new file', () => !f.local('ls-files', 'docs/guide/topic-note'));
        await commit.getByRole('button', { name: 'Unversioned Files', exact: true }).click();
        await openDiff('new:docs/guide/topic-note');
        await diffLine('modified', /On.the.topic.branch/).waitFor();
        assert.equal(await editor.locator('.original .view-line').first().innerText().then(s => s.trim()), '');
        await commit.locator('#msg').fill('Review from dedicated Commit view');
        await commit.locator('#commitForm button.main').click();
        await waitFor('commit from dedicated panel', () => f.local('log', '-1', '--format=%s') === 'Review from dedicated Commit view');
        assert.equal(f.local('show', 'HEAD:tracked'), 'staged\nunstaged');
        assert.equal(f.local('ls-tree', '--name-only', 'HEAD', 'docs/guide/topic-note'), '');
        fs.appendFileSync(path.join(f.root, 'tracked'), 'another edit\n');
        await commit.getByRole('button', { name: 'Refresh', exact: true }).click();
        await commit.locator('[data-key="file:tracked"]').click();
        await preview.locator('pre').filter({ hasText: '+another edit' }).waitFor();
        await preview.getByRole('button', { name: 'Roll Back File…' }).click();
        await page.getByRole('button', { name: 'Cancel', exact: true }).click();
        assert.match(fs.readFileSync(path.join(f.root, 'tracked'), 'utf8'), /another edit/);
        await preview.getByRole('button', { name: 'Roll Back File…' }).click();
        await page.getByRole('button', { name: 'Roll Back', exact: true }).click();
        await waitFor('file rollback', () => fs.readFileSync(path.join(f.root, 'tracked'), 'utf8') === 'staged\nunstaged\n');
        const bare = path.join(f.dir, 'review-remote.git');
        f.local('init', '--bare', bare);
        f.local('remote', 'set-url', 'team', bare);
        await box('docs/guide/topic-note').click();
        await waitFor('include one new file', () => isMixed('Unversioned Files'));
        assert.equal(await box('docs/guide/topic-note').isChecked(), true);
        await commit.locator('#msg').fill('Publish reviewed note');
        await commit.getByRole('button', { name: 'Commit and Push…' }).click();
        await waitFor('push to disposable remote', () => f.local('ls-remote', 'team', 'refs/heads/feature').startsWith(f.local('rev-parse', 'HEAD')));
        const parent = f.local('rev-parse', 'HEAD^');
        await commit.getByRole('checkbox', { name: 'Amend last commit' }).check();
        await waitFor('previous commit message', () => commit.locator('#msg').inputValue().then(v => v === 'Publish reviewed note'));
        await commit.locator('#msg').fill('Amended reviewed note');
        await commit.locator('#commitForm button.main').click();
        await waitFor('amended commit', () => f.local('log', '-1', '--format=%s') === 'Amended reviewed note');
        assert.equal(f.local('rev-parse', 'HEAD^'), parent);
        await waitFor('cleared amend message', async () => await commit.locator('#msg').inputValue() === '');
        for (const name of ['tracked', 'docs/guide/topic-note'])
            fs.appendFileSync(path.join(f.root, name), 'bulk selection\n');
        await commit.getByRole('button', { name: 'Refresh', exact: true }).click();
        await box('tracked').waitFor();
        await fileSearch.fill('docs/guide');
        await box('Changes').click();
        await waitFor('include matching folder only', () => box('docs/guide folder').isChecked());
        assert.equal(f.local('diff', '--cached', '--name-only'), 'docs/guide/topic-note');
        await fileSearch.fill('tracked');
        await commit.getByText('1 included outside this filter', { exact: true }).waitFor();
        await fileSearch.press('Escape');
        await box('docs/guide folder').click();
        await waitFor('exclude folder', async () => !(await box('Changes').isChecked()) && !(await isMixed('Changes')));
        assert.equal(f.local('diff', '--cached', '--name-only'), '');
        await commit.getByRole('button', { name: 'Changes', exact: true }).click();
        await box('Changes').click();
        await waitFor('select collapsed Changes', () => box('Changes').isChecked());
        assert.equal(f.local('diff', '--cached', '--name-only'), 'docs/guide/topic-note\ntracked');
        assert.equal(f.local('ls-files', 'untracked'), '');
        await box('Unversioned Files').click();
        await waitFor('select new files independently', () => box('Unversioned Files').isChecked());
        assert.equal(f.local('ls-files', 'untracked'), 'untracked');
        await box('Changes').click();
        await waitFor('clear Changes', async () => !(await box('Changes').isChecked()));
        assert.equal(f.local('diff', '--cached', '--name-only'), 'untracked');
        await box('Unversioned Files').click();
        await waitFor('clear new files', async () => !(await box('Unversioned Files').isChecked()));
        assert.equal(f.local('diff', '--cached', '--name-only'), '');
        assert.match(fs.readFileSync(path.join(f.root, 'tracked'), 'utf8'), /bulk selection/);
        await commit.getByRole('button', { name: 'Changes', exact: true }).click();
        f.local('restore', '--worktree', '--', 'tracked', 'docs/guide/topic-note');
        console.log('Verified independent group checkboxes, collapsed selection and partial inclusion.');
        const multi = path.join(f.root, 'separate-changes.txt');
        const lines = Array.from({ length: 40 }, (_, i) => String(i) + '\n');
        fs.writeFileSync(multi, lines.join(''));
        f.local('add', 'separate-changes.txt');
        lines[2] = 'first edit\n';
        lines[36] = 'second edit\n';
        fs.writeFileSync(multi, lines.join(''));
        await tool('Refresh').click();
        await tool('separate-changes.txt').click();
        await preview.locator('pre').filter({ hasText: '+second edit' }).waitFor();
        await tool('Next Difference').click();
        await preview.locator('.review-current pre').filter({ hasText: '+second edit' }).waitFor();
        await tool('Previous Difference').click();
        await preview.locator('.review-current pre').filter({ hasText: '+first edit' }).waitFor();
        f.local('reset', '-q', 'HEAD', '--', 'separate-changes.txt');
        fs.unlinkSync(multi);
        await tool('Refresh').click();
        await box('Changes').waitFor({ state: 'detached' });
        console.log('Verified difference navigation and filtered folder selection.');
        const amend = box('Amend last commit');
        await message.fill('Keep this draft');
        await amend.check();
        f.local('switch', '-c', 'inspect-amend');
        await tool('Refresh').click();
        await commit.getByText('Commit to inspect-amend', { exact: true }).waitFor();
        assert.equal(await amend.isChecked(), false);
        assert.equal(await message.inputValue(), 'Keep this draft');
        await message.fill('');
        f.local('switch', 'feature');
        await tool('Refresh').click();
        await commit.getByText('Commit to feature', { exact: true }).waitFor();
        console.log('Verified that a checkout clears amend mode and preserves the message draft.');
        // A squash from Log should open the dedicated panel with Git's suggested message.
        const head = f.local('rev-parse', 'HEAD');
        const squash = f.local('commit-tree', f.local('rev-parse', f.original + '^{tree}'), '-p', head, '-m', 'Review squash handoff');
        f.local('branch', 'squash-demo', squash);
        await page.getByText('JetVCS Log', { exact: true }).first().click();
        await files.getByRole('button', { name: 'Back to Log' }).click();
        await view.locator('.toolbar [title="Refresh"]').click();
        await view.locator('.toolbar option[value="squash-demo"]').waitFor({ state: 'attached' });
        await view.locator('.toolbar [title="Merge a branch into the current branch"]').click();
        await view.locator('.dialog select.grow').selectOption('squash-demo');
        await view.locator('.dialog select:not(.grow)').selectOption('squash');
        await view.locator('.dialog').getByRole('button', { name: 'Merge', exact: true }).click();
        await commit.locator('#msg').waitFor();
        await waitFor('squash message in Commit', async () => (await commit.locator('#msg').inputValue()).includes('Review squash handoff'));
        assert.equal(f.local('rev-parse', 'HEAD'), head);
        console.log('Verified panel navigation and squash handoff from Log to Commit.');
        // Stash using the VS Code Git extension. Verify both scoped creation and read-only review.
        const stash = async label => {
            await tool('Stash').click();
            await commit.getByRole('menuitem', { name: label, exact: true }).click();
        };
        await stash('Stash Tracked Changes…');
        await input.waitFor();
        await input.fill('Test JetVCS stash');
        await input.press('Enter');
        await waitFor('VS Code stash creation', () => f.local('stash', 'list').includes('Test JetVCS stash'));
        assert.ok(fs.existsSync(path.join(f.root, 'untracked')));
        await waitFor('stash refresh', async () => await box('Changes').count() === 0);
        await stash('View Stash…');
        await page.locator('.quick-input-list .monaco-list-row').filter({ hasText: 'Test JetVCS stash' }).first().click();
        // The tab label appears before the native multi-diff opens and takes focus.
        // Wait for the actual stash contents or that focus change can dismiss the next menu.
        await page.locator('.tabs-container .tab.active').filter({ hasText: 'Test JetVCS stash' }).first().waitFor();
        await page.locator('.monaco-diff-editor .view-line:visible').filter({ hasText: /^original$/ }).first().waitFor();
        assert.equal(f.local('diff', '--name-only', 'HEAD'), '');
        await stash('Apply Stash…');
        await page.locator('.quick-input-list .monaco-list-row').filter({ hasText: 'Test JetVCS stash' }).first().click();
        await box('Changes').waitFor();
        assert.ok(f.local('stash', 'list').includes('Test JetVCS stash'));
        assert.ok(f.local('diff', '--name-only', 'HEAD'));
        console.log('Verified native VS Code stash, multi-file review and apply.');
        // Exercise the real merge webview in the disposable repository. Never touch the user's Git index.
        f.local('restore', '--staged', '--worktree', '--', '.');
        const conflictPath = path.join(f.root, 'conflict.txt');
        function commitVersion(text) {
            fs.writeFileSync(conflictPath, text + '\n');
            f.local('add', 'conflict.txt');
            f.local('commit', '-m', text);
        }
        commitVersion('base');
        f.local('switch', '-c', 'other-side');
        commitVersion('theirs');
        f.local('switch', '-');
        commitVersion('ours');
        assert.throws(() => f.local('merge', '--no-edit', 'other-side'));
        const stages = f.local('ls-files', '-u');
        assert.ok(stages.includes('conflict.txt'));
        const conflictText = fs.readFileSync(conflictPath, 'utf8');
        await page.keyboard.press('F1');
        await input.fill('>Source Control: Focus on Changes View');
        await page.locator('.quick-input-list .monaco-list-row').filter({ hasText: 'Source Control: Focus on Changes View' }).first().click();
        await page.locator('.part.sidebar').getByText('Merge Changes', { exact: true }).first().waitFor();
        const scmRow = page.locator('.part.sidebar .monaco-list-row').filter({ hasText: 'conflict.txt' }).first();
        await scmRow.hover();
        await page.locator('.part.sidebar .action-label[aria-label^="JetVCS: Resolve Conflicts"]').first().click();
        const logDialog = await waitFor('SCM opens JetVCS Conflicts', async () => {
            for (const frame of page.frames()) {
                const dialog = frame.locator('.dialog.conflicts');
                if (await dialog.locator('tr[data-p="conflict.txt"]').count()) return dialog;
            }
        });
        await logDialog.getByRole('button', { name: 'Close', exact: true }).click();
        await scmRow.hover();
        await scmRow.locator('.action-label[aria-label="JetVCS: Open Merge Editor"]').click();
        await page.locator('.tabs-container .tab').filter({ hasText: 'JetVCS Merge: conflict.txt' }).first().waitFor();
        console.log('Verified SCM conflict list and direct per-file merge action.');
        const mergeEditor = await waitFor('Merge Editor', async () => {
            for (const frame of page.frames()) if (await frame.locator('#merge .m-foot').count()) return frame;
        });
        const footerButton = name => mergeEditor.locator('.m-foot').getByRole('button', { name, exact: true });
        assert.ok(await footerButton('Apply').isDisabled());
        await footerButton('Accept Left').click();
        // Reopening via the palette should preserve in-progress decisions.
        await page.keyboard.press('F1');
        await input.fill('>JetVCS: Open Merge Editor');
        await page.locator('.quick-input-list .monaco-list-row').filter({ hasText: 'JetVCS: Open Merge Editor' }).first().click();
        await mergeEditor.getByTitle('Ignore right', { exact: true }).click();
        assert.ok(await footerButton('Apply').isEnabled());
        await mergeEditor.getByTitle('Undo left', { exact: true }).click();
        assert.ok(await footerButton('Apply').isDisabled());
        await mergeEditor.getByTitle('Undo right', { exact: true }).click();
        await footerButton('Accept Right').click();
        await mergeEditor.getByTitle('Ignore left', { exact: true }).click();
        await footerButton('Cancel').click();
        await page.getByText(/Discard your changes to the merge result/).first().waitFor();
        await page.keyboard.press('Escape');
        await mergeEditor.locator('#merge:not([inert])').waitFor();
        assert.equal(f.local('ls-files', '-u'), stages);
        assert.equal(fs.readFileSync(conflictPath, 'utf8'), conflictText);
        await footerButton('Apply').click();
        await waitFor('staged conflict resolution', () => !f.local('ls-files', '-u'));
        assert.equal(f.local('show', ':conflict.txt'), 'theirs');
        assert.equal(fs.readFileSync(conflictPath, 'utf8'), 'theirs\n');
        console.log('Verified merge decisions, Undo, dirty Cancel confirmation and explicit Apply in VS Code.');
        console.log('Verified dedicated Commit view, inline diff, partial inclusion, confirmed rollback, file exclusion and commit.');
        console.log('Verified inline file comparison, filtering, repeated previews and identical trees.');
        console.log('Verified two-branch selection, both commit ranges, and committed file diff.');
        console.log('Verified branch update, toolbar progress, success and failure cleanup, and preserved workspace.');
    } catch (error) {
        for (const frame of page?.frames() || []) {
            console.error(frame.url().split('?')[0], (await frame.locator('body').innerText({ timeout: 2000 }).catch(() => '')).slice(-1800));
        }
        throw error;
    } finally {
        if (browser) await browser.close();
        if (child?.pid && child.exitCode === null && !child.signalCode) {
            const exited = new Promise(resolve => child.once('close', resolve));
            child.kill();
            await Promise.race([exited, delay(5000)]);
        }
        f.cleanup();
    }
}

if (require.main === module) main().catch(error => { console.error(error); process.exitCode = 1; });

module.exports = { runnerFlags, readDebugPort };
