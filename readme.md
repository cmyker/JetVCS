# JetVCS

JetVCS is a Git tool window for VS Code. Use **JetVCS Log** for branches and history and **JetVCS Commit** for local changes. Open either panel from the bottom bar or run **JetVCS: Open Log** or **JetVCS: Open Commit** from the Command Palette.

## Review and commit local changes

Open **JetVCS Commit** in the bottom panel or run **JetVCS: Open Commit**. Check **Changes** to include all tracked edits. **Unversioned Files** has a separate checkbox for new files. Each group works when collapsed. Click its arrow to show or hide individual files.

Use the **Tree** or **List** button to change the layout. In the tree, check a folder to include its contents. Type a path or filename in **Filter files** to narrow the list. While filtering, group checkboxes affect only matching files. The panel counts staged files outside the filter because the commit includes those too.

Checkboxes stage or unstage changes in Git immediately. A dash means some changes are included. Click a mixed checkbox to include the rest, then click again to clear the selection. Clearing a checkbox leaves the working files intact. Commit uses the Git index, including edits staged elsewhere.

Select a file for an inline preview. A partially staged file appears once. Switch between **Remaining** and **Staged** to review each part. Check or uncheck individual text changes in the preview. **Roll Back File…** and **Roll back change…** restore unstaged tracked edits from the index after confirmation.

Use **Previous File** and **Next File** to move through visible files. Use **Previous Difference** and **Next Difference** to step through changes in the preview. With a filename focused, **↑** and **↓** navigate files, **Space** toggles inclusion, and **Enter** opens the full diff. **Select Active File** finds the file open in the editor and clears the file filter. Drag the divider to resize the list or double-click it to restore the default.

Right-click a file and choose **Open Changes in Diff Editor** for a full-size VS Code diff. **Open File** opens the working copy directly. Enter a message and choose **Commit** or **Commit and Push…**. Select **Amend last commit** to amend. File previews and commits use saved changes.

Use the history button beside **Amend last commit** to reuse a message from the last 30 commits. Press **Esc** in the picker to keep your draft. Switching branches or moving HEAD clears Amend.

## Work with stashes

Open **Stash** in **JetVCS Commit** to use the built-in VS Code Git extension. Choose tracked changes, staged changes, or changes including untracked files. **View Stash** opens the files in VS Code’s multi-file diff editor. **Apply Stash** restores changes and keeps the entry. **Pop Stash** removes the entry after a successful restore.

## Find commits and branches

In **JetVCS Log**, use **Match Case** or **Use Regular Expression** to refine a message search. Regular expressions use Git’s extended syntax. **Filter by Date or Path** accepts inclusive local commit dates and a literal file or folder path relative to the repository root. **Clear Log Filters** keeps the branch, comparison, or file history you were viewing.

Hover over a branch and click its star to pin it above the other branches in its group. Favorites are saved per repository in the current workspace. Use **Shift+F10** on a focused branch to open its menu, then use the arrow keys and **Enter** to choose an action.

## Review several commits

In **JetVCS Log**, Shift-click to select a range or use ⌘-click on macOS and Ctrl-click on Windows or Linux to select individual commits. The details pane shows changed files and the full message, author, date and revision for each selection. Click a file to open the native VS Code diff.

For consecutive commits, JetVCS compares the first parent of the oldest selected commit with the newest selected commit. Edits that cancel each other out disappear from that comparison. Gaps and forks get separate comparisons so a skipped commit cannot silently enter the diff. A short hash beside a filename identifies the end of its comparison. Merge commits use their first parent.

## Resolve conflicts

In VS Code **Source Control**, choose **JetVCS: Resolve Conflicts…** or right-click a file under **Merge Changes** and choose **JetVCS: Open Merge Editor**. The Command Palette also offers both commands.

The left pane shows your version and the right pane shows the incoming version. The center starts with nonconflicting changes applied. Accept or ignore each side of a conflict. Accepting both keeps the left text followed by the right text. Undo a choice with the return arrow. You can also edit the result and mark the block resolved.

**Apply** saves and stages the file after all changes are resolved. It checks for changes to the file, the conflict stages and unsaved editor text. **Cancel** asks before discarding edits. Closing the editor tab directly discards the preview.

## Update a local branch while you work

In **Log → Local**, right-click an inactive branch such as `main` and choose **Update**. JetVCS fetches the configured upstream and fast-forwards the selected branch. You can keep editing the current branch with files partially staged or untracked.

To update several branches, hold **⌘** on macOS or **Ctrl** on Windows/Linux while selecting local branches. Right-click a selected branch and choose **Update Selected**. JetVCS shows progress in the toolbar and reports each result under **Show Details**. Checked-out branches, including those in other worktrees, are skipped.

An up-to-date or locally ahead branch needs no change. If the branches have diverged, JetVCS reports that you need to choose how to integrate them. Configure a tracking branch to enable the action. If another worktree holds the branch, JetVCS reports its path so you can update it there. **Pull** on the active branch still follows the configured pull strategy.

## Compare two branches

To compare with your current branch, right-click another branch and choose **Compare with Current** or **Show Files Diff with Current**.

To compare any two branches in **Log**, click the first branch, then hold **⌘** on macOS or **Ctrl** on Windows/Linux and click the second. Right-click either selected branch and choose **Compare Branches**. The comparison shows how many commits each branch has that the other lacks. It opens on the second branch unless only the first has unique commits. Use **Swap Branches** to inspect the opposite direction. The arrows beside a branch name measure its relationship to its configured upstream. **Show Files Diff** opens a folder tree of changed files in the JetVCS panel. **Branch changes** shows what the reviewed branch changed since its common ancestor with the other branch. From the branch menu, JetVCS reviews the checked-out branch if selected, otherwise the second selection. From the commit comparison it reviews the branch in the heading. Use **Swap Branches** to review the other side, or choose **Branch tips** for a direct snapshot comparison. Expand or collapse folders, or choose **List** for full paths. JetVCS remembers your layout choice. Click a file to preview its committed diff in the editor. The list stays open so you can filter paths and review the next file. Choose **← Log** or press **Esc** in the list to return. Local branches and remote-tracking branches can be compared without checking them out.

## Included tools

- **JetVCS Log**: commit graph, branch tree (local / remote / tags), commit details + changed files (click = diff), search by text or hash, filter by branch / user.
- **Commit context menu**: Copy Revision, Create Patch, Cherry-Pick, Checkout Revision, Show Repository at Revision, Compare with Local, Self-Review with AI, Reset (soft/mixed/hard/keep), Revert, Undo Commit, Edit Message (F2), Fixup, Squash Into, Drop, Squash Commits, Interactive Rebase, Push All up to Here, New Branch, New Tag, Go to Child/Parent (←/→).
- **Branch context menu**: Checkout, New Branch from, Merge into current, Rebase onto, Pull, Push, Force Push (with lease), Rename, Delete.
- **Sidebar Commit tab**: VS Code-style *Merge Changes / Staged Changes / Changes* sections with hover actions (stage `+`, unstage `−`, discard `↩`, open file), partially staged files shown in both; committing with nothing staged offers to stage all (`cmykerJetVCS.smartCommit`); Commit / Commit and Push / Amend, **✨ Generate** commit message (VS Code Language Model API, e.g. Copilot; falls back to a heuristic).
- **Merge…** (toolbar / branch menu / `JetVCS: Merge…`): pick a branch and options (`--no-ff`, `--ff-only`, `--squash`, `--no-commit`, `--no-verify`, `--allow-unrelated-histories`, `-m`).
- **Conflicts** (JetBrains-style): when merge / pull / rebase / cherry-pick / revert stops on conflicts, a Conflicts dialog lists files with Yours / Theirs status and **Accept Yours**, **Accept Theirs**, **Merge…**. Merge… opens a three-pane merge window (Your version | Result | Changes from) with »/«/× per change, apply all non-conflicting changes, F7 / Shift+F7 navigation, editable result, Accept Left / Accept Right / Apply. Deleted-vs-modified and binary files get a keep/delete or yours/theirs choice.
- Conflict banner with Resolve… / Continue / Skip / Abort for rebase, cherry-pick, merge, revert.
- Commit details: changed files as **List** or **Tree** (grouped by directory).

Setting: `cmykerJetVCS.pullStrategy` (`merge` | `rebase` | `ff-only`).

## Development and installation

Upgrading from JetGit 0.7 or earlier? Install the new package, remove the old `cmyker.jetgit` extension and reload VS Code. JetVCS reads your previous pull strategy and smart commit settings until you set them under `cmykerJetVCS`. Existing command shortcuts and revision URIs have compatibility aliases. VS Code stores panel layouts, drafts and branch favorites by extension ID, so save any draft separately before switching.

Use Node.js 22.12 or later and Git. Run `npm ci`, `npm test`, and `npm run package`. Install the resulting `jetvcs.vsix` using **Extensions: Install from VSIX…** in VS Code.

Run `npm run test:vscode` to install the package in a temporary VS Code profile and exercise the Log, Commit, Source Control and merge editor workflows against a disposable Git repository. The test downloads stable VS Code by default. To use an existing installation, set `VSCODE_EXECUTABLE_PATH` to the VS Code executable. On Linux the UI test requires a display.

## Origin and license

JetVCS bundles [VS Code Codicons](https://github.com/microsoft/vscode-codicons) by Microsoft. The original icons are licensed under [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/) and their code under MIT. Both licenses ship with the extension.

JetVCS is an independent continuation of **JetVS Git 0.2.11** by Khiem Nguyen Dang. The first commit imports the files distributed under `extension/` in the publisher’s MIT-licensed VSIX. The original archive’s SHA-256 is `a2c28fde1b60f237710a59188c0c58d3ac90fc27e3d398080678f49b49efc26f`. The maintained extension host code is JavaScript in `lib/`, and the webviews are in `media/`. [Original extension](https://marketplace.visualstudio.com/items?itemName=jetvs.jet-git) · [License](LICENSE.txt)
