# Corvix acceptance scenarios for the first release

[English](acceptance.en.md) / [简体中文](acceptance.md)

[Project home](../../README.md) / [Requirements](requirements.en.md) / [Modules](../architecture/modules.en.md)

**Alpha coverage (2026-12-22).** Automated tests use local stand-ins and loopback services. “Real tools” means the real Codex CLI or models on OpenRouter, run only in small temporary repositories.

| Scenario | Automated | Real tools |
| --- | --- | --- |
| T01 Local CLI only | Full scenario | Codex completed two small tasks, reviewed by another model |
| T02 User-configured model only | Parts covered, full scenario not run | The built-in agent completed one small task. Rejecting a patch first was not tried |
| T03 Combined review and revision | Full scenario | Reviews found no issues, so rework was not reached |
| T04 Existing changes and concurrent edits | Parts covered, full scenario not run | Not done |
| T05 Interruption and restart | Parts covered, full scenario not run | Not done |
| T06 Chat-only model | Parts covered, full scenario not run | Not done |
| T07 Cancel sending and change hosts | Cancelling, sending one file and changing hosts checked separately | Not done |
| T08 Stale results | Edited and added files checked. The remaining cases were not combined | Not done |
| T09 Failed or rejected verification | Parts covered, full scenario not run | Not done |

Project conversations were added later and are not part of these nine scenarios. Their plans, reviews, rework, acceptance and commits have been run end to end once with a Codex stand-in and once with a loopback model service. A real model service completed step 1 through to the automatic commit. The real Codex CLI has only handled short conversations.

Skills are not part of the nine scenarios either. Automated tests cover malicious archives and links, reading before installing, update diffs, enabling project skills by content, disabling during a run, retrying after a failure, switching models and export checks, all with local stand-ins and a loopback GitHub. With the real Codex CLI we only confirmed that it can load skills from a given folder, without running a turn. The real GitHub has not been contacted.

## Sample and prerequisites

Prepare a disposable local Git repository and keep a copy of the previous order export template. The sample task adds an optional notes column.

- With the option off, column names, order and contents stay unchanged.
- With the option on, append just one notes column at the end. Empty values, commas, double quotes and line breaks must round-trip correctly.

## Scenarios

| ID and scenario | Requirements | Steps | Expected result |
| --- | --- | --- | --- |
| T01 Local CLI only | F01, F02, F03, F04, F10, F16 | Without configuring an API service, use an existing CLI to implement the change. Inspect the diff and check records. | The CLI can complete the change on its own and the user can accept it. The default export remains compatible with the old template. No automatic commit occurs. |
| T02 User-configured model only | F05, F06, F07, F08, F09, F10, F14 | Without installing a coding CLI, reject the first patch. Then approve a new patch and the check command. | The first rejection leaves files unchanged. Only agreed files change afterward. Actual checks cover all four edge cases. |
| T03 Combined review and revision | F10, F11, F12, F15, F16 | Have the first version change the default template incorrectly. After review, send only the compatibility finding back to the executor. Fix and retest. | The executor receives only the selected finding, necessary location details and the requirements. Both versions remain traceable. Current acceptance uses only valid evidence from the revised version. |
| T04 Existing changes and concurrent edits | F01, F08, F10 | Start a task in a repository with existing changes. In a separate clean sample, edit the target file externally after previewing a patch. | The first task cannot be created, and the user is asked to commit or move the changes. In the second, the stale patch cannot overwrite the file. Existing user content is preserved. |
| T05 Interruption and restart | F02, F04, F13 | Simulate a disconnect during a CLI write. Try dispatching again after restart. | Block new writes while the previous process state is unknown. Resume only after confirming process exit and inspecting the working tree. |
| T06 Chat-only model | F06, F07, F09 | Simulate working text responses with failed tool result delivery. Separately simulate authentication failure, rate limiting and timeout. | When only text works, allow only text analysis and review. Identify the failing stage. Never claim an action ran when it did not or switch services automatically. |
| T07 Cancel sending and change hosts | F05, F11, F14 | Change the service host, cancel a review, then authorize sending just one file. | The old key stays off the new host. Cancellation sends no request. The material sent matches the preview, and logs contain no plaintext key. |
| T08 Stale results | F10, F15, F16 | After checks, separately edit a reviewed file, add a relevant file and change the lockfile. Reopen the task and receive a late result. | The original result remains available. The current version calls for new checks. Neither a late result nor earlier manual verification can enable current acceptance. |
| T09 Failed or rejected verification | F09, F15, F16 | Reject a command, run a failing check, then rerun just one test case. | Show the sequence of not run, failed and partially passed. Keep untested areas and risks visible. Do not report a full regression pass. |

## Recording results

For each run, record the scenario ID, app version, tools and environment, sample version, actual steps, expected and observed results, and gaps in coverage. Use redacted examples as evidence. Keep real keys, customer data and private repository contents out of public issues.
