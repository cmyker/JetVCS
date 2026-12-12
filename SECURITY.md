# Reporting a JetVCS security issue

For a suspected vulnerability, use **Security → Report a vulnerability** on the [JetVCS repository](https://github.com/cmyker/JetVCS/security) if the option is available. If it is unavailable, contact the [maintainer](https://github.com/cmyker) privately to arrange a reporting channel. A public issue should contain only a request for private contact.

Include the extension, VS Code, Git and operating system versions, a minimal synthetic repository and the observed effect. State which files, refs, credentials or user actions were involved. Remove tokens, personal paths, customer data, private URLs and real commit contents. If you suspect data loss, preserve a copy of the affected working tree and index before attempting repairs.

## Data and trust boundaries

- The extension runs local Git commands. Repository configuration, hooks and external tools can affect how Git behaves. Review projects and their hook scripts before trusting them.
- GitHub sharing requests a VS Code authentication session for GitHub with `repo` and `read:org` scopes. Review the owner, visibility and branch before accepting. A remote repository can exist even if a later commit or push fails.
- Commit suggestions and AI review can send changes and commit context to a language model selected through VS Code. Omit these actions for sensitive material unless your provider and project policies permit them. File-size and binary filters are not secret detection.
- The development hooks run repository code locally. They use the installed ESLint package and never need a GitHub token. The editor tests use temporary profiles. GitHub and model interactions in Node tests must use test doubles.

After a fix, add a regression test with sanitized input and check the packaged extension before release.
