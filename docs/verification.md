# Verification & collaboration

## Tiered offline verification

1. **Commit tier (`.githooks/pre-commit`, <1s)**: Checks formatting and fast syntax lint on staged files only.
2. **Iteration tier (`npm run check`, seconds)**: Runs `typecheck`, single-pass typed `oxlint`, `dependency-cruiser`, and Vitest unit tests.
3. **Delivery / PR tier (`npm run check:full`)**: Unified offline DoD shared by developers, agents, and CI (`check`, Prettier, `knip`, type tests, V8 coverage report, `dist/` build).
4. **Guardrail falsifiability (`npm run check:guardrails`)**: Runs negative violation probes in an isolated temp copy to prove `depcruise` and `oxlint` actually fail on forbidden imports and globals.
5. **Scheduled audit (`.github/workflows/security.yml`)**: Runs `npm audit --omit=dev` weekly so registry outages never block local or sandboxed development.

## Concurrent work

- Use isolated Git worktrees (`.worktrees/<task>`) with one writer per file, contract, and `package-lock.json`.

## Independent review

For nontrivial architecture, template, or contract changes, use a fresh-context reviewer session and record evidence in [docs/templates/task-record.md](templates/task-record.md).
