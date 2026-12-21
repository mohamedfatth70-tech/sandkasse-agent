---
name: typescript-development
description: Apply professional TypeScript practices when writing or changing TypeScript and Node.js code.
version: 1.0.0
tags:
  - typescript
  - nodejs
  - development
---

# TypeScript Development

## Before writing code
- Read `tsconfig.json`, `package.json` and two neighbouring files to match conventions (module system, naming, error style, test framework).
- Search for an existing helper before adding a new one.

## Practices
- Keep `strict` semantics: no `any` unless unavoidable and commented; prefer `unknown` plus narrowing.
- Model states with discriminated unions; use `readonly` and `as const` for fixed data.
- Validate every external input (HTTP bodies, env vars, files, model output) with Zod and derive types via `z.infer`.
- Use `async/await`; always handle rejections; pass `AbortSignal` through long operations.
- Return typed results or throw specific `Error` subclasses; never swallow errors silently.
- Prefer small pure functions and dependency injection (pass collaborators in) to make testing simple.
- Use ESM imports with explicit extensions when the project uses `NodeNext`.
- Avoid enums with side effects; prefer string-literal unions.
- Do not add dependencies lightly; check size, maintenance and licence first, and ask before installing.

## Workflow
1. Make the smallest change that solves the problem.
2. Run the type checker and tests with `shell_execute` (for example `npx tsc --noEmit`, `npx vitest run`).
3. Fix what you broke; report what you could not run.

## Output
Summarise what changed, why, and how you verified it. Mention follow-ups you deliberately left out.
