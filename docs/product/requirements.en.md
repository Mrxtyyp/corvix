# Corvix product requirements for the first release

[English](requirements.en.md) / [简体中文](requirements.md)

[Project home](../../README.md) / [Modules](../architecture/modules.en.md) / [Acceptance scenarios](acceptance.en.md)

This outline describes planned behavior. Feature IDs connect the modules to the acceptance scenarios. A passing result here describes an expectation.

## Ways to work

| Available tools | Getting started | When to finish |
| --- | --- | --- |
| Local CLI only | Choose a local repository and an installed tool. Use the existing login without setting up a model service. | The user decides after reviewing the diff and check records. |
| Model service only | Provide the endpoint, key and model ID. Once tool calls have been verified, the built-in agent proposes a patch. | The user approves the patch and checks separately, then reviews the results. No coding CLI is required. |
| Both | The local CLI implements the change. A model configured by the user independently reviews selected material. The user chooses which findings to return to the original CLI. | Check the revised version again and retain the previous version’s feedback and evidence. |

## Features

| ID | Feature | Observable behavior |
| --- | --- | --- |
| F01 | Open a local repository | Show the actual directory, branch, baseline and existing changes. Require a clean working tree before the first write of a new task. Never clean up or overwrite changes automatically. |
| F02 | Create and reopen tasks | Record the goal, acceptance criteria and execution method. Check the repository, session and unfinished operations when reopening. Repeated clicks start the task only once. |
| F03 | Connect an existing tool | Discover a local CLI or let the user select one. Distinguish a missing installation, unknown login status and readiness to run. |
| F04 | Run and stop | Use the original tool for authorization. Show live output and the actual exit status. Distinguish a stop request, a confirmed stop and an unknown state. |
| F05 | Configure a model service | Configure the endpoint, protocol, key and model ID. Store credentials in the system credential store. Require fresh authorization if the host changes. |
| F06 | Check capabilities | With consent, test chat, tool requests and the return of tool results using a sample free of project content. A chat-only model can analyze selected material. |
| F07 | Read and locate code | Find code only within the permitted scope. Identify references and explain omissions. Keep read permission separate from permission to send content externally. |
| F08 | Confirm and apply a patch | Preview changes file by file and call attention to deletions. Write nothing on rejection. Stop if the original content changes after approval. Report each partial failure. |
| F09 | Run a specified check | Show the command, arguments, directory and purpose each time. Execute after approval. Retain the exit status, coverage and necessary redacted output. |
| F10 | Inspect changes in the current round | Distinguish staged, unstaged and new files. Leave untracked files unselected by default. Show what was truncated or omitted. |
| F11 | Request an independent read-only review | Preview the recipient, requirements, acceptance criteria, selected changes and examples. Exclude the implementation session, credentials and local tools from the request. |
| F12 | Request revisions by finding | Leave findings unselected by default. After confirmation, return only the chosen findings and necessary location details to the original CLI. Mark the revision as awaiting verification. |
| F13 | Coordinate writes and interruptions | Dispatch only one writer at a time to each actual directory. While the state is uncertain, allow only snapshots and diagnostics. Never replay operations with unknown outcomes automatically. |
| F14 | Show outbound scope and usage | Show the recipient, material to send and possible costs. Send no request if the user cancels before transmission. Keep unknown usage distinct from zero and never switch to a paid service automatically. |
| F15 | Identify stale results | Request another check when code, relevant new files, dependencies or acceptance criteria change. Associate late results only with their original version. |
| F16 | Record user acceptance | Summarize current evidence, untested areas and blockers for each criterion. Let the user request more tests, return the work, accept it or finish with risks. Never commit, merge or deploy automatically. |

## Scope of the first release

Start with sequential implementation and review on one machine and in one repository. Parallel read-only analysis and development in multiple worktrees are deferred. The first release excludes handing off ongoing edits between tools, support for additional platforms, aggregated usage, team orchestration, account sync, cloud execution and a full IDE.

Users can still view history after closing a task. Manual verification stays with the version it covers. Display checks that have not run, failed, partially passed, passed for the current version or become stale as distinct states.
