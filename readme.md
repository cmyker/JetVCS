# JetGit

JetGit is a Git tool window for VS Code. Open it with **JetGit: Open Log** from the Command Palette.

## Included tools

- **Log tab**: commit graph, branch tree (local / remote / tags), commit details + changed files (click = diff), search by text or hash, filter by branch / user.
- **Commit context menu**: Copy Revision, Create Patch, Cherry-Pick, Checkout Revision, Show Repository at Revision, Compare with Local, Self-Review with AI, Reset (soft/mixed/hard/keep), Revert, Undo Commit, Edit Message (F2), Fixup, Squash Into, Drop, Squash Commits, Interactive Rebase, Push All up to Here, New Branch, New Tag, Go to Child/Parent (←/→).
- **Branch context menu**: Checkout, New Branch from, Merge into current, Rebase onto, Pull, Push, Force Push (with lease), Rename, Delete.
- **Commit tab**: VS Code-style *Merge Changes / Staged Changes / Changes* sections with hover actions (stage `+`, unstage `−`, discard `↩`, open file), partially staged files shown in both; committing with nothing staged offers to stage all (`cmykerJetGit.smartCommit`); Commit / Commit and Push / Amend, **✨ Generate** commit message (VS Code Language Model API, e.g. Copilot; falls back to a heuristic).
- **Merge…** (toolbar / branch menu / `JetGit: Merge…`): pick a branch and options (`--no-ff`, `--ff-only`, `--squash`, `--no-commit`, `--no-verify`, `--allow-unrelated-histories`, `-m`).
- **Conflicts** (JetBrains-style): when merge / pull / rebase / cherry-pick / revert stops on conflicts, a Conflicts dialog lists files with Yours / Theirs status and **Accept Yours**, **Accept Theirs**, **Merge…**. Merge… opens a three-pane merge window (Your version | Result | Changes from) with »/«/× per change, apply all non-conflicting changes, F7 / Shift+F7 navigation, editable result, Accept Left / Accept Right / Apply. Deleted-vs-modified and binary files get a keep/delete or yours/theirs choice.
- Conflict banner with Resolve… / Continue / Skip / Abort for rebase, cherry-pick, merge, revert.
- Commit details: changed files as **List** or **Tree** (grouped by directory).

Setting: `cmykerJetGit.pullStrategy` (`merge` | `rebase` | `ff-only`).

## Development and installation

Use Node.js 22.12 or later and Git. Run `npm ci` and `npm run package`. Install the resulting `jetgit.vsix` using **Extensions: Install from VSIX…** in VS Code.

## Origin and license

JetGit is an independent continuation of **JetVS Git 0.2.11** by Khiem Nguyen Dang. The first commit imports the files distributed under `extension/` in the publisher’s MIT-licensed VSIX. The original archive’s SHA-256 is `a2c28fde1b60f237710a59188c0c58d3ac90fc27e3d398080678f49b49efc26f`. The maintained extension host code is JavaScript in `lib/`, and the webviews are in `media/`. [Original extension](https://marketplace.visualstudio.com/items?itemName=jetvs.jet-git) · [License](LICENSE.txt)
