# JetVCS

If you miss the Git workflow from JetBrains IDEs, start with the two views in VS Code’s bottom panel. **JetVCS Log** puts branches next to the commit graph. **JetVCS Commit** lets you preview a change, check it for the next commit or roll it back. Press **Enter** on a file to open VS Code’s native diff editor.

Open either view from the bottom bar or run **JetVCS: Open Log** or **JetVCS: Open Commit** from the Command Palette.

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

In **JetVCS Log**, use **Match Case** or **Use Regular Expression** to refine a message search. Regular expressions use Git’s extended syntax.

Use **Filter by Date or Path** to enter a file or folder path relative to the repository root. **From** and **Through** include both full days in your local time zone. Leave either date empty to keep that end of the range open. **Clear Log Filters** keeps the branch, comparison, or file history you were viewing.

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

## When JetVCS asks you to review again

An external edit, a checkout or another Git client can change a file while a confirmation is open. Save any unsaved editor buffers, choose **Refresh** and inspect the new diff before retrying. If a directory replaced a file, inspect its contents before deciding what to keep. JetVCS refuses to restore the file over that directory.

A rollback in the Commit preview restores a tracked file or hunk from the Git index. Unchecking a staged file keeps the working copy. Discarding an **untracked** file in the sidebar deletes it from disk after confirmation. Git may have no copy to restore.

For a conflict where the two sides differ only in line endings or the final newline, the editor asks which side to keep. Cancel leaves the conflict unresolved.

## Other tools and settings

- **Commit actions** include copying a revision, creating a patch, inspecting the repository at a revision, comparing with local files, cherry-picking and reverting. Use **F2** to edit a message or the context menu for fixup, squash, drop, reset, undo and interactive rebase. These actions can rewrite history. Review the selected commits and the current branch before confirming.
- **Branch actions** include checkout, create, merge, rebase, rename, delete, pull, push and force push with a lease. In multi-folder workspaces, select the repository in JetVCS before running a command.
- **Sidebar** groups merge conflicts, staged changes and remaining changes. A partially staged file appears in both change groups. With nothing staged, the sidebar can offer to stage all changes. The dedicated Commit panel requires an explicit selection.
- **Merge…** offers fast-forward, merge commit, squash, no-commit and unrelated-history options. For interrupted Git operations, use the conflict banner to resolve files, then continue, skip or abort as appropriate.
- **Generate** uses a VS Code language model when available and falls back to a basic template. Commit suggestions and **Self-Review with AI** can send code and Git context to a model provider. Check your project's data policy before using them.
- **Share Project on GitHub** requests sign-in. Verify the owner, visibility and branch before creating a repository. If a later step fails, check whether the remote already exists before retrying.

| Setting | Default | Effect |
| --- | --- | --- |
| `cmykerJetVCS.pullStrategy` | `merge` | Choose `merge`, `rebase` or `ff-only` for the active branch. |
| `cmykerJetVCS.smartCommit` | `false` | When enabled, sidebar commits automatically stage all changes if the index is empty. |

## Project

[JetVCS on GitHub](https://github.com/cmyker/JetVCS) · [Changelog](changelog.md) · [License](LICENSE.txt)
