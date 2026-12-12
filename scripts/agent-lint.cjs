'use strict';

const { lint } = require('./lint.cjs');

async function main() {
    const [, , phase, client] = process.argv;
    // Ignore file paths, commands, tool results and prompts. Only the retry flag matters.
    let retry = false;
    if (phase === 'stop') {
        try {
            let input = '';
            process.stdin.setEncoding('utf8');
            for await (const chunk of process.stdin) input += chunk;
            const event = JSON.parse(input.trim() || '{}');
            retry = event?.stop_hook_active === true || event?.stopHookActive === true;
        } catch {
            // A truncated event still needs lint. Parser errors can contain private input.
        }
    } else {
        process.stdin.resume();
    }
    try {
        await lint(undefined, phase === 'post');
        return {};
    } catch (error) {
        const details = error.code === 'MODULE_NOT_FOUND' ? 'Run npm ci in the JetVCS checkout.' : error.message;
        const reason = 'JetVCS lint failed. Fix the issues and run npm run lint. Report any remaining failure.\n' +
            details.slice(0, 4000);
        if (phase === 'stop') {
            // Hosts use this flag for a turn already redirected by a Stop hook.
            if (retry) return { systemMessage: reason };
            return { decision: client === 'gemini' ? 'deny' : 'block', reason };
        }
        if (client === 'copilot') return { additionalContext: reason };
        const hookEventName = client === 'gemini' ? 'AfterTool' : 'PostToolUse';
        return { hookSpecificOutput: { hookEventName, additionalContext: reason } };
    }
}

main().then(result => console.log(JSON.stringify(result)));
