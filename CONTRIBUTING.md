# Contributing

Thank you for contributing to this repository.

## Development setup

1. Ensure Node.js `>=24.2.0` is installed (see `.node-version`).
2. Install dependencies and enable the lightweight pre-commit hook:

```bash
npm install
git config --local core.hooksPath .githooks
```

## Workflow

1. Create a focused branch from `main`.
2. Make your changes following [docs/architecture.md](./docs/architecture.md) and [docs/typescript.md](./docs/typescript.md).
3. Run the fast loop while iterating:

```bash
npm run fix
npm run check
```

4. Before opening a pull request, pass the full offline delivery gate (and guardrail probes if you modified configs or tooling):

```bash
npm run check:full
npm run check:guardrails
```

5. For nontrivial architectural changes, include an ADR ([docs/adr/0000-template.md](./docs/adr/0000-template.md)) or verification summary ([docs/templates/task-record.md](./docs/templates/task-record.md)).

## Guidelines

- Keep pull requests small, focused, and backed by tests.
- Do not add dependencies, change `package.json#exports`, or weaken compiler/lint/architecture rules without explaining the trade-off in the PR description.
- All participants agree to follow [CODE_OF_CONDUCT.md](./CODE_OF_CONDUCT.md).
