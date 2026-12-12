import * as path from 'node:path';
import type { Git } from './git';
import { workingSnapshot } from './commitReview';

type VSCode = typeof import('vscode');
interface ShareDefaults {
    owners: string[];
    name: string;
    remotes: string[];
    remote: string;
}

export interface ShareOptions {
    owner: string;
    remote: string;
    name: string;
    isPrivate: boolean;
    description?: string;
}

interface RepositoryResponse {
    clone_url?: unknown;
    html_url?: unknown;
}

interface ErrorResponse {
    errors?: (string | { message?: string; code?: string })[];
    message?: string;
}

const API = 'https://api.github.com';

export class GitHub {
    constructor(private readonly token: string, readonly login: string) {}

    /** Signs in through VS Code's built-in GitHub account provider (asks the user the first time). */
    static async signIn(vscode: VSCode) {
        const s = await vscode.authentication.getSession('github', ['repo', 'read:org'], { createIfNone: true });
        return new GitHub(s.accessToken, s.account.label);
    }
    private async api(method: 'GET' | 'POST', url: string, body?: object): Promise<unknown> {
        const r = await fetch(API + url, {
            method,
            headers: {
                Authorization: `Bearer ${this.token}`,
                Accept: 'application/vnd.github+json',
                'Content-Type': 'application/json',
                'X-GitHub-Api-Version': '2022-11-28',
                'User-Agent': 'jetvcs'
            },
            body: body === undefined ? undefined : JSON.stringify(body)
        });
        const response: unknown = await r.json().catch(() => ({}));
        if (!r.ok) {
            const data = response as ErrorResponse | null;
            const errors = Array.isArray(data?.errors) ? data.errors : [];
            const detail = errors.map(e => typeof e === 'string' ? e : e?.message || e?.code).filter(Boolean).join('; ');
            throw new Error(`GitHub: ${data?.message || r.statusText || 'HTTP ' + r.status}${detail ? ` (${detail})` : ''}`);
        }
        return response;
    }
    /** The account itself plus the organizations it belongs to: the possible owners of a new repository. */
    async owners() {
        const orgs = await this.api('GET', '/user/orgs?per_page=100').catch(() => []);
        const owners = new Set([this.login]);
        if (Array.isArray(orgs)) {
            for (const org of orgs) {
                if (typeof org?.login === 'string' && org.login) owners.add(org.login);
            }
        }
        return [...owners];
    }
    async createRepo(o: ShareOptions) {
        const body = { name: o.name, description: o.description || undefined, private: o.isPrivate };
        const r = await this.api('POST', o.owner === this.login ? '/user/repos' : `/orgs/${encodeURIComponent(o.owner)}/repos`, body) as RepositoryResponse | null;
        const expected = `https://github.com/${o.owner}/${o.name}`.toLowerCase();
        if (typeof r?.clone_url !== 'string' || typeof r.html_url !== 'string' ||
            r.clone_url.toLowerCase() !== expected + '.git' || r.html_url.toLowerCase() !== expected)
            throw new Error('GitHub returned unexpected repository URLs. Check the repository before sharing again.');
        return { cloneUrl: r.clone_url, htmlUrl: r.html_url };
    }
    /** Pushes with this session's token, passed through the environment so it never lands in argv or .git/config. */
    pushEnv() {
        const basic = Buffer.from(`x-access-token:${this.token}`).toString('base64');
        return { GIT_CONFIG_COUNT: '1', GIT_CONFIG_KEY_0: 'http.https://github.com/.extraheader', GIT_CONFIG_VALUE_0: `AUTHORIZATION: basic ${basic}` };
    }
}
/** GitHub repository names: letters, digits, '-', '_', '.'; anything else becomes '-'. */
export function repoName(s: string) {
    const name = s.trim().replace(/[^A-Za-z0-9._-]+/g, '-').replace(/^-+|-+$/g, '');
    return !name || name === '.' || name === '..' ? 'repository' : name;
}
/**
 * JetBrains-style "Share Project on GitHub": create the repository, add it as a remote,
 * make an initial commit when there is none yet, and push the current branch with upstream.
 */
export async function shareOnGitHub(
    git: Git,
    ask: (defaults: ShareDefaults) => Promise<ShareOptions | null | undefined>,
    vscode: VSCode
) {
    const gh = await GitHub.signIn(vscode);
    const remotes = await git.remotes();
    const owners = await gh.owners();
    const branch = await git.currentBranch();
    if (branch.detached) throw new Error('Check out a branch before sharing this repository.');
    let remote = remotes.includes('origin') ? 'github' : 'origin';
    for (let i = 2; remotes.includes(remote); i++) remote = 'github' + i;
    const o = await ask({ owners, name: repoName(path.basename(git.root)), remote, remotes });
    if (!o) return false;

    // Validate the webview reply before creating any resources on GitHub.
    if (!owners.includes(o.owner) || typeof o.isPrivate !== 'boolean')
        throw new Error('Select a repository owner and visibility.');
    if (typeof o.name !== 'string' || !/^[A-Za-z0-9._-]+$/.test(o.name) || o.name === '.' || o.name === '..')
        throw new Error('Invalid repository name.');
    if (typeof o.remote !== 'string' || !o.remote || o.remote.startsWith('-'))
        throw new Error('Invalid remote name.');
    if ((await git.remotes()).includes(o.remote))
        throw new Error(`Remote '${o.remote}' already exists.`);
    try {
        await git.run(['check-ref-format', `refs/remotes/${o.remote}/HEAD`]);
    } catch (cause) {
        throw new Error('Invalid remote name.', { cause });
    }
    const checkBranch = async () => {
        const current = await git.currentBranch();
        if (current.detached || current.name !== branch.name || current.hash !== branch.hash)
            throw new Error('The current branch changed while sharing. Check your branch before pushing.');
    };
    await checkBranch();
    const repo = await vscode.window.withProgress({ location: vscode.ProgressLocation.Notification, title: `Creating ${o.owner}/${o.name} on GitHub…` }, () => gh.createRepo(o));
    await git.run(['remote', 'add', o.remote, repo.cloneUrl]);
    await checkBranch();
    if (!branch.hash) {
        const files = await git.status();
        const paths = files.map(file => file.path);
        const snapshot = async () => {
            const stamps = [];
            for (const file of files) {
                const gitlink = file.indexMode === '160000' && file.workMode === '160000';
                stamps.push(await workingSnapshot(git, file.path, { gitlink }));
            }
            return stamps;
        };
        const before = JSON.stringify([files, await snapshot()]);
        const n = paths.length;
        const pick = n ? await vscode.window.showInformationMessage(`${o.owner}/${o.name} was created. The repository has no commits yet — commit all ${n} file${n === 1 ? '' : 's'} as "Initial commit" and push?`, { modal: true }, 'Commit and Push') : undefined;
        if (pick !== 'Commit and Push') {
            showDone(vscode, repo.htmlUrl, false);
            return true;
        }
        await checkBranch();
        const current = await git.status();
        if (JSON.stringify([current, await snapshot()]) !== before)
            throw new Error('The files changed during confirmation. Review and commit them before pushing.');
        await git.runPaths(['add', '-A'], paths);
        await git.run(['commit', '-m', 'Initial commit']);
    }
    await vscode.window.withProgress({ location: vscode.ProgressLocation.Notification, title: `Pushing to ${o.owner}/${o.name}…` }, () => git.run(['push', '-u', o.remote, 'HEAD'], { env: gh.pushEnv() }));
    showDone(vscode, repo.htmlUrl, true);
    return true;
}
function showDone(vscode: VSCode, url: string, pushed: boolean) {
    const message = pushed ? `Successfully shared project on GitHub: ${url}` : `Created ${url} — nothing pushed yet.`;
    Promise.resolve(vscode.window.showInformationMessage(message, 'Open on GitHub'))
        .then(choice => {
            if (choice === 'Open on GitHub') return vscode.env.openExternal(vscode.Uri.parse(url));
        })
        .catch(error => vscode.window.showErrorMessage(error.message));
}
