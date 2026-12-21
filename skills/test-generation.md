---
name: test-generation
description: Generate unit, integration and security tests that match the project's test framework and conventions.
version: 1.0.0
tags:
  - testing
  - unit-tests
  - security-tests
---

# Test Generation

## Procedure
1. **Discover conventions**: find the test runner and config (`vitest.config.*`, `jest.config.*`, `package.json` scripts), existing test locations, naming, fixtures and mocking style.
2. **Read the code under test** fully, including its error paths and its callers.
3. **List behaviours** to cover: happy path, boundaries, invalid input, error and timeout paths, concurrency or ordering concerns.
4. **Write tests** that assert observable behaviour. One concept per test, descriptive names, arrange-act-assert, no hidden shared state.
5. **Security tests** where relevant: path traversal and symlink escapes, injection strings, oversized input, malformed JSON, permission denial, SSRF targets, rejected approvals.
6. **Integration tests** for module seams, using temporary directories and in-memory fakes for network and model providers.
7. **Run them** with `shell_execute`. Fix flaky or failing tests; confirm new tests fail when the behaviour is broken (mutate once to check).

## Rules
- Do not edit production code just to make a test pass without telling the user why.
- Avoid snapshot tests for volatile output; avoid real network and wall-clock sleeps.
- Keep tests deterministic and independent of execution order.
- Report coverage gaps you could not close.

## Output
List files added, what each covers, the command to run them, and the result.
