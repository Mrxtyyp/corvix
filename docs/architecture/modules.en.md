# Corvix modules for the first release

[English](modules.en.md) / [简体中文](modules.md)

[Project home](../../README.md) / [Requirements](../product/requirements.en.md) / [Acceptance scenarios](../product/acceptance.en.md)

The first release centers on a desktop workbench kept in one repository. The eight modules below are divided by responsibility and share task IDs, versions and evidence.

The program has three layers that communicate only through messages.

- **Interface** (`src/`, React). Shows state and sends requests. It has no file system or network access.
- **Scheduler** (`runtime/scheduler.cjs`, a separate process). Stores tasks, checks authorization, dispatches runs and decides versions. It authorizes and starts every run.
- **Runners** (`runtime/*-runner.cjs`). Each run starts its own process group and exits when it finishes.

| Module | Primary features | Inputs and outputs | Related scenarios | Code |
| --- | --- | --- | --- | --- |
| Projects and tasks | F01, F02 | Take a repository, task goal and acceptance criteria. Provide the task, round and current executor. | T01, T04, T05 | `runtime/repo.cjs`, `state.cjs`, `src/sidebar.tsx`, `chat.tsx`, `repo.tsx` |
| Local CLI | F03, F04 | Connect the user’s existing coding tool and provide its session, output and verifiable exit status. | T01, T05 | `runtime/clis.cjs`, `codex.cjs`, `codex-runner.cjs`, `codex-chat-runner.cjs`, `claude.cjs` |
| Model integration | F05, F06 | Manage service settings and credential references. Provide verified support for chat, tool requests and returning results. | T02, T06, T07 | `runtime/settings.cjs`, `secrets.cjs`, `stream.cjs`, `src/settings.tsx` |
| Built-in agent | F07, F08, F09 | Locate code, propose patches and request checks within the authorized scope. Record actual execution results. | T02, T04, T06, T09 | `runtime/agent-runner.cjs`, `agent-tools.cjs`, `plan.cjs` |
| Changes and versions | F10, F15 | Compare local changes with the task baseline, identify material available for review and determine whether past evidence still applies. | T01, T02, T03, T04, T08, T09 | `runtime/snapshot.cjs`, `repository.cjs`, `src/diff.ts`, `files.tsx` |
| Review and revision | F11, F12 | Request an independent review of selected material and return the user’s chosen findings and locations to the executor. | T03, T07 | `runtime/review.cjs`, `cli-review.cjs` |
| Execution and authorization | F13, F14 | Coordinate exclusive write access, interruption recovery, outbound permissions and cost notices. Explain why an action can run or needs confirmation. | T02, T05, T07 | `runtime/scheduler.cjs`, `main.cjs`, `redact.cjs`, `purge.cjs`, `usage.cjs` |
| User acceptance | F16 | Collect evidence, gaps, issues and the user’s decision for each acceptance criterion. | T01, T03, T08, T09 | `runtime/state.cjs`, `repo.cjs`, `src/repo.tsx`, `overview.tsx` |

**Skills, added in the Alpha,** span the built-in agent, local CLI and authorization modules. Their code is separate.

| Code | Responsibility |
| --- | --- |
| `runtime/skills.cjs`, `zip.cjs` | Parse `SKILL.md`, read a folder in one pass and fingerprint it, read and write ZIP files |
| `runtime/skill-store.cjs` | Enabled state, installs, updates, exports, and the authorization check before each use |
| `runtime/skills-github.cjs` | Parse repository addresses, pin a commit and download it |
| `runtime/skill-copies.cjs` | Prepare verified copies for Codex and remove them after the run |
| `runtime/local-paths.cjs` | Remove local paths before a conversation goes to another model |
| `src/skills.tsx`, `skill-view.ts` | The Skills page and the `/` menu in the message box |

Only the scheduler decides authorization. The built-in agent is checked again each time it reads a file from a skill, and runners never learn where the skill folder is. Codex reads verified copies only.

## How the workbench connects the modules

- **The left panel** lists conversations and tasks by project and marks the ones that need attention, such as a pending approval or review.
- **The middle** holds the conversation or task. Patches, commands and outbound requests waiting for approval appear here. The CLI and the built-in agent manage separate sessions. Both must pass the write checks.
- **Overview and files**, in the right panel, summarize the plan, criteria, changes, commands, reviews, commits and usage, and let the user browse the task directory.
- **Changes and reviews**, in the right panel, show changes and findings. The first request sends selected review material. A revision returns the findings the user picked. The executor and the reviewer are confirmed as separate recipients.
- **Acceptance**, in the right panel, lists evidence and applicable versions by criterion. History is read-only. Switching tasks or versions never transfers authorization or eligibility for acceptance.

## Rules shared across modules

| Event | Expected workbench behavior |
| --- | --- |
| The same directory opens under two different paths | Resolve the actual working directory and dispatch only one writer. Check the working tree again after external edits. |
| The target or material changes after preview | Revoke the previous confirmation, show the new content and request authorization again. |
| Contact with a process is lost or the outcome of a write is unknown | Pause further writes. Keep the last confirmed record. Check the process state and actual changes before continuing. |
| The version changes during a round | Keep the round. Earlier checks, reviews and manual verification stay with their original version and cannot enable acceptance of the current version. |
| A skill is disabled, removed or changed | Stop sending it to new recipients and stop reads of its files at once. Do not retry an unsent message with it. A recipient that has already seen it keeps its history. |
| A conversation goes to another model | First drop removed skills, command output and old summaries, then make recognized local paths relative. Leave the user’s own words as written. |
| The CLI exits normally or a review finds no issues | Record execution and review outcomes separately. Neither establishes that checks passed. |

## Public scope

This repository contains the full Alpha source. Public documentation describes user-visible behavior and the information exchanged between modules. Examples use fictional or redacted data only.
