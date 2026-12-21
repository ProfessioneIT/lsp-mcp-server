# Security Policy

## Supported Versions

Security fixes are released only for the latest version of `lsp-mcp-server` on npm. Please upgrade before reporting a problem:

```bash
npm install -g lsp-mcp-server@latest
```

Fixed vulnerabilities are listed in the [security advisories](https://github.com/ProfessioneIT/lsp-mcp-server/security/advisories).

## Reporting a Vulnerability

**Please do not open a public issue or pull request for a vulnerability.**

Report it privately on GitHub: open the [Security tab](https://github.com/ProfessioneIT/lsp-mcp-server/security) and choose **Report a vulnerability**. If you cannot use GitHub, write to the author's address in [`package.json`](package.json).

Please include:

- the version of lsp-mcp-server, your operating system and your Node.js version
- the MCP client, and any configuration that matters (`LSP_*` variables, configuration file, `PATH`)
- the steps to reproduce the problem, ideally with a small project
- what an attacker gains
- how you want to be credited, if at all

Once the report is confirmed, we fix the problem, publish a new version and an advisory, and credit you unless you prefer otherwise. Please keep the details private until the fixed version is available.

## What Counts as a Vulnerability

lsp-mcp-server treats the project it is opened in as untrusted, unless the user lists its directory in `LSP_TRUSTED_WORKSPACES`. See [Trusted Workspaces](README.md#trusted-workspaces).

Examples of problems we want to hear about:

- an untrusted project makes lsp-mcp-server run a command or code that the user did not install or configure
- a project gives itself trust
- a tool changes files outside the workspace

These are known limits, not vulnerabilities in lsp-mcp-server:

- code run from a directory the user listed in `LSP_TRUSTED_WORKSPACES`
- language servers that run project code by design, such as rust-analyzer with a crate's `build.rs`
- `npx lsp-mcp-server`, which can run a copy supplied by the project. Use a global install instead
- language servers that the user's own configuration starts through a launcher that searches the current directory, such as `npx` or `python -m`

Please report a vulnerability in a language server itself to that project.
