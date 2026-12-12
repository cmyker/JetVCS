# JetGit

JetGit is a Git tool window for VS Code. Use **JetGit Log** for branches and history and **JetGit Commit** for local changes. Open either panel from the bottom bar or run **JetGit: Open Log** or **JetGit: Open Commit** from the Command Palette.

## Review and commit local changes

Open **JetGit Commit** in the bottom panel or run **JetGit: Open Commit**. Check **Changes** to include all tracked edits. **Unversioned Files** has a separate checkbox for new files. Each group works when collapsed. Click its arrow to show or hide individual files.

Checkboxes stage or unstage changes in Git immediately. A dash means some changes are included. Click a mixed checkbox to include the rest, then click again to clear the selection. Clearing a checkbox leaves the working files intact. Commit uses the Git index, including edits staged elsewhere.

Select a file for an inline preview. A partially staged file appears once. Switch between **Remaining** and **Staged** to review each part. Check or uncheck individual text changes in the preview. **Roll Back File…** and **Roll back change…** restore unstaged tracked edits from the index after confirmation.

Right-click a file and choose **Open Changes in Diff Editor** for a full-size VS Code diff. **Open File** opens the working copy directly. Enter a message and choose **Commit** or **Commit and Push…**. Select **Amend last commit** to amend. File previews and commits use saved changes.

## Update a local branch while you work

In **Log → Local**, right-click an inactive branch such as `main` and choose **Update**. JetGit fetches the configured upstream and fast-forwards the selected branch. You can keep editing the current branch with files partially staged or untracked.

An up-to-date or locally ahead branch needs no change. If the branches have diverged, JetGit reports that you need to choose how to integrate them. Configure a tracking branch to enable the action. If another worktree holds the branch, JetGit reports its path so you can update it there. **Pull** on the active branch still follows the configured pull strategy.

## Compare two branches

In **Log**, click the first branch, then hold **⌘** on macOS or **Ctrl** on Windows/Linux and click the second. Right-click either selected branch and choose **Compare Branches**. The comparison shows how many commits each branch has that the other lacks. It opens on the second branch unless only the first has unique commits. Use **Swap Branches** to inspect the opposite direction. The arrows beside a branch name measure its relationship to its configured upstream. **Show Files Diff** opens a folder tree of changed files in the JetGit panel. **Branch changes** shows what the reviewed branch changed since its common ancestor with the other branch. From the branch menu, JetGit reviews the checked-out branch if selected, otherwise the second selection. From the commit comparison it reviews the branch in the heading. Use **Swap Branches** to review the other side, or choose **Branch tips** for a direct snapshot comparison. Expand or collapse folders, or choose **List** for full paths. JetGit remembers your layout choice. Click a file to preview its committed diff in the editor. The list stays open so you can filter paths and review the next file. Choose **← Log** or press **Esc** in the list to return. Local branches and remote-tracking branches can be compared without checking them out.

## Included tools

- **JetGit Log**: commit graph, branch tree (local / remote / tags), commit details + changed files (click = diff), search by text or hash, filter by branch / user.
- **Commit context menu**: Copy Revision, Create Patch, Cherry-Pick, Checkout Revision, Show Repository at Revision, Compare with Local, Self-Review with AI, Reset (soft/mixed/hard/keep), Revert, Undo Commit, Edit Message (F2), Fixup, Squash Into, Drop, Squash Commits, Interactive Rebase, Push All up to Here, New Branch, New Tag, Go to Child/Parent (←/→).
- **Branch context menu**: Checkout, New Branch from, Merge into current, Rebase onto, Pull, Push, Force Push (with lease), Rename, Delete.
- **Sidebar Commit tab**: VS Code-style *Merge Changes / Staged Changes / Changes* sections with hover actions (stage `+`, unstage `−`, discard `↩`, open file), partially staged files shown in both; committing with nothing staged offers to stage all (`cmykerJetGit.smartCommit`); Commit / Commit and Push / Amend, **✨ Generate** commit message (VS Code Language Model API, e.g. Copilot; falls back to a heuristic).
- **Merge…** (toolbar / branch menu / `JetGit: Merge…`): pick a branch and options (`--no-ff`, `--ff-only`, `--squash`, `--no-commit`, `--no-verify`, `--allow-unrelated-histories`, `-m`).
- **Conflicts** (JetBrains-style): when merge / pull / rebase / cherry-pick / revert stops on conflicts, a Conflicts dialog lists files with Yours / Theirs status and **Accept Yours**, **Accept Theirs**, **Merge…**. Merge… opens a three-pane merge window (Your version | Result | Changes from) with »/«/× per change, apply all non-conflicting changes, F7 / Shift+F7 navigation, editable result, Accept Left / Accept Right / Apply. Deleted-vs-modified and binary files get a keep/delete or yours/theirs choice.
- Conflict banner with Resolve… / Continue / Skip / Abort for rebase, cherry-pick, merge, revert.
- Commit details: changed files as **List** or **Tree** (grouped by directory).

Setting: `cmykerJetGit.pullStrategy` (`merge` | `rebase` | `ff-only`).

## Development and installation

Use Node.js 22.12 or later and Git. Run `npm ci`, `npm test`, and `npm run package`. Install the resulting `jetgit.vsix` using **Extensions: Install from VSIX…** in VS Code.

Run `npm run test:vscode` to install the package in a temporary VS Code profile and exercise the branch context menu against a disposable Git repository. The test downloads stable VS Code by default. To use an existing installation, set `VSCODE_EXECUTABLE_PATH` to the VS Code executable. On Linux the UI test requires a display.

## Origin and license

JetGit is an independent continuation of **JetVS Git 0.2.11** by Khiem Nguyen Dang. The first commit imports the files distributed under `extension/` in the publisher’s MIT-licensed VSIX. The original archive’s SHA-256 is `a2c28fde1b60f237710a59188c0c58d3ac90fc27e3d398080678f49b49efc26f`. The maintained extension host code is JavaScript in `lib/`, and the webviews are in `media/`. [Original extension](https://marketplace.visualstudio.com/items?itemName=jetvs.jet-git) · [License](LICENSE.txt)
