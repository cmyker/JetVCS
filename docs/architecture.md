# JetVCS architecture

JetVCS runs as JavaScript in the VS Code extension host. Git comes from the user's environment. There is no compilation step, local server or application database. The Log, Commit, sidebar and merge editor are HTML webviews. They exchange messages with the host and use VS Code theme variables and the bundled Codicons font.

## Find a workflow

| Responsibility | Implementation | Start testing in |
| --- | --- | --- |
| Commands, view registration, compatibility aliases and workspace selection | `lib/extension.js` | `test/extension.test.js` |
| Refresh, dispatch, repository selection, dialogs and progress | `lib/provider.js`, `media/main.js` | `test/views.test.js`, `test/provider.test.js` |
| Git processes, log, status, paths, operations and rebase plans | `lib/git.js`, `lib/seqeditor.js` | `test/git.test.js` |
| Commit graph, filters and multi-commit inspection | `lib/graph.js`, `media/logFilters.js`, `lib/commitRange.js`, `lib/commitMessages.js` | `test/graph.test.js`, `test/logFilters.test.js`, `test/commitRange.test.js` |
| Branch comparison and read-only revision URIs | `lib/git.js`, `RevFileSystem` in `lib/provider.js` | `test/branchDiff.test.js`, `test/revisions.test.js` |
| Inactive branch updates | `lib/updateBranch.js`, `lib/updateSelected.js` | `test/updateBranch.test.js`, `test/updateSelected.test.js` |
| Whole-file and hunk actions | `lib/commitReview.js`, `media/commitReview.js` | `test/commitReview.test.js`, `test/commitReviewSafety.test.js` |
| Conflicts and line mapping | `lib/mergetool.js`, `lib/diff3.js`, `lib/editorSafety.js`, `media/merge.js` | `test/mergeEditor.test.js`, `test/diff3.test.js` |
| Commit suggestions and GitHub sharing | `lib/message.js`, `lib/github.js`, `lib/provider.js` | `test/message.test.js`, `test/github.test.js` |
| Packaged UI, real VS Code commands and native diffs | `package.json` and `media/` | `test/run-vscode.js` |
| Automated checks | `eslint.config.mjs`, `scripts/`, `.githooks/` | `test/hooks.test.js`, `test/package.test.js` |

## From a checkbox to Git

1. On activation the host registers one provider for the three main views. Each webview announces `ready`. A refresh discovers Git roots and sends state for the selected repository. Commit can refresh without loading the graph. Background filesystem events are coalesced.
2. A checkbox sends the repository root and selected status entries. The provider checks the active root and serializes mutating commands. A modal reply belongs to the requesting view. Closing the view cancels pending requests.
3. `setReviewInclusion` checks current index and working-tree metadata and rejects selections that would stage or reset related paths implicitly. File selection operates on the real Git index. Unchecking a file preserves working contents. For text hunks, the host recomputes a patch and matches its digest before applying it.
4. Rollback restores a tracked working copy from the index. The host checks for unsaved documents, replaced paths and stale previews. The sidebar also offers deletion of untracked files with confirmation. A snapshot check reduces races, but separate Git and filesystem operations are not a transaction. If a command fails, inspect the refreshed state before retrying.
5. The provider releases the busy state and requests a refresh even on errors. For new operations, include a failure test that verifies the next action can proceed.

## Comparisons and conflicts

`Branch changes` uses the common ancestor as the left side. `Branch tips` compares the selected snapshots directly. Keep direction explicit in labels, status letters and editor URIs. The revision provider returns raw bytes, uses immutable Git objects for staged previews and bounds the cache by byte size and entry count. Named refs and the index are read again when requested.

The merge editor reads the three conflict stages. It combines independent edits, keeps overlapping decisions reversible and verifies the original conflict stages and working file before writing. A failed stage attempts to restore the prior file only when it is safe. Resolution does not automatically finish an interrupted rebase or merge.

Inactive branch updates fetch a temporary ref, recheck the selected branch and upstream, and permit a fast-forward only. They must leave the checked-out branch, other worktrees, index, local edits and `FETCH_HEAD` intact. A multi-branch operation reports outcomes separately.

## Test boundaries

`test/fixture.js` creates a local upstream and clone under a temporary directory. It clears inherited Git variables and disables global configuration in the test process. Register `t.after(f.cleanup)` immediately. Keep Node's default process isolation between test files. `test/vscode.js` replaces the editor API only while importing the extension. Supply the minimal host objects the workflow needs. Prefer assertions against actual refs, file bytes and staged content.

`test/run-vscode.js` launches an independent profile with its own extension directory. The test drives that instance over a temporary debugging port and checks Git state after UI actions. Never point it at a personal browser or VS Code session. Keep editor-only checks separate from the Node coverage metric.
