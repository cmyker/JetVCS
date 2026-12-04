"use strict";
var __createBinding = (this && this.__createBinding) || (Object.create ? (function(o, m, k, k2) {
    if (k2 === undefined) k2 = k;
    var desc = Object.getOwnPropertyDescriptor(m, k);
    if (!desc || ("get" in desc ? !m.__esModule : desc.writable || desc.configurable)) {
      desc = { enumerable: true, get: function() { return m[k]; } };
    }
    Object.defineProperty(o, k2, desc);
}) : (function(o, m, k, k2) {
    if (k2 === undefined) k2 = k;
    o[k2] = m[k];
}));
var __setModuleDefault = (this && this.__setModuleDefault) || (Object.create ? (function(o, v) {
    Object.defineProperty(o, "default", { enumerable: true, value: v });
}) : function(o, v) {
    o["default"] = v;
});
var __importStar = (this && this.__importStar) || (function () {
    var ownKeys = function(o) {
        ownKeys = Object.getOwnPropertyNames || function (o) {
            var ar = [];
            for (var k in o) if (Object.prototype.hasOwnProperty.call(o, k)) ar[ar.length] = k;
            return ar;
        };
        return ownKeys(o);
    };
    return function (mod) {
        if (mod && mod.__esModule) return mod;
        var result = {};
        if (mod != null) for (var k = ownKeys(mod), i = 0; i < k.length; i++) if (k[i] !== "default") __createBinding(result, mod, k[i]);
        __setModuleDefault(result, mod);
        return result;
    };
})();
Object.defineProperty(exports, "__esModule", { value: true });
exports.GitHub = void 0;
exports.repoName = repoName;
exports.shareOnGitHub = shareOnGitHub;
const vscode = __importStar(require("vscode"));
const path = __importStar(require("path"));
const API = 'https://api.github.com';
class GitHub {
    token;
    login;
    constructor(token, login) {
        this.token = token;
        this.login = login;
    }
    /** Signs in through VS Code's built-in GitHub account provider (asks the user the first time). */
    static async signIn() {
        const s = await vscode.authentication.getSession('github', ['repo', 'read:org'], { createIfNone: true });
        return new GitHub(s.accessToken, s.account.label);
    }
    async api(method, url, body) {
        const r = await fetch(API + url, {
            method,
            headers: { Authorization: `Bearer ${this.token}`, Accept: 'application/vnd.github+json', 'X-GitHub-Api-Version': '2022-11-28', 'User-Agent': 'jet-git' },
            body: body === undefined ? undefined : JSON.stringify(body)
        });
        const data = await r.json().catch(() => ({}));
        if (!r.ok) {
            const detail = (data.errors || []).map((e) => e.message || e.code).filter(Boolean).join('; ');
            throw new Error(`GitHub: ${data.message || r.statusText}${detail ? ` (${detail})` : ''}`);
        }
        return data;
    }
    /** The account itself plus the organizations it belongs to: the possible owners of a new repository. */
    async owners() {
        const orgs = await this.api('GET', '/user/orgs?per_page=100').catch(() => []);
        return [this.login, ...orgs.map(o => o.login)];
    }
    async createRepo(o) {
        const body = { name: o.name, description: o.description || undefined, private: o.isPrivate };
        const r = await this.api('POST', o.owner === this.login ? '/user/repos' : `/orgs/${encodeURIComponent(o.owner)}/repos`, body);
        return { cloneUrl: r.clone_url, htmlUrl: r.html_url };
    }
    /** Pushes with this session's token, passed through the environment so it never lands in argv or .git/config. */
    pushEnv() {
        const basic = Buffer.from(`x-access-token:${this.token}`).toString('base64');
        return { GIT_CONFIG_COUNT: '1', GIT_CONFIG_KEY_0: 'http.https://github.com/.extraheader', GIT_CONFIG_VALUE_0: `AUTHORIZATION: basic ${basic}` };
    }
}
exports.GitHub = GitHub;
/** GitHub repository names: letters, digits, '-', '_', '.'; anything else becomes '-'. */
function repoName(s) {
    return s.trim().replace(/[^A-Za-z0-9._-]+/g, '-').replace(/^-+|-+$/g, '') || 'repository';
}
/**
 * JetBrains-style "Share Project on GitHub": create the repository, add it as a remote,
 * make an initial commit when there is none yet, and push the current branch with upstream.
 */
async function shareOnGitHub(git, ask) {
    const gh = await GitHub.signIn();
    const remotes = await git.remotes();
    const o = await ask({ owners: await gh.owners(), name: repoName(path.basename(git.root)), remote: remotes.includes('origin') ? 'github' : 'origin', remotes });
    if (!o)
        return false;
    if (remotes.includes(o.remote))
        throw new Error(`Remote '${o.remote}' already exists.`);
    const repo = await vscode.window.withProgress({ location: vscode.ProgressLocation.Notification, title: `Creating ${o.owner}/${o.name} on GitHub…` }, () => gh.createRepo(o));
    await git.run(['remote', 'add', o.remote, repo.cloneUrl]);
    if (!(await git.tryRun(['rev-parse', '--verify', '--quiet', 'HEAD']))) {
        const n = (await git.status()).length;
        const pick = n ? await vscode.window.showInformationMessage(`${o.owner}/${o.name} was created. The repository has no commits yet — commit all ${n} file${n === 1 ? '' : 's'} as "Initial commit" and push?`, { modal: true }, 'Commit and Push') : undefined;
        if (pick !== 'Commit and Push') {
            showDone(repo.htmlUrl, false);
            return true;
        }
        await git.run(['add', '-A']);
        await git.run(['commit', '-m', 'Initial commit']);
    }
    await vscode.window.withProgress({ location: vscode.ProgressLocation.Notification, title: `Pushing to ${o.owner}/${o.name}…` }, () => git.run(['push', '-u', o.remote, 'HEAD'], { env: gh.pushEnv() }));
    showDone(repo.htmlUrl, true);
    return true;
}
function showDone(url, pushed) {
    vscode.window.showInformationMessage(pushed ? `Successfully shared project on GitHub: ${url}` : `Created ${url} — nothing pushed yet.`, 'Open on GitHub')
        .then(p => { if (p)
        vscode.env.openExternal(vscode.Uri.parse(url)); });
}
//# sourceMappingURL=github.js.map