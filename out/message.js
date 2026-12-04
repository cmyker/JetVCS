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
exports.PROMPT = void 0;
exports.heuristicMessage = heuristicMessage;
exports.styleExamples = styleExamples;
exports.cleanMessage = cleanMessage;
// Commit message generation helpers: heuristic fallback and LM prompt.
const path = __importStar(require("path"));
function heuristicMessage(files) {
    if (!files.length)
        return '';
    const paths = files.map(f => f.path);
    const allDocs = paths.every(p => /\.(md|rst)$/i.test(p) || /(^|\/)docs?\//.test(p));
    const allTests = paths.every(p => /(\.|_)(test|spec)\.|(^|\/)(tests?|__tests__)\//i.test(p));
    const allCfg = paths.every(p => /(package(-lock)?\.json|\.ya?ml|\.toml|\.config\.|tsconfig|\.gitignore|Dockerfile|yarn\.lock|pnpm-lock)/i.test(p));
    const added = files.filter(f => f.status === 'A').length;
    const deleted = files.filter(f => f.status === 'D').length;
    let type;
    if (allDocs)
        type = 'docs';
    else if (allTests)
        type = 'test';
    else if (allCfg)
        type = 'chore';
    else if (added > 0 && added >= files.length / 2)
        type = 'feat';
    else if (deleted === files.length)
        type = 'refactor';
    else
        type = 'fix';
    const dirs = paths.map(p => (p.includes('/') ? p.split('/')[0] : ''));
    const scope = dirs[0] && dirs.every(d => d === dirs[0]) ? `(${dirs[0]})` : '';
    const names = files.slice(0, 3).map(f => path.basename(f.path));
    const verb = type === 'feat' ? 'add' : deleted === files.length ? 'remove' : 'update';
    const rest = files.length > 3 ? ` and ${files.length - 3} more files` : '';
    // only a starting point to edit: without a model we cannot know the intent, so no per-file body
    return `${type}${scope}: ${verb} ${names.join(', ')}${rest}`;
}
/** Recent subjects worth imitating: drops file-list subjects ("update a.ts, b.ts and 2 more files") so the model does not copy them. */
function styleExamples(subjects) {
    return subjects.filter(s => s.trim() && !/^\w+(\([^)]*\))?!?: (add|update|remove) [^ ]+\.\w+(, [^ ]+\.\w+)*( and \d+ more files?)?$/i.test(s.trim()));
}
const PROMPT = (stat, diff, recent, branch) => `You are a senior engineer writing the commit message for the change below.\n\n` +
    `First read the diff with its surrounding code and work out, silently, what the change does for the program or its users and why it was needed: ` +
    `which behaviour was wrong or missing before, what happens now, and how the edits in different files work together toward that one goal.\n\n` +
    `Then write the message:\n` +
    `- Subject (<= 72 chars, imperative): the purpose or the effect of the change, e.g. "fix: keep scroll position when the log reloads", ` +
    `never a description of the edit, e.g. NOT "update main.js and main.css", NOT "add comment in main.js", NOT "modify provider.ts".\n` +
    `- Do not name files, functions or variables in the subject unless that name is what users know the feature by.\n` +
    `- Pick the type from the intent: feat = new capability, fix = wrong behaviour corrected, refactor = same behaviour, restructured code, ` +
    `perf, style, docs, test, chore (build, deps, release). A scope is optional and names the feature area, not a folder.\n` +
    `- Body (only if it adds information): a blank line, then 1-4 short lines on why and on effects a reviewer should know ` +
    `(behaviour change, edge cases, side effects). Never a per-file changelog, never restate the subject.\n` +
    `- If the change really is trivial (typo, formatting, a comment), say so plainly in the subject and add no body.\n` +
    `- Use the same language as the recent commits. Use conventional-commit prefixes only if they do.\n` +
    `- Output only the message: no code fences, no quotes, no commentary.\n\n` +
    `Current branch: ${branch || '(detached)'}\n\n` +
    `Recent commit subjects (style reference only):\n${recent.join('\n') || '(none)'}\n\n` +
    `Diff stat:\n${stat}\n\n` +
    `Diff with surrounding code (may be truncated):\n${diff}`;
exports.PROMPT = PROMPT;
function cleanMessage(s) {
    return s.replace(/^```[a-z]*\n?/i, '').replace(/\n?```$/, '').trim();
}
//# sourceMappingURL=message.js.map