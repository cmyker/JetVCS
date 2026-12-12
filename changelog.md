# JetVCS changelog

## Unreleased

- Keep checkout from restoring a same-named file when a branch disappears. Resolve branch and tag names separately.
- Apply individual changes to the selected block when identical lines appear elsewhere in the file.
- Confirm branch and tag push destinations, preserve upstream settings and stop a rejected push retry if the branch changes.
- Protect Force Push against background fetches during confirmation, including after an amend.
- Recheck merge and history targets after prompts. Confirm Fixup and check whether the parent commit was published.
- Stop the initial GitHub push if a file changes during confirmation. Keep late commit suggestions and commit results from overwriting newer drafts.
- Keep file history on its nested or external repository. Show the same committer date that Git uses to filter the Log.

## 0.9.0

- Migrate the extension host and webviews to strict TypeScript and add a VS Code launch configuration for debugging.
- Keep Git commands tied to the selected workspace repository. Recheck files and the active branch before acting on a delayed confirmation.
- Preserve partial staging, literal filenames, file modes and renamed paths. Refuse stale rollback, discard and conflict resolutions when files or unsaved editors have changed.
- Preserve binary diffs and line endings, ask which version to use for line-ending-only conflicts and bound the read-only revision cache.
- Correct filtered history membership, date ranges beyond 2038, merge file lists, dependent multi-reverts and stale interactive rebase plans.
- Add contributor and agent instructions, automatic lint hooks, CI checks, Git and editor regression tests, coverage requirements and VSIX validation.

## 0.8.1

- Updated the JetVCS icon, Activity Bar, panel names, merge editor, progress messages and documentation.
- Restored working-file actions in diff tabs opened by earlier versions.

## 0.8.0

- Renamed the extension to JetVCS. The new ID is `cmyker.jetvcs`. Existing pull and smart commit settings, command shortcuts and revision links remain readable.
- Select several commits to review their full messages and changed files. Open a combined diff for a chain of commits or review disconnected changes separately.
- Open the three-way merge editor directly from Source Control or the Command Palette. Resolve each side independently, undo decisions and confirm before discarding a changed result with Cancel.
- Apply checks for stale conflicts and unsaved edits before saving and staging the resolved file.

## 0.7.0

- Filter the Log by date, path, case, and regular expression. Pin favorite branches, compare with the current branch, and update multiple inactive branches with progress and per-branch results.
- Review changes in a searchable tree or list. Include a folder or just the matching files, jump to the active editor file, and navigate files and differences with the keyboard or toolbar.
- Resize the Commit file list, reuse a recent commit message, and open VS Code’s built-in stash actions and diff editor. Switching branches clears Amend.
- Use VS Code icons, theme colors, and focus indicators. Keep the changed-file badge on Commit and the sidebar.

## 0.6.0

- Select or clear all tracked changes and unversioned files independently, even when either group is collapsed.
- Keep checked files in the list and show each partially staged file once. Review staged and remaining edits and toggle individual text changes with checkboxes.

## 0.5.2

- Right-click a file in Commit to open its changes in the VS Code diff editor. Single-click still shows the inline preview.
- Keep staged and unstaged comparisons distinct when reopening a diff after staging changes.

## 0.5.1

- Separate Log and Commit in the bottom panel. Move Pull, Push and repository selection to the Log toolbar. Keep the tab switcher in the sidebar.

## 0.5.0

- Add a dedicated Commit panel for reviewing local diffs, including or excluding files and text hunks, rolling back unstaged edits, and committing staged changes.

## 0.4.4

- Review file changes from the branches’ common ancestor, with the same revisions used in the file list and editor. Swap direction or choose Branch tips for a direct comparison.

## 0.4.3

- Show changed files by folder when comparing branches. Switch between Tree and List in the comparison header.

## 0.4.2

- Browse and filter changed files inside the Log panel when comparing branches. The list stays open as you preview each diff in the editor.

## 0.4.1

- Show unique commit counts for both branches and open on the side with changes when the other side is empty. Tracking-arrow tooltips identify the upstream.

## 0.4.0

- Select two branches to compare their commit histories in the Log, swap direction, or open a committed file diff.

## 0.3.2

- Show a rotating spinner and the branch name in the toolbar while **Update** runs.

## 0.3.1

- Rename the inactive branch action to **Update** and show the tracked and selected branch names in its tooltip.

## 0.3.0

- Update inactive local branches from their configured upstream through the Log branch menu.
- Introduce a separate extension ID and development tooling.

## 0.2.11

- Commit tab: clicking (or right-clicking) a file in Changes / Staged Changes / Merge Changes now marks it as selected, and the selection stays after the list refreshes.
- Badge: the changed-file count on the extension icon updates while the view is hidden (only `git status` runs then, not the whole log), and is shown right away when the view opens again.

## 0.2.10

- AI commit message: the first generation after VS Code starts no longer falls back to the file-list template. It waits for model providers (Copilot etc.) to finish registering their models instead of taking the first, empty or small-models-only list, and if the chosen model refuses the request (not enabled, quota) it tries the next strongest one.

## 0.2.9

- AI commit message: describes **what the change is for** instead of listing edited files. The model now sees each change together with its whole enclosing function (lock files and build output are left out), new untracked files with their content, and the branch name; a stronger chat model is preferred over mini/flash ones, and file-list subjects in the history are no longer copied as examples.
- AI commit message: when no model is available, a warning says why (e.g. not signed in to Copilot) instead of silently filling in a file-list template; the fallback is now a one-line starting point without a per-file body.
- Pull / Push: the button shows a spinner and "Pulling…" / "Pushing…" while it runs, and both buttons are disabled until it finishes.
- Commit: committed files leave Changes / Staged right away instead of after the push.
- Log: the details pane only appears once a commit is selected, leaving the full width to the log otherwise.

## 0.2.8

- New: **Reveal in Finder** in the editor context menu (extension submenu) opens the current file in Finder / File Explorer.
- Details: the details pane can be dragged wider (it always leaves the log at least ~320px instead of being capped at half the view).
- Changes: file names keep their full width (up to 75% of the row) instead of being truncated before the folder path.

## 0.2.7

- New: the Git view **adapts its layout to the available width** so the commit list always stays readable: three columns when there is room, the branch list **slides over the log** (⎇ Branches) at medium widths, and the vertical side-bar layout when narrow. The ⎇ button can also hide the branch column in the wide layout; the details pane never takes more than half the view.
- New: **branch folders** — prefixed branches (`claude/…`, `feature/…`) are grouped into collapsible folders with a count; large folders start collapsed, the one with the current branch starts open.
- New: **List / Tree** switch for Changes and Staged Changes in the Commit tab; in Tree view folders have their own Stage / Unstage / Discard actions.
- Log: the graph squeezes its lanes (max ~120px) instead of taking the subject's space; `origin/x` next to local `x` (and `origin/HEAD`) fold into one badge; at most 2 badges per row and they shrink before the subject; compact dates (`Today 17:13`, `09/10 18:59`); the Author column gives way first, then hides when the log is narrow.
- Details: one compact meta line (hash · author · date, click the hash to copy it); long commit messages are folded with **Show more**, so the changed files stay in view.
- Commit tab: the message box and Commit button are always on top of the change list (also in a wide panel) and grow with the message instead of filling the height.
- New: **Push rejected** (remote has new commits) offers Merge or Rebase, then pushes again (your `cmykerJetVCS.pullStrategy` is offered first), like JetBrains.
- Toolbar: removed the duplicate Pull / Push buttons (they stay in the tab bar on every tab).

## 0.2.6

- New: colored **file type chips** (TS, JS, PY, CSS, `{}`…) next to every file in Changes / Staged Changes and in commit details, so languages are easy to tell apart.
- New: the extension icon (activity bar and panel tab) shows a **badge with the number of changed files** (Changes + Staged); the tooltip splits the two.
- Perf: committing large change sets is much faster — the "anything staged?" check uses `git diff --cached --quiet` instead of a full numstat, stage / unstage / discard of many files pass paths via stdin (no huge command lines), overlapping refreshes are coalesced, the author list (`shortlog --all`) is cached, and the Changes list renders the first 300 files per section with a "Show more" button.

## 0.2.5

- New: **Share Project on GitHub**. When the repository has no remote, Push becomes **Share**: pick the owner (you or an organization), repository name, **Private / Public**, remote name and description; JetVS creates the GitHub repository, adds the remote, offers an initial commit if there is none, and pushes with upstream. Also available from the command palette, the commit balloon, and the "No Git repository" screen (runs `git init` first).

## 0.2.4

- Fix: images and other binary files (PDF, media…) can be opened from the Commit tab and from commit history; image changes open as a side-by-side image diff.

## 0.2.3

- Fix: commit details and the merge banner showed the word "null" (e.g. under a commit subject without a body).
- Fix: in the vertical layout on a short side bar, the details pane could push the log out of view.

## 0.2.2

- **Open File** button in the editor title of extension diff / revision editors: opens the working file at the line you are viewing (mapped through later edits). Shown only when the file exists in the current branch.

## 0.2.1

- Editor context menu **JetVCS ›** Show Git History for Selection (`git log -L`, log filtered to those commits), Show Local History for Selection (VS Code local history entries that changed the selected lines), Show Git History for File.
- Commit details: **↗** opens the current file at the lines that commit changed (tracked through later edits); shown only when the file exists in the current branch.

## 0.2.0

- **Merge**: Merge… dialog (branch picker, `--no-ff`, `--ff-only`, `--squash`, `--no-commit`, `--no-verify`, `--allow-unrelated-histories`, `-m`) from the toolbar, branch menu and `JetVCS: Merge…`.
- **Conflicts**: Conflicts dialog with Accept Yours / Accept Theirs / Merge…, and a three-pane merge window (Your version | Result | Changes from) with per-change apply/ignore, apply all non-conflicting, F7 navigation and an editable result.
- **Commit tab**: VS Code-style Merge Changes / Staged Changes / Changes with hover actions; compact message box with ✨ generate (staged changes, or all changes when nothing is staged) and a split Commit ▾ button (Commit and Push, Amend); offer to stage all when nothing is staged (`cmykerJetVCS.smartCommit`).
- **Push / Pull** always visible in the tab bar with ahead/behind counts; "Committed — Push" notification after a commit.
- **Log**: changed files as List or Tree; vertical (side bar) layout with details below the log (3/4 height, resizable), branch drawer, compact rows with relative dates, long branch names truncated with `+N` overflow.
- New icon.

## 0.1.0

- Initial release: Git log with graph, branches, commit details, commit context menu actions, commit tab with AI message generation.
