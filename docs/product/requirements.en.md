# Corvix product requirements for the first release

[English](requirements.en.md) / [简体中文](requirements.md)

[Project home](../../README.md) / [Modules](../architecture/modules.en.md) / [Acceptance scenarios](acceptance.en.md)

This outline describes the behavior of the first release. Feature IDs connect the modules to the acceptance scenarios.

**Alpha status (2026-12-22).** F01–F16 are all implemented and covered by automated tests. Real tools have had small-scale checks only, as described in the [acceptance scenarios](acceptance.en.md). [What changed in the Alpha](#what-changed-in-the-alpha) lists the differences from the original plan.

## Ways to work

| Available tools | Getting started | When to finish |
| --- | --- | --- |
| Local CLI only | Choose a local repository and an installed tool. Use the existing login without setting up a model service. | The user decides after reviewing the diff and check records. |
| Model service only | Provide the endpoint, key and model ID. Once tool calls have been verified, the built-in agent proposes a patch. | The user approves the patch and checks separately, then reviews the results. No coding CLI is required. |
| Both | The local CLI implements the change. A model configured by the user independently reviews selected material. The user chooses which findings to return to the original CLI. | Check the revised version again and retain the previous version’s feedback and evidence. |

## Features

| ID | Feature | Observable behavior |
| --- | --- | --- |
| F01 | Open a local repository | Show the actual directory, branch, baseline and existing changes. Work happens in a separate worktree based on committed code only. A single task requires a clean working tree. A project conversation can leave out uncommitted changes after confirmation. Never clean up or overwrite changes automatically. |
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
| F12 | Request revisions by finding | Leave findings unselected by default. After confirmation, return only the chosen findings, necessary location details and the requirements to the executor. Mark the revision as awaiting verification. |
| F13 | Coordinate writes and interruptions | Dispatch only one writer at a time to each actual directory. While the state is uncertain, allow only snapshots and diagnostics. Never replay operations with unknown outcomes automatically. |
| F14 | Show outbound scope and usage | Show the recipient, material to send and possible costs. Send no request if the user cancels before transmission. Show the cache hit rate and cost, and state whether the figure is a list-price equivalent or an actual charge. Keep unknown usage distinct from zero and never switch to a paid service automatically. |
| F15 | Identify stale results | Request another check when code, relevant new files, dependencies or acceptance criteria change. Associate late results only with their original version. |
| F16 | Record user acceptance | Summarize current evidence, untested areas and blockers for each criterion. Let the user request more tests, return the work, accept it or finish with risks. In a step-by-step conversation, commit each accepted step to the local task branch. Commit nothing otherwise. Never merge, push or deploy automatically. |

## What changed in the Alpha

The original list was written for small tasks with a clear goal. Trials showed that larger work needs discussion first and then separate steps, so the Alpha adds the following.

| Addition | Behavior |
| --- | --- |
| Project conversations | Open a project and talk over several turns. Read-only by default, until the user allows changes. |
| Step-by-step plans | The model proposes a plan. The user edits and confirms it, then reviews, accepts and commits one step at a time. |
| Switching models mid-conversation | Move between Codex and model services and keep the context. Each recipient is approved once per conversation. |
| Files tab | Browse the task directory and preview files. Dependencies, build output and credential files are hidden. |
| Skills | Write a routine once and use it in conversations. Skills can be written, imported and exported, or installed and updated from public GitHub repositories. Every file can be read before installing, project skills start disabled, and no skill loosens a permission. |
| Two themes | 锋刃 (Blade) and 水墨 (Ink), with the same layout. |

As a result, the first release no longer rules out every commit after acceptance. Commits happen only in step-by-step conversations, on the local task branch, after checking that the content matches what was accepted.

## Scope of the first release

Start with implementation and review on one machine and in one repository. The first release excludes additional platforms, usage totals across tasks, team orchestration, account sync, cloud execution and a full IDE. Installers, signing, notarization and system proxy support are planned before a public beta.

Users can still view history after closing a task. Manual verification stays with the version it covers. Display checks that have not run, failed, partially passed, passed for the current version or become stale as distinct states.
