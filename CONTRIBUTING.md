# Contributing to JetVCS

Read [AGENTS.md](AGENTS.md) for the coding rules and [docs/architecture.md](docs/architecture.md) to find the code and tests for a workflow. For private reports, follow [SECURITY.md](SECURITY.md).

## Start a checkout

Use a maintained Node.js 22 release from 22.13 onward, or Node.js 24 or newer. Use a current Git with `git init -b`, `git restore` and `git log --since-as-filter`. VS Code is needed for interactive debugging. The automated editor test can download it.

```sh
git clone https://github.com/cmyker/JetVCS.git
cd JetVCS
npm run setup
npm run check
```

Review `.githooks/` and `scripts/` first. `setup` runs `npm ci` and sets `core.hooksPath` to `.githooks` in this repository only. Linked worktrees normally share that setting. The installer refuses to replace other hooks. If you have an existing hook manager, use `npm ci` and add `node scripts/pre-commit.cjs` to its pre-commit step. To restore the Git default after using this installer, check `git config --local --get core.hooksPath` and run `git config --local --unset core.hooksPath` only if the value is still `.githooks`.

## Develop in TypeScript

Open the repository root in VS Code. Press **F5** and choose **Run JetVCS** to compile and launch an Extension Development Host with its own profile. Open a disposable Git repository in that window. Set a breakpoint in [extension.ts](src/lib/extension.ts) or [provider.ts](src/lib/provider.ts) to follow a command. The source maps in `dist/` point back to TypeScript. For repeated edits, run `npm run watch` and reload the development window after a successful compilation.

The host and browser scripts share one [strict configuration](tsconfig.json). Edit `src/lib/` and `src/media/` for behavior and `media/` for CSS and icons. Tests in `test/` use Node's test runner against the same compiled modules as the VSIX. A direct `node --test` invocation needs a fresh build.

## Checks

| Command | What it checks |
| --- | --- |
| `npm run lint` | Full ESLint scan of host, browser, test and tooling code. Warnings fail the check. |
| `npm run typecheck` | Strict TypeScript check without writing files. |
| `npm run build` | Type-check and compile the host and webview scripts, with source maps. |
| `npm run build && node --test test/git.test.js` | A focused test file. Substitute the file you changed. |
| `npm test` | All Node test files, including real Git fixtures, offline service doubles and hook tests. |
| `npm run coverage` | The same tests under Node's coverage runner. Floors are in `package.json`. |
| `npm run check` | Lint, strict compilation and the full coverage run. |
| `npm run package` | Builds `jetvcs.vsix` and verifies its file list, extension identity, CRCs and runtime bytes. |
| `npm run test:vscode` | Builds and checks the package, installs it in an isolated profile, then drives the editor. |
| `npm run verify` | Runs both `check` and `test:vscode`. |

Coverage reports modules loaded in the Node processes matching `dist/lib/*.js` and `dist/media/*.js`. The editor runs in a separate process. Its browser interactions are checked by assertions in `test/run-vscode.js` and do not contribute to the percentage.

The Git hook exports the **index** into a temporary directory, links the installed dependencies and lints the snapshot with the staged ESLint configuration. This preserves partial staging. An error in staged code still blocks a commit when the working file is already fixed. Review `git diff --cached`, stage the intended repair and retry. The hook never stages files or rewrites the working tree.

## Agent setup

Open the repository itself as the project. Read and approve only the hook definitions and scripts you trust. Restart the session after changing the configuration if needed.

| Client | Repository configuration | Activation |
| --- | --- | --- |
| [Codex](https://developers.openai.com/codex/hooks/) | `AGENTS.md` and `.codex/hooks.json` | Trust the project and review new or changed commands in `/hooks`. |
| [Claude Code](https://code.claude.com/docs/en/hooks) | `CLAUDE.md` imports `AGENTS.md`. `.claude/settings.json` registers hooks. | Review project settings and confirm the hooks in `/hooks`. |
| [GitHub Copilot](https://docs.github.com/en/copilot/reference/hooks-configuration) and [VS Code Copilot](https://code.visualstudio.com/docs/agent-customization/hooks) | `.github/copilot-instructions.md` and `.github/hooks/quality.json` | Use a trusted workspace with repository hooks enabled. Inspect the active hooks in the client. |
| [Gemini CLI](https://geminicli.com/docs/hooks/reference/) | `.gemini/settings.json` and `GEMINI.md` | Open the project root and review the project hooks when prompted. |
| Other editors and agents | `AGENTS.md`, Git hook and CI | Run `npm run setup` and follow the same checks. |

Codex, Claude Code and Gemini CLI trigger a cached lint scan after edit and shell tools, including commands that can write files. The Copilot configuration scans after tool use. All four configurations request an uncached scan on stop. Errors go back to the agent. The first failing stop requests another turn. If that turn still fails, the hook reports the problem without creating an infinite loop. It never evaluates tool arguments, auto-fixes files or installs dependencies.

Client versions, trust and organization policies determine which hooks run. Test the adapters with `npm run build && node --test test/hooks.test.js`. These tests invoke the configured commands in temporary repositories with spaces in their paths. To verify discovery, use a throwaway clone with dependencies installed, introduce an undefined identifier in a test file and check the client's hook log. Repair it before finishing.

## Continuous integration

[JetVCS checks](.github/workflows/ci.yml) runs independently of local hooks on pull requests and pushes to `main`. Maintainers can also start a run from the Actions tab. Standard GitHub-hosted Linux runners lint, compile, test, check coverage and validate the VSIX on Node.js 22, 24 and 26. A separate job uses Node.js 24 and a virtual display to exercise the packaged extension in an isolated VS Code profile.

The workflow requests read-only access to repository contents. The VSIX stays on the temporary runner. CI never uploads a package, creates a release, publishes to a marketplace or deploys anything.

On GitHub-hosted Linux runners only, the test launcher uses the Electron sandbox flags from `@vscode/test-electron` for the downloaded editor. It opens a synthetic workspace in a temporary profile. Local and self-hosted runs keep the editor's default sandbox settings.

## Run and debug the editor

The first automated run downloads stable VS Code unless `VSCODE_EXECUTABLE_PATH` points to an existing **executable**. On macOS, for example, use the app executable inside `Contents/MacOS/Code`. Set `JETVCS_THEME` to `Default Light Modern` to exercise a light theme. On a headless Linux machine with Xvfb, use `xvfb-run -a -s "-screen 0 1920x1080x24" npm run test:vscode`.

For manual debugging, launch VS Code with this checkout as `--extensionDevelopmentPath` and a separate temporary Git workspace. The host logs appear under **Output → Log (Extension Host)**. Use **Developer: Open Webview Developer Tools** to inspect the panel when available. Reproduce destructive actions with synthetic data. Keep credentials, repository contents and real remotes out of bug reports.

## Submit a change

Keep tests and the implementation in the same pull request. Describe the affected workflow, the original failure, the repaired behavior and the checks you ran. Include cancellation or failure cases for operations that change Git state. For UI changes, include keyboard checks and a screenshot with sample data. Run `git diff --check` before submitting. Releases and publishing are separate maintainer actions.
