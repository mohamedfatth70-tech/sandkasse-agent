---
name: documentation
description: Generate and maintain accurate technical documentation such as READMEs, API docs and architecture notes.
version: 1.0.0
tags:
  - documentation
  - readme
  - docs
---

# Documentation

## Procedure
1. **Audience and purpose**: decide who reads this (new contributor, operator, API consumer) and what they need to do after reading.
2. **Gather facts from the code**: scripts in `package.json`, environment variables (`grep_search` for `process.env`), public exports, CLI flags, config schemas, directory layout. Never document behaviour you did not verify.
3. **Structure**: overview, quick start, configuration reference, architecture, security model, troubleshooting, contributing. Use only the sections that apply.
4. **Write** short sentences, concrete commands in code blocks, and tables for configuration reference.
5. **Examples**: run each command you document with `shell_execute` when possible so examples are known to work.
6. **Maintain**: when updating, diff the existing doc against the code and fix stale statements; keep the existing tone and headings.

## Rules
- Prefer `edit_file` for updates to existing documents; use `write_file` only for new files.
- Mark anything unverified as "unverified" rather than guessing.
- Do not paste secrets, tokens or internal hostnames into documentation.
- Keep generated API reference in sync with types; link to source instead of duplicating long code.

## Output
Summarise which files were created or changed and which facts still need maintainer confirmation.
