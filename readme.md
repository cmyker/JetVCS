![JetVCS — Git tools for Visual Studio Code](design/jetvcs-banner.png)

# Miss the Git workflow from JetBrains IDEs?

JetVCS brings the **Log** and **Commit** views you know from IntelliJ IDEA, WebStorm and PyCharm to VS Code’s bottom panel. Compare branches, review changes and choose what goes into your next commit, all while keeping your editor open.

[![JetVCS checks](https://github.com/cmyker/JetVCS/actions/workflows/ci.yml/badge.svg?branch=main)](https://github.com/cmyker/JetVCS/actions/workflows/ci.yml)

[Build and install](#development-and-installation) · [User guide](guide.md) · [Changelog](changelog.md) · [Contributing](CONTRIBUTING.md) · [Security](SECURITY.md) · [MIT license](LICENSE.txt)

## JetVCS Log

Press **⌘9** on macOS or **Alt+9** on Windows and Linux. Pick two branches beside the graph to see which commits and files differ without switching branches.

![JetVCS Log showing the branch tree and two local commits ahead of origin/feature/search](design/jetvcs-log.png)

## JetVCS Commit

Run **JetVCS: Open Commit**. Check a folder, a file or a single change. In the example below, the search fix and its test are staged. The debug print is still unchecked. You can roll it back in the preview or press **Enter** on the file to review it in VS Code’s native diff editor.

![JetVCS Commit showing a partially staged search fix, its checked test file and an unchecked console.log](design/jetvcs-commit.png)

## Quick reference

| Task | Where to start |
| --- | --- |
| Review several commits | In **Log**, Shift-click a range or ⌘/Ctrl-click individual commits. Open a file to compare revisions in VS Code. |
| Compare branches | Select two branches and choose **Compare Branches** or **Show Files Diff**. |
| Update a branch without switching | Right-click the local branch and choose **Update**. Use **Update Selected** for several branches. |
| Prepare a commit | In **Commit**, check a group, folder, file or individual change. Right-click a file to open the full diff. |
| Resolve conflicts | In **Source Control → Merge Changes**, choose **JetVCS: Open Merge Editor**. Review the result before applying it. |

## Development and installation

JetVCS runs locally in VS Code 1.90 or later with Git installed. To build the current version from `main`, use Node.js 22.13+ on the 22 line or Node.js 24 or newer.

```sh
git clone https://github.com/cmyker/JetVCS.git
cd JetVCS
npm ci
npm run package
```

In VS Code, run **Extensions: Install from VSIX…** and select `jetvcs.vsix` from the project directory. Reload the window if prompted. [Past releases](https://github.com/cmyker/JetVCS/releases) may be older than `main`. CI checks the package without publishing or distributing it.

Upgrading from 0.7 or earlier? Install JetVCS, remove the previous extension and reload VS Code. JetVCS reads your previous pull strategy and smart commit settings until you set them under `cmykerJetVCS`. Existing command shortcuts and revision URIs have compatibility aliases. VS Code stores panel layouts, drafts and branch favorites by extension ID, so save any draft separately before switching.

## Contributing

JetVCS is written in **strict TypeScript**. Open the project in VS Code and press **F5** to build and debug the extension in a separate profile.

Start with [the setup and testing guide](CONTRIBUTING.md), [the code and test map](docs/architecture.md) and [the repository rules for coding agents](AGENTS.md). Use Node.js 22.13 or later on the 22 line, or Node.js 24 or newer. After reviewing the repository hooks, run the following in a fresh checkout.

```sh
npm run setup
npm run verify
```

`setup` installs locked dependencies and enables the repository's pre-commit lint check. `verify` runs ESLint, compiles the TypeScript, checks coverage, builds and validates the VSIX, and exercises it in an isolated VS Code profile. For a terminal-only run, use `npm run check`. To build just the VSIX, use `npm run package`.

Codex, Claude Code, GitHub Copilot and Gemini CLI have [repository hook configurations](CONTRIBUTING.md#agent-setup). Every contribution must include tests for changed behavior and pass lint. For a suspected vulnerability, see [SECURITY.md](SECURITY.md).

The extension icon and README banner are generated from the SVG files in `design/`. Run `rsvg-convert design/jetvcs.svg -o media/jetvcs.png` and `rsvg-convert design/jetvcs-banner.svg -o design/jetvcs-banner.png` with Avenir Next and Helvetica Neue installed to regenerate them. The Activity Bar uses a separate monochrome SVG for VS Code themes.

## Origin and license

JetVCS is an independent open-source project inspired by the Git tools in JetBrains IDEs. It has no affiliation with JetBrains.

JetVCS bundles [VS Code Codicons](https://github.com/microsoft/vscode-codicons) by Microsoft. The original icons are licensed under [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/) and their code under MIT. Both licenses ship with the extension.

JetVCS is an independent continuation of **JetVS Git 0.2.11** by Khiem Nguyen Dang. The first commit imports the files distributed under `extension/` in the publisher’s MIT-licensed VSIX. The original archive’s SHA-256 is `a2c28fde1b60f237710a59188c0c58d3ac90fc27e3d398080678f49b49efc26f`. [Original extension](https://marketplace.visualstudio.com/items?itemName=jetvs.jet-git) · [License](LICENSE.txt)
