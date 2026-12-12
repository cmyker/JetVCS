![JetVCS — Git tools for Visual Studio Code](design/jetvcs-banner.png)

[Download the latest VSIX](https://github.com/cmyker/JetVCS/releases/latest/download/jetvcs.vsix) · [User guide](guide.md) · [Changelog](changelog.md) · [Installation](#development-and-installation)

JetVCS brings Git history and change review into the bottom panel of Visual Studio Code. Open **JetVCS Log** with **⌘9** on macOS or **Alt+9** on Windows and Linux. Run **JetVCS: Open Commit** to review local changes.

| Task | Where to start |
| --- | --- |
| Review several commits | In **Log**, Shift-click a range or ⌘/Ctrl-click individual commits. Open a file to compare revisions in VS Code. |
| Compare branches | Select two branches and choose **Compare Branches** or **Show Files Diff**. |
| Update a branch without switching | Right-click the local branch and choose **Update**. Use **Update Selected** for several branches. |
| Prepare a commit | In **Commit**, check a group, folder, file or individual change. Right-click a file to open the full diff. |
| Resolve conflicts | In **Source Control → Merge Changes**, choose **JetVCS: Open Merge Editor**. Review the result before applying it. |

## Development and installation

Upgrading from 0.7 or earlier? Install JetVCS, remove the previous extension and reload VS Code. JetVCS reads your previous pull strategy and smart commit settings until you set them under `cmykerJetVCS`. Existing command shortcuts and revision URIs have compatibility aliases. VS Code stores panel layouts, drafts and branch favorites by extension ID, so save any draft separately before switching.

Use Node.js 22.12 or later and Git. Run `npm ci`, `npm test`, and `npm run package`. Install the resulting `jetvcs.vsix` using **Extensions: Install from VSIX…** in VS Code.

Run `npm run test:vscode` to install the package in a temporary VS Code profile and exercise the Log, Commit, Source Control and merge editor workflows against a disposable Git repository. The test downloads stable VS Code by default. To use an existing installation, set `VSCODE_EXECUTABLE_PATH` to the VS Code executable. On Linux the UI test requires a display.

The extension icon and README banner are generated from the SVG files in `design/`. Run `rsvg-convert design/jetvcs.svg -o media/jetvcs.png` and `rsvg-convert design/jetvcs-banner.svg -o design/jetvcs-banner.png` with Avenir Next and Helvetica Neue installed to regenerate them. The Activity Bar uses a separate monochrome SVG for VS Code themes.

## Origin and license

JetVCS bundles [VS Code Codicons](https://github.com/microsoft/vscode-codicons) by Microsoft. The original icons are licensed under [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/) and their code under MIT. Both licenses ship with the extension.

JetVCS is an independent continuation of **JetVS Git 0.2.11** by Khiem Nguyen Dang. The first commit imports the files distributed under `extension/` in the publisher’s MIT-licensed VSIX. The original archive’s SHA-256 is `a2c28fde1b60f237710a59188c0c58d3ac90fc27e3d398080678f49b49efc26f`. The maintained extension host code is JavaScript in `lib/`, and the webviews are in `media/`. [Original extension](https://marketplace.visualstudio.com/items?itemName=jetvs.jet-git) · [License](LICENSE.txt)
