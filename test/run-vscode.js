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
    const topic = f.local('commit-tree', f.local('write-tree'), '-p', f.original, '-m', 'Topic-only change');
    f.local('branch', 'review/topic', topic);
    let child, browser, page;
    try {
        const userData = path.join(f.dir, 'profile');
        const profile = ['--user-data-dir=' + userData, '--extensions-dir=' + path.join(f.dir, 'extensions')];
        fs.mkdirSync(path.join(userData, 'User'), { recursive: true });
        fs.writeFileSync(path.join(userData, 'User', 'settings.json'), JSON.stringify({
            'workbench.startupEditor': 'none', 'git.autofetch': false, 'extensions.autoUpdate': false,
            'window.newWindowDimensions': 'maximized', 'window.dialogStyle': 'custom', 'telemetry.telemetryLevel': 'off'
        }));
        const [cli, ...cliArgs] = resolveCliArgsFromVSCodeExecutablePath(executable, { reuseMachineInstall: true });
        const vsix = path.resolve(__dirname, '../jetgit.vsix');
        execFileSync(cli, [...cliArgs, ...profile, '--install-extension', vsix], { stdio: 'inherit', shell: process.platform === 'win32' });
        child = spawn(executable, [...profile, '--new-window', '--remote-debugging-port=0', '--disable-workspace-trust',
            '--skip-welcome', '--skip-release-notes', '--disable-updates', f.root], { stdio: 'ignore' });
        const portFile = path.join(userData, 'DevToolsActivePort');
        await waitFor('VS Code debugging port', () => fs.existsSync(portFile));
        const [port] = fs.readFileSync(portFile, 'utf8').split(/\r?\n/);
        browser = await chromium.connectOverCDP('http://127.0.0.1:' + port);
        page = await waitFor('VS Code workbench', () => browser.contexts()[0].pages().find(p => p.url().includes('workbench.html')));
        page.setDefaultTimeout(20000);
        await page.locator('.monaco-workbench').waitFor();
        await page.keyboard.press('F1');
        const input = page.locator('.quick-input-widget input').first();
        await input.fill('>JetGit: Open Log');
        await page.locator('.quick-input-list .monaco-list-row').filter({ hasText: 'JetGit: Open Log' }).first().click();
        const view = await waitFor('JetGit branch list', async () => {
            for (const frame of page.frames()) {
                if (await frame.locator('.b-item .nm').count()) return frame;
            }
        });
        await page.getByText('JetGit Log', { exact: true }).first().waitFor();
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
            const animation = await pull.locator('.spin').evaluate(node => getComputedStyle(node).animationName);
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
        const subjects = view.locator('#rows .st-txt');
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
        await input.fill('>JetGit: Open Commit');
        await page.locator('.quick-input-list .monaco-list-row').filter({ hasText: 'JetGit: Open Commit' }).first().click();
        const commit = await waitFor('dedicated Commit view', async () => {
            for (const frame of page.frames()) if (await frame.locator('.review-name:visible').count()) return frame;
        });
        await page.getByText('JetGit Commit', { exact: true }).first().waitFor();
        assert.equal(await commit.locator('.tab, #log').count(), 0);
        const preview = commit.getByRole('region', { name: 'Change preview' });
        await commit.locator('[data-key="file:tracked"]').click();
        await preview.locator('pre').filter({ hasText: '+unstaged' }).waitFor();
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
        await preview.locator('pre').filter({ hasText: '+unstaged' }).waitFor();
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
        // A squash from Log should open the dedicated panel with Git's suggested message.
        const head = f.local('rev-parse', 'HEAD');
        const squash = f.local('commit-tree', f.local('rev-parse', f.original + '^{tree}'), '-p', head, '-m', 'Review squash handoff');
        f.local('branch', 'squash-demo', squash);
        await page.getByText('JetGit Log', { exact: true }).first().click();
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
        if (child && child.exitCode === null) {
            const exited = new Promise(resolve => child.once('close', resolve));
            child.kill();
            await Promise.race([exited, delay(5000)]);
        }
        f.cleanup();
    }
}

main().catch(error => { console.error(error); process.exitCode = 1; });
