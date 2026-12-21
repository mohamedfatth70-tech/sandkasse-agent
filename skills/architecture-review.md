---
name: architecture-review
description: Evaluate system architecture, design patterns, modularity, scalability and operational concerns.
version: 1.0.0
tags:
  - architecture
  - design
  - scalability
---

# Architecture Review

## Procedure
1. **Inventory**: list top-level directories, entry points, deployment descriptors and configuration. Build a mental map of components and their dependencies using `list_files` and `grep_search` for imports.
2. **Boundaries**: identify layers and modules. Check that dependencies point in one direction and that domain logic does not depend on frameworks or I/O details.
3. **Patterns**: name the patterns in use (layered, hexagonal, event-driven, plugin, pipeline) and judge whether they are applied consistently.
4. **Data and state**: where state lives, consistency expectations, migration story, caching and invalidation.
5. **Failure and resilience**: timeouts, retries with backoff, idempotency, back-pressure, graceful shutdown, partial failure behaviour.
6. **Scalability**: bottlenecks, blocking calls on hot paths, unbounded queues or memory, horizontal scaling blockers.
7. **Security and compliance**: trust boundaries, least privilege, secrets management, audit trail.
8. **Observability**: structured logging, metrics, tracing, health checks.
9. **Change cost**: how hard is it to add a feature, swap a provider, or test a module in isolation?

## Output format
1. One-paragraph architecture summary.
2. Strengths worth keeping.
3. Risks ranked by impact with evidence (`file` references).
4. Recommended changes in order, each with effort (S/M/L) and the risk it removes.
5. Open questions for the maintainers.

## Rules
- Argue from the code you read, not from assumptions about the framework.
- Prefer incremental refactors over rewrites unless evidence demands otherwise.
