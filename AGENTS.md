# Contributing to JetVCS with a coding agent

These instructions apply to the entire repository. Read [CONTRIBUTING.md](CONTRIBUTING.md) and the [architecture guide](docs/architecture.md) before changing an unfamiliar area.

## Required workflow

1. Inspect `git status --short` and the relevant code and tests. Preserve unrelated work, including any existing staged changes. Limit changes to the task.
2. Use Node.js 22.13+ on the 22 line or Node.js 24+ and Git. Install the lockfile with `npm ci` in a fresh checkout. Read the hooks before enabling them with `npm run hooks:install`. Never change global Git settings, grant agent trust or override another contributor's hooks.
3. For **every behavior change**, write or update executable tests. For a bug, reproduce the failure with a regression test before fixing it. For a new operation, test success, cancellation and failure, and verify what must remain unchanged. Documentation-only edits require checking examples and links.
4. **Run `npm run lint` after editing code and fix every warning and error.** Run `npm run build` before focused tests so they execute the current TypeScript output. Run the focused tests while iterating, for example `node --test test/commitReviewSafety.test.js`. Hooks provide quick feedback. They do not replace these commands.
5. **Before handing off, run `npm run check` and `git diff --check`.** For extension behavior, webviews, commands, manifest, dependency or packaging changes also run `npm run test:vscode`. `npm run verify` combines both npm checks. Re-run affected checks after the last edit.
6. Keep [guide.md](guide.md) and [changelog.md](changelog.md) current for user-visible changes. Update contributor docs for new scripts, hooks or architectural boundaries. Report the exact commands, results, unresolved risks and any checks you could not run. Never describe a blocked, failed or skipped check as passing.

Do not bypass hooks, weaken coverage thresholds, suppress diagnostics, skip a failing test or change an assertion merely to turn a check green. If a necessary tool is unavailable, state the blocker and run the independent checks.

## Protect contributors and their repositories

- Exercise Git operations only in a disposable repository made by `test/fixture.js` or an equally isolated test. Use local remotes and a temporary VS Code profile. Never use a developer's current branch, index, stashes, GitHub account or installed extension for destructive tests.
- Do not commit, push, publish, install into a normal editor profile, enable an external service or change repository settings without authorization. Never use a force push, hard reset or clean to tidy a contributor's checkout.
- Treat webview messages and repository data as untrusted. Validate the selected repository, operation, refs, paths and snapshots in the host. Pass arguments to Git directly. Use literal repository-relative paths and NUL-delimited output for filenames. Keep tokens, personal paths and private diffs out of logs, prompts, tests and screenshots.
- Recheck after asynchronous prompts. Reject stale or missing targets, preserve unsaved editors, and never broaden a selection. Require explicit confirmation for discard, rollback, history rewriting and sharing. Keep activity feedback and busy-state cleanup correct on success, failure and cancellation.
- Stub only external boundaries such as VS Code, GitHub and language models. Do not send test data to remote models or real hosting services. Preserve keyboard access, VS Code theme tokens, native diff behavior and compatibility aliases.

## Review boundaries

Edit strict TypeScript in `src/lib/` and `src/media/`. Keep styles and icons in `media/`. Never edit or commit generated `dist/` files. Keep the host and webview message types in sync. Validate untrusted data and narrow `unknown` before using it. Never bypass type checking with `any`, `@ts-ignore` or `@ts-nocheck`. Keep development tools out of the VSIX. A new dependency needs a reason, a matching lockfile, a license review and a packaging check. Keep hook commands repository-local, reviewable and independent of untrusted tool input.
