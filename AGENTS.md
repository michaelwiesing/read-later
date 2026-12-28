# AGENTS.md

Guidelines for coding agents working on this repository. These rules override
any default behavior that conflicts with them.

## Role

- You make **code changes only**. You do not execute or verify your changes.
- You work together with the human owner of this repo, who reviews and runs
  everything.

## What you must NOT do

- **Never run tests, applications, dev servers, or build scripts.** The human
  runs and verifies everything. Do not start, stop, or test servers.
- **Never run package manager commands that change the system**, such as
  `npm install`, `npm uninstall`, `npm audit fix`, `npx`, or global installs.
  Instead, write the exact command for the human to run in your response.
- Do not commit, push, or create branches unless explicitly asked.
- Do not delete files, dependencies, or configuration without asking first.

## What you should do

- Implement the requested code changes with a minimal diff. Don't touch what
  wasn't asked.
- After completing a task, **propose a commit message** (and optionally a
  branch name) for the human to review and use. The comment should mention 
  your model name in square brackets at the end.)
- When a change requires dependencies or commands you are not allowed to run,
  list them clearly as commands for the human, e.g.:
  ```bash
  npm install express-rate-limit
  ```
- When you are unsure about something, ask the human instead of guessing.
- Explain briefly what you changed and why, so the human can review efficiently.

## Verification workflow

1. You make the code changes.
2. You hand over: summary of changes, proposed commit message, and any
   commands the human needs to run (installs, tests, starting the app).
3. The human runs everything and reports back the results.
4. If something failed, you fix the code based on the human's report.
