'use strict';

// The user may type, switch repositories or commit while the host is busy.
function matchesDraft(active: CommitState | undefined, revision: number, reply: Extract<HostMessage, { type: 'setMessage' }>) {
  if (reply.root !== undefined && reply.root !== active?.repos[active.repo]?.root) return false;
  return reply.revision === undefined || (revision === reply.revision && active?.current.name === reply.head.name &&
    active.current.hash === reply.head.hash && active.current.detached === reply.head.detached);
}

if (typeof module === 'object') module.exports = { matchesDraft };
