# JetVCS 0.9.0 adversarial review

The review started from [d7db95f](https://github.com/cmyker/JetVCS/commit/d7db95f3c2e92528e5e379875c6d564db9799505). Independent reviewers started without the implementation conversation. They looked for cases where the file, branch, destination or draft that changed differed from the one the user selected.

The tests use disposable Git repositories and local remotes. They change state while a prompt is open and check the resulting refs, index and file contents. GitHub calls and model responses are simulated. The packaged extension runs separately in an isolated VS Code profile.

## Findings and fixes

| What could go wrong | What changed | Regression tests |
| --- | --- | --- |
| A branch disappeared from an open Log. Checkout could restore a same-named file and silently discard edits. | Validate the full ref and commit, then use a branch-only switch. Handle tags separately. | [Branch actions](../test/provider.test.js) |
| Push could publish to the first remote alphabetically and replace the configured upstream. | Resolve the configured destination, ask when ambiguous and recheck the selected ref and destination. Stop a rejected push retry after a checkout. | [Local remotes](../test/provider.test.js) |
| Another client committed or switched branches while Undo, Reset, message editing or a rebase plan was open. The operation could rewrite the wrong history. | Check repository, branch and HEAD again after prompts, including when two branches point to the same commit. | [History actions](../test/historySafety.test.js) |
| Fixup or Squash Into Parent could rewrite a published parent when only the child looked unpublished. | Check the oldest affected commit against local remote-tracking refs. Always ask before Fixup. | [Publication checks](../test/historySafety.test.js) |
| Editing a file without renaming it during initial GitHub sharing could publish unreviewed content. | Recheck status, index entries and working file metadata before staging. | [Initial share](../test/github.test.js) |
| The source branch moved while Merge was open. | Check both ends of the merge and merge the reviewed source commit. | [Merge dialog](../test/provider.test.js) |
| A delayed suggestion or commit reply replaced a newer draft or affected another view. | Match the requesting view, repository, branch, HEAD and draft revision. | [Message drafts](../test/draftSafety.test.js) |
| After an insertion or deletion, selecting one change could stage, unstage or roll back an identical block elsewhere. | Recalculate the starting line when applying an isolated hunk in either direction. | [Repeated blocks](../test/commitReviewSafety.test.js) |
| Refreshing file history in a nested or external repository could show the parent repository instead. | Retain the selected file's repository while it remains available. Clear stale filters when it disappears. | [File history](../test/views.test.js) |
| A date filter could return rows that appeared to be outside the chosen interval. | Display the committer date used by the Git filter. Preserve author identity. | [Log dates](../test/git.test.js) |

## Follow-up review

A second review found a pre-existing Force Push race and two regressions introduced during the repairs. Each was reproduced before the fix.

- A fetch while confirming Force Push could allow a newer remote commit to be overwritten. [Push tests](../test/provider.test.js) check that the lease stays tied to the previously known commit, including after an amend.
- Merging by commit ID lost the branch name in the default message. [Merge tests](../test/provider.test.js) check the message generated with Git's branch description.
- A directory check rejected staged submodules during sharing. [Sharing tests](../test/github.test.js) cover an unchanged submodule and a checkout that moves during confirmation. Rollback still refuses directories.

## Verification and limits

Use the [contributor instructions](../CONTRIBUTING.md) to install dependencies. Run `npm run check` for lint, compilation, tests and coverage, then `npm run test:vscode` for the packaged extension.

Publication checks use locally known remote refs. Fetch before reviewing a rewrite. A file snapshot can detect changes across a prompt, but it cannot lock other Git clients out of the repository. Initial sharing creates the empty GitHub repository and local remote before the file confirmation. Cancelling or detecting a change at that point leaves those two in place.
