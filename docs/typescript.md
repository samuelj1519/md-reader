# TypeScript conventions

Compiler flags (`tsconfig.base.json`) and single-pass typed Oxlint (`.oxlintrc.json`) enforce type safety mechanically. This guide covers practices linters do not enforce.

## Practices beyond lint

- **Model untrusted data as `unknown`**: Never assert shapes with `as`. Parse external payloads at adapters/boundaries using `zod` and narrow via discriminated unions or type guards.
- **Immutability by default**: Mark exported object properties `readonly`, use `readonly T[]` in public signatures, and prefer `as const` for fixed lookup tables.
- **Explicit public return types**: `isolatedDeclarations: true` requires explicit return types on exported functions so declaration emit stays fast and decoupled from implementation inference.
- **Explain every suppression**: Whenever you add an `oxlint-disable` comment (or `@ts-expect-error`), state _why_ the suppression is required and what invariant makes it safe.
- **Named exports everywhere**: Keep named exports across `src/` (`vitest.config.ts` is the only default-export exception).
- **Type-level tests**: Add `*.test-d.ts` files with Vitest `expectTypeOf` when designing generic helpers or public library contracts.
