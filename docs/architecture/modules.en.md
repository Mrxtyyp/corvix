# Corvix modules for the first release

[English](modules.en.md) / [简体中文](modules.md)

[Project home](../../README.md) / [Requirements](../product/requirements.en.md) / [Acceptance scenarios](../product/acceptance.en.md)

The first release centers on a desktop workbench. One repository holds the public components. The eight modules below share task IDs, versions and evidence. Their responsibilities guide planning. The source directories and independently releasable packages have yet to be decided.

| Module | Primary features | Inputs and outputs | Related scenarios |
| --- | --- | --- | --- |
| Projects and tasks | F01, F02 | Take a repository, task goal and acceptance criteria. Provide the task, round and current executor. | T01, T04, T05 |
| Local CLI | F03, F04 | Connect the user’s existing coding tool and provide its session, output and verifiable exit status. | T01, T05 |
| Model integration | F05, F06 | Manage service settings and credential references. Provide verified support for chat, tool requests and returning results. | T02, T06, T07 |
| Built-in agent | F07, F08, F09 | Locate code, propose patches and request checks within the authorized scope. Record actual execution results. | T02, T04, T06, T09 |
| Changes and versions | F10, F15 | Compare local changes with the task baseline, identify material available for review and determine whether past evidence still applies. | T01, T02, T03, T04, T08, T09 |
| Review and revision | F11, F12 | Request an independent review of selected material and return the user’s chosen findings and locations to the original CLI. | T03, T07 |
| Execution and authorization | F13, F14 | Coordinate exclusive write access, interruption recovery, outbound permissions and cost notices. Explain why an action can run or needs confirmation. | T02, T05, T07 |
| User acceptance | F16 | Collect evidence, gaps, issues and the user’s decision for each acceptance criterion. | T01, T03, T08, T09 |

## How the workbench connects the modules

- **Run** shows the current repository, task, executor and actions waiting for approval. The CLI and the built-in agent manage separate sessions. Both must pass the write checks.
- **Review** places changes and findings side by side. The first request sends selected review material. When requesting revisions, the user previews the selected findings separately. Each recipient requires its own confirmation.
- **Acceptance** lists runs, applicable versions and coverage gaps by criterion. History is read-only. Switching tasks or versions never transfers authorization or eligibility for acceptance.

## Rules shared across modules

| Event | Expected workbench behavior |
| --- | --- |
| The same directory opens under two different paths | Resolve the actual working directory and dispatch only one writer. Check the working tree again after external edits. |
| The target or material changes after preview | Revoke the previous confirmation, show the new content and request authorization again. |
| Contact with a process is lost or the outcome of a write is unknown | Pause further writes. Keep the last confirmed record. Check the process state and actual changes before continuing. |
| The version changes during a round | Keep the round. Earlier checks, reviews and manual verification stay with their original version and cannot enable acceptance of the current version. |
| The CLI exits normally or a review finds no issues | Record execution and review outcomes separately. Neither establishes that checks passed. |

## Public scope

Public documentation describes user-visible behavior and the information exchanged between modules. Keep core implementations whose publication is undecided separate from the public repository. The public components should explain their dependencies, demonstrate examples and support verification of observable behavior on their own.
