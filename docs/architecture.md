# JetVCS architecture

JetVCS uses strict TypeScript for the extension host and webview scripts. Git comes from the user's environment. There is no local server or application database.

## From TypeScript to VS Code

- `npm run build` compiles `src/` into `dist/` using the pinned TypeScript compiler and [tsconfig.json](../tsconfig.json). Type errors stop emission. Source maps support local debugging.
- VS Code loads `dist/lib/extension.js` as a CommonJS module. The Git sequence editor runs as a separate Node process next to the compiled Git module.
- The webviews load classic browser scripts from `dist/media/` and CSS and icons from `media/`. Keep imports in browser scripts type-only via `import('…')` type queries. A runtime import would introduce a module loader that the webview does not have.
- [Provider types](../src/lib/providerTypes.d.ts) and [webview declarations](../src/media/webview.d.ts) describe the messages and state shared by the two sides. Validate incoming messages and Git state at runtime even when TypeScript accepts a payload.
- The package check derives its script list from the TypeScript sources. It rejects missing or unexpected output, including obsolete compiled files. Source maps, TypeScript, tests and build tools stay out of the VSIX.

## Find a workflow

| Responsibility | Implementation | Start testing in |
| --- | --- | --- |
| Commands, view registration, compatibility aliases and workspace selection | `src/lib/extension.ts` | `test/extension.test.js` |
| Refresh, dispatch, repository selection, dialogs and progress | `src/lib/provider.ts`, `src/media/main.ts` | `test/views.test.js`, `test/provider.test.js` |
| Git processes, log, status, paths, operations and rebase plans | `src/lib/git.ts`, `src/lib/seqeditor.ts` | `test/git.test.js` |
| Commit graph, filters and multi-commit inspection | `src/lib/graph.ts`, `src/media/logFilters.ts`, `src/lib/commitRange.ts`, `src/lib/commitMessages.ts` | `test/graph.test.js`, `test/logFilters.test.js`, `test/commitRange.test.js` |
| Branch comparison and read-only revision URIs | `src/lib/git.ts`, `RevFileSystem` in `src/lib/provider.ts` | `test/branchDiff.test.js`, `test/revisions.test.js` |
| Inactive branch updates | `src/lib/updateBranch.ts`, `src/lib/updateSelected.ts` | `test/updateBranch.test.js`, `test/updateSelected.test.js` |
| Whole-file and hunk actions | `src/lib/commitReview.ts`, `src/media/commitReview.ts` | `test/commitReview.test.js`, `test/commitReviewSafety.test.js` |
| Conflicts and line mapping | `src/lib/mergetool.ts`, `src/lib/diff3.ts`, `src/lib/editorSafety.ts`, `src/media/merge.ts` | `test/mergeEditor.test.js`, `test/diff3.test.js` |
| History rewrites and publication checks | `src/lib/provider.ts`, `src/lib/git.ts` | `test/historySafety.test.js`, `test/provider.test.js` |
| Commit suggestions, drafts and GitHub sharing | `src/lib/message.ts`, `src/media/draft.ts`, `src/lib/github.ts`, `src/lib/provider.ts` | `test/message.test.js`, `test/draftSafety.test.js`, `test/github.test.js` |
| Packaged UI, real VS Code commands and native diffs | `package.json`, `src/media/` and `media/` | `test/run-vscode.js` |
| Automated checks | `eslint.config.mjs`, `scripts/`, `.githooks/` | `test/hooks.test.js`, `test/package.test.js` |

## From a checkbox to Git

1. On activation the host registers one provider for the three main views. Each webview announces `ready`. A refresh discovers Git roots and sends state for the selected repository. Commit can refresh without loading the graph. Background filesystem events are coalesced.
2. A checkbox sends the repository root and selected status entries. The provider checks the active root and serializes mutating commands. A modal reply belongs to the requesting view. Closing the view cancels pending requests.
3. `setReviewInclusion` checks current index and working-tree metadata and rejects selections that would stage or reset related paths implicitly. File selection operates on the real Git index. Unchecking a file preserves working contents. For text hunks, the host recomputes a patch and matches its digest before applying it.
4. Rollback restores a tracked working copy from the index. The host checks for unsaved documents, replaced paths and stale previews. The sidebar also offers deletion of untracked files with confirmation. A snapshot check reduces races, but separate Git and filesystem operations are not a transaction. If a command fails, inspect the refreshed state before retrying.
5. The provider releases the busy state and requests a refresh even on errors. For new operations, include a failure test that verifies the next action can proceed.

For a single hunk, earlier changes in the patch may shift the destination line into an identical block elsewhere. Start the isolated patch at the source position for the requested direction. Keep the original line counts. The repeated-block tests exercise both forward and reverse application.

The host sends generated messages and commit acknowledgements back to the requesting view. The webview matches the repository, HEAD and draft revision before replacing text. A stale reply must leave a newer edit intact.

## Comparisons and conflicts

`Branch changes` uses the common ancestor as the left side. `Branch tips` compares the selected snapshots directly. Keep direction explicit in labels, status letters and editor URIs. The revision provider returns raw bytes, uses immutable Git objects for staged previews and bounds the cache by byte size and entry count. Named refs and the index are read again when requested.

The merge editor reads the three conflict stages. It combines independent edits, keeps overlapping decisions reversible and verifies the original conflict stages and working file before writing. A failed stage attempts to restore the prior file only when it is safe. Resolution does not automatically finish an interrupted rebase or merge.

Inactive branch updates fetch a temporary ref, recheck the selected branch and upstream, and permit a fast-forward only. They must leave the checked-out branch, other worktrees, index, local edits and `FETCH_HEAD` intact. A multi-branch operation reports outcomes separately.

## Test boundaries

The [adversarial review of 0.9.0](review-0.9.0.md) maps failure scenarios to regression tests and describes the limits of the checks.

`test/fixture.js` creates a local upstream and clone under a temporary directory. It clears inherited Git variables and disables global configuration in the test process. Register `t.after(f.cleanup)` immediately. Keep Node's default process isolation between test files. `test/vscode.js` replaces the editor API only while importing the extension. Supply the minimal host objects the workflow needs. Prefer assertions against actual refs, file bytes and staged content.

`test/run-vscode.js` launches an independent profile with its own extension directory. The test drives that instance over a temporary debugging port and checks Git state after UI actions. Never point it at a personal browser or VS Code session. Keep editor-only checks separate from the Node coverage metric.
