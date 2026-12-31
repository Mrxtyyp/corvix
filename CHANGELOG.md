[English](CHANGELOG.md) / [简体中文](CHANGELOG.zh-CN.md) · [Getting started](README.md)

# Corvix release notes

## Alpha · Unreleased

Updated 2026-12-30. Source version `0.2.0-beta.1` is unreleased. The published test DMG is still `0.1.4-rc.5` (104.5.11).

- Keep Claude Agent Teams off by default for embedded Claude Code sessions. Continue using Task center for multi-role work. See the [assessment](docs/product/acceptance.en.md#claude-agent-teams).
- Open an interactive terminal from a Git project chat on macOS or Windows using a configured local tool. Confirm each launch separately and review multiline pastes. See [desktop checks](docs/product/acceptance.en.md#interactive-terminal).
- Use DeepSeek Harness and Claude Code in multi-turn text chats. Configure once, select a provider and model, and continue after restarting. Previous replies keep their original authors. See [verification notes](docs/product/acceptance.en.md#terminal-chat).
- Connect Antigravity over ACP in project chats. Read available models, confirm the recipient, stream text, cancel, reconnect and confirm retries after uncertain results.
- Manage local Codex and Claude Code entries under Terminal agents. Reuse model choices across supported workflows and keep bindings when disabling an idle tool.
- Reduced oversized headings and adjusted the workbench, settings and conversation text while retaining button hit areas.
- Check the stable or beta channel in About. Periodic checks are optional. Review the notes, download in the background and confirm before restarting.
- Verify the download against the expected digest, Developer ID team, app identity and Gatekeeper. Pause installation for active or uncertain work.
- Build numbers now default to a value derived from the commit history. Maintainers can preview the release and checksum before publishing.

### Added
- Windows x64 developers can build a per-user MSI with desktop and Start menu shortcuts. Newer installers replace the previous build. Uninstall preserves user data.
- Windows x64 developer preview with local per-user storage, Windows Credential Manager, Ctrl shortcuts and isolated CLI tasks. macOS retains its existing update channel.
- Test build `104.5.11` has a Developer ID signature and an Apple notarization ticket stapled to the DMG. The distribution digest covers the stapled file. A timed-out request can resume by submission ID.
- The private macOS DMG supports drag-to-Applications installation. New data and logs live in the user Library. The Corvix menu can reconnect to the original store. Local builds are ad hoc signed and unnotarized.
- Desktop sign-in now flags a username, email or password that exceeds the limit. Shorten it before signing in so you can submit the complete value.

- **Independent review** now flags oversized file selections and long paths. You can clear the selection and choose the files for this review. Previews and review history show separate counts for files, diffs and omitted diffs.
- **Task center.** Assign existing agents, review a delivery in parallel, route feedback to the developer and record a final decision for the checked version. Each outbound round needs confirmation.
- You can copy a team task draft while it is being submitted. If the connection drops or the result is unclear, the form keeps your text and lets you cancel or return to the template. A late reply no longer triggers a dispatch preview. If pasted requirements exceed a field limit, you can shorten the full text before proceeding. Quick setup keeps read-only instructions at the end of the draft.
- **Desktop sign-in.** Sign in with your website username or email and password, or authorize the device in a browser. Check credits and manage device sessions. Signing in does not upload local projects or artwork.
- The desktop account panel shows email verification status when the site reports it. Refresh the account to see changes. The email address stays off the panel.
- **Infinite canvas.** Connect text and reference images, generate images and videos, compare versions and submit batches. Video jobs with a saved remote ID can resume polling after a restart.
- Team and workflow confirmations now show the round and version. If the task changes, review it again before confirming. You can copy any rework notes before closing the dialog. Pasting more than 1,000 characters keeps the full rework request in the dialog and blocks confirmation until you shorten it.
- **Agent center.** Configure each role's instructions, model, skills, working directory and permissions. Search roles, copy or disable them, and reopen their conversations.
- Switching agents, changing the agent revision or losing the scheduler connection clears stale confirmations. The prompt about uncommitted changes names the agent that will start the chat.
- **Shared model settings.** Register API services and local CLIs once, then choose a compatible model for each workflow. The Chinese and English READMEs include screenshots of the new tools.
- Model services with matching names show their host and any non-default port. Search by the displayed host or use the position in Settings to distinguish services on the same host.
- **Real repositories.** Each task has its own worktree and `corvix/` branch. Your working directory stays as it was.
- New task and project chat dialogs stay open until creation succeeds. Edit and retry after a refusal, or copy your input before closing if the scheduler disconnects. Long titles, goals and acceptance criteria stay intact so you can shorten them before creating a task.
- **Executors.** The local Codex CLI, or a model service compatible with OpenAI Chat Completions. With a service, the built-in agent reads code, proposes patches and asks to run commands, and each one needs approval.
- Long agent names, descriptions and instructions stay intact for editing. Agent settings remain available to copy while saving. You can edit again after a refusal. Losing the connection clears the saving indicator and stops folder and skill requests. When copying an agent, the suggested name preserves whole characters and avoids names already used by active or disabled agents.
- **Independent review.** The full request is shown before it is sent, and selected findings can go back for rework. The reviewer can be a model service or a local CLI running read-only.
- Manual checks now close only after the new record is confirmed. You can edit a rejected entry or copy the source and notes if the version changes or the result is uncertain. The editor also keeps long pasted text intact and asks you to shorten the source or notes before recording them.
- **Project conversations.** Multiple turns, streamed replies and messages added while the agent is running. A conversation can be split into a plan whose steps are reviewed and accepted one at a time, and each accepted step is committed to the task branch. Folders that are not Git repositories are limited to conversation.
- If the scheduler disconnects, you can still copy your handoff or return note. Reopen the app to verify any handoff you already confirmed. If a note exceeds 1,200 characters, the editor keeps the full text and asks you to shorten it before previewing.
- **Switching models.** Move between Codex and model services within one conversation. Earlier content is handed to the new model. One service can hold several models.
- Remote checks now show the service name and full base URL. Select the model again if its destination, key binding status or check result changes before you confirm.
- **Settings.** Choose the executor and reviewer, manage model services and check tool-call support remotely. API keys go to the macOS keychain.
- If the scheduler disconnects, Settings keeps service and CLI fields available to copy and clears the API key field. An outdated save reply prompts you to verify the service. Settings flags long service names, addresses, keys, media model IDs and CLI paths before saving so that pasted values are never silently shortened.
- **Files tab.** Browse the task directory and preview files, with additions, changes and deletions marked.
- Replying or forwarding from the team timeline asks before replacing a draft. Long forwards and pasted text stay intact until you shorten them for preview. Quoted excerpts are labeled.
- **Skills.** Create, edit, search, enable and disable skills, and type `/` in a conversation to use them with Codex or a model service. Install from a folder, a ZIP file or a public GitHub repository after reading the files. Updates show a diff first, and exports are checked for keys, credential files and personal paths.
- **Skill drafts** can be copied while saving. If saving fails, you can keep editing. A late reply leaves a newer draft open. A connection loss prompts you to copy your draft before quitting. New skill fields and GitHub paths keep the full pasted text and prompt you to shorten it before saving or fetching.
- **Usage and cost.** Each turn shows the cache hit rate and cost, and states whether the figure is a list-price equivalent or an actual charge. Anything that cannot be worked out is shown as unknown.
- Project chat keeps the plan and goal editors open until the save is confirmed. You can revise oversized or rejected entries, or copy the original text from the open dialog if the result is uncertain.

- The remote model tests now check text and tool response timeouts separately. A stalled test server closes its connections after three seconds and the test fails.

### Changed
- Search the chat model catalog by full ID to see an exact match first. You can now page through all loaded candidates, compare long IDs and keep your selections.

- Selecting a generation card on a densely connected canvas now shows available inputs faster. The panel skips this search when no model service is available.
- Cost details now list all applicable price-check dates and explain where to verify Corvix credits. Completed chat turns with missing costs show an unknown amount.
- Chat and Overview now distinguish zero from missing token counts. An incomplete input or output total is marked unknown. Team and workflow records also flag estimated output counts.

- Task Center now dismisses dispatch previews when it loses its connection or becomes read-only. Your notes stay on the page. If you already confirmed, check the outcome before trying again. Workflow previews also keep long batch notes intact and ask you to shorten them before sending.
- The [install and upgrade checklist](docs/product/install-checklist.en.md) now covers stored worktree paths, moves within one volume and rollback compatibility.
- Added checks for canvas versions and media on reopen, model usage and cost sources, and review proxy selection.
- API reviews and remote model checks in Settings support proxy environment variables. Loopback requests always connect directly. If a request requires a proxy and its address is invalid, the request stops. See the [README](README.md#known-limitations).

- The Changes pane renders diff lines only while a file is expanded. Collapsed files keep their names, change counts and review selections. When a layer contains more than 250 files, filter by path, jump to a range or show selected files only. Your selections stay in place across pages.
- **New layout.** Conversations are grouped by project on the left and stay in the middle. Overview, files, changes, reviews and acceptance are in the right panel. There are two themes, 锋刃 (Blade) and 水墨 (Ink).
- After you press Send and switch pages, the app clears the original message once it appears in the conversation or queue. It keeps your later edits and newly selected skills.
- Buttons, fields and switches now have rounded corners and clearer emphasis. Consecutive setting changes collapse into one line, while notices such as the worktree scope and automatic rejections stay separate.
- The task center now prompts you to verify interrupted work after a restart. A pending approval for another role still takes priority.
- Switching models mid-conversation no longer hands over command output or old summaries, and recognized local paths become relative. In very long conversations, the earlier part keeps only what you said.
- After an interruption, queued messages now prompt you to check their status. Pasted and returned drafts keep their full text. If a message exceeds 20,000 characters or special characters make it too large to send, the app asks you to split it into parts.
- The full version number has moved from the footer to the bottom of the settings window.
- If the scheduler disconnects while you are on another page, the sidebar lets you return to the current conversation to copy a draft or view the current task.
- Earlier versions show the acceptance criteria as they were at the time. Older versions whose criteria changed before this update did not keep the original text and say so.
- If the canvas fails to save or the scheduler disconnects before you confirm a batch, the dialog explains that the batch has yet to be submitted and lets you return to the canvas.
- The order sample is no longer shown in the interface and remains only for automated tests.
- If the scheduler disconnects, the open canvas becomes read-only. You can switch pages and return in the same window to copy text even if the save is unconfirmed.

- The canvas gallery shows how many charges are still unknown and updates as results arrive. In an open canvas, an explicit zero from the service is distinguished from no recorded cost.

### Fixed
- Opening a repository no longer runs content filters or hooks defined in its own Git config, including those in submodules. Files that rely on such filters, such as Git LFS or git-crypt, appear as stored in the repository, and the chat says so.
- If a saved API key can't be read at startup, Corvix stops sending to model services and local CLIs and explains why. This covers chats, implementation, rework, reviews and remote checks. Unlock the keychain and choose **Read keys again** in Settings. Any copy of the key written in the meantime is then cleaned up.
- Unbinding or replacing a key, changing the service address or removing the service after unlocking also cleans up those copies before the old key is deleted. If the old key still can't be read, Corvix keeps it, says so in Settings and pauses sending until it is resolved.
- Messages containing U+2028 or U+2029 no longer break a chat or task.
- The built-in agent can view files that aren't UTF-8 but can no longer patch them, which used to corrupt the rest of the file.
- Invalid tool arguments and unreadable folders are reported to the model instead of leaving the task running. A command that leaves a detached process behind now finishes on time and says the process may still be running.
- If a run's process fails to start, or Corvix quits before recording it, the task is released and can be started again. Records from older versions still need manual verification.
- Renaming a member or editing its description no longer blocks ongoing team tasks. After changing instructions, model or permissions, review the difference in the task and continue with the current settings. Restoring earlier settings also works.
- Replacing an API key no longer blocks ongoing team tasks or fetching a video that was already submitted. Dispatch previews opened before the change must be reviewed again.
- Committing exactly what you accepted keeps a team task marked as completed. It is flagged if the content changed after acceptance, or if you staged or committed something else, including removing a file from the repository while leaving it on disk.
- Team tasks that use up their rework rounds no longer end as failed. Add another round, or record why you are not adopting the rework request and then accept the delivery yourself. The original verdict and your reason stay in the history.
- When a file, search, folder listing or command output is too long for the built-in agent, the result now says what was left out and how to read on. Command output keeps its beginning and end, so a failure on the last line is no longer lost. Results stay readable when a saved key that contains quotes or backslashes is masked.
- Your global Git ignore rules now apply. Ignored files such as `.DS_Store` no longer make a clean repository look modified, and they stay out of task branches.
- If you marked a criterion as failed by mistake, check it again on the same version. The latest manual check counts, and earlier ones stay in the history marked as replaced. A failed automated check is never overridden.
- When the disk is full, Corvix stops dispatching work and asks you to check free space. You can still stop running tasks. Previously the scheduler quit. If only the local log can't be written, tasks continue and you are no longer asked to retry something you already approved. Tasks that never started and reviews that were never sent now say why and no longer hold the worktree.
- Personal skills you placed in the skills folder yourself are now disabled when their files change elsewhere. Editing a changed skill no longer turns it back on. Review the current files and enable it again. If Corvix can't save a record of a skill's contents, the skill stays off until it can.
- Single Codex tasks always run with network access and extra writable folders turned off, whatever your Codex configuration says.
- Long Chinese review findings from a local CLI no longer contain occasional garbled characters.
- Handoff notes and unchanged selections are kept when the worktree or another role updates. Materials whose content changed need to be selected again.
- Unsaved member details are restored when you leave or cancel the form and open it again, with an option to start over. They are not kept after you quit.
- Corvix saves every canvas before restarting to install an update. If a canvas can't be saved, the update stops and asks you to check it first.
- Deleting a canvas card that is still generating now asks whether to stop it. Runs and costs from deleted cards are listed in the canvas overview, where you can put the card back.
- A canvas that exceeds the size limit now shows the reason instead of staying on "saving". It saves again automatically once you trim it.
- When a model service URL changes, the canvas updates card names and the side panel together. Links and imported images use the current model’s frame and reference options. Late replies no longer replace the current catalog.

- Dragging a connection on a large canvas now reuses the valid targets for the same source, keeping highlights responsive as the pointer moves.
- Long unbroken errors in the agent editor now wrap and scroll so the form and actions remain accessible.
- A Shift-drag on the canvas now selects cards within the rectangle at release. Pressing Escape or interrupting the drag restores the original selection.

- If the scheduler disconnects while a file is loading, the file browser and preview now prompt you to reopen the app.
- Adding an official model now names the executor, reviewer or agents still using the previous one and where to change them. The existing service and conversation history stay as they were.
- Selecting a canvas wire clears the card selection. After Select All, Delete and Backspace act on the selected cards even if a wire was selected earlier.
- When a message with several skills failed to send and you then selected only one of them again, its text was sent twice. The latest selection now applies. Skills you did not select again are left out, and the conversation says so.
- If you quit while stopping a run, the conversation now offers a verification button on reopen when process and disk checks are still needed. If the connection drops, you can copy your entire draft, including pasted text longer than the message limit.
- Stopping a restored video job now stops local polling. A missing submission acknowledgement pauses the rest of a batch so the original request can be checked.
- During a canvas drag, Delete, Backspace and the undo and redo shortcuts are ignored until you release the pointer or press Escape. This keeps the canvas visible when a shortcut would remove the source of a connection.
- A Codex notification with missing fields no longer ends the whole turn. It is skipped and its type is shown. Errors from an unsupported Codex interface now name the method.
- After you choose a Codex path, new tasks and Overview show the version and sign-in status detected for that installation.
- Switching CLI paths requires confirmation for a new recipient. Keys containing whitespace are rejected before saving or fetching chat models.
- If a reply is interrupted, the saved partial reply stays in the conversation. The typing bubble no longer repeats it when the next turn starts.
- Existing tasks could fail to open after a restart of the computer.
- The canvas warns before an edit would exceed 500 cards or 2,000 connections and keeps the current selection. Duplicating cards also checks the 4 MiB canvas size limit.
- When a submitted video job has not reported its cost yet, the canvas total now says one cost is unknown instead of showing nothing spent while the job is being checked.
- Switching from a missing canvas file to an available version now restores the preview on the card and in connected cards’ reference lists.
- The remote check rejected models that think before answering.
- A tool call with no recorded outcome from an earlier run now shows an unknown result. Starting a retry leaves that status intact.
- The interface froze for several seconds when hundreds of files were added at once.
- Moving or resizing a canvas card now uses the pointer position at release, even when the last preview frame lags behind.
- Browser sign-in can be canceled while a check is still waiting, and the window says it was canceled. An approval that arrives later is revoked and does not affect a new sign-in.
- Overview excludes declined chat commands and commands that failed to start. Timeouts and unconfirmed process exits no longer appear as successful runs.
- A malformed command from a model could leave the interface blank.
- Panning the canvas now stops at the release position. Pressing Escape or canceling the drag restores the previous view without saving the preview.
- When text already used on a canvas is saved as a key, it is now removed from canvases and generation records too, including canvases that were moved away. File names containing a key are masked in the list of changes.
- After you remove the last model service, you can still retry deleting leftover keys from the model services page.
- Refreshing the worktree just after a file changed could fail with a version error. It now reads the current state as expected.
- Dropping or pasting several images on the canvas now skips unreadable files and explains what went wrong. If pasted text exceeds the limit for one card, the app asks you to paste it in parts. When you edit a title, card or prompt, an oversized paste leaves the original text and selection in place.
- Failed file previews now show the reason and hide the actions for mentioning the file or viewing changes. Old contents are cleared while the preview reloads.
- When a conversation or task needs verification after a restart, approval controls, reminders and shortcuts for the old request are hidden. New requests can still be reviewed.
- If adding a hosted model failed just after the device was revoked on the website, the app kept showing you as signed in. It now returns to the sign-in page and says that the sign-in is no longer valid.
- Project conversations flag unreadable command arguments and show tool names that match built-in properties as unknown operations. Other steps and the overview remain accessible.

- Workflow templates now keep the full text of long template, node and copy names so you can shorten them before saving.

### Limits

Verified only on macOS (Apple silicon). Local ad hoc builds have no Apple ticket. The notarized `104.5.11` build passed checks on the build Mac. Download verification on a second Mac is pending. The system proxy is not used for model requests. Claude Code can be selected but has not been verified with the real tool. [Skills testing](docs/product/acceptance.en.md) covered a public GitHub repository and a read-only Codex CLI turn. Comparing a Skill against a real upstream change remains untested. See the [README](README.md#known-limitations) for the full list.

## 0.1.4 RC5 · Unreleased

*This section describes the sample stage as of 2026-12-18 and is kept as a record. For current features and test results, see Alpha above.*

**Source candidate `v0.1.4-rc.5`.** No prebuilt installer has been published. The workbench footer now shows the full version from the root `package.json`, `0.1.4-rc.5`. The earlier local macOS test ZIP remains at `0.1.4`. Its test results do not cover the source changes below.

### Order sample

The Chinese desktop interface shows Git changes in an isolated sample, asks for approval before each simulated operation, and keeps evidence with the version it describes. C1 checks the original two-column export. C2 checks optional notes. A failed check blocks acceptance for that version. Coding CLI and model connections are planned.

### Changes since the local test package

- The first installation downloads dependencies and Electron. Create `installs` before running `npm start`. On macOS, the launcher builds a separate ad hoc signed `Corvix.app` under `.cache/` with its own development bundle ID and Corvix icon. It verifies the contents and signature before reuse and leaves the official Electron app intact. Tasks remain in `installs/CorvixData/development/`.
- Fault injection requires a matching isolated test profile. The desktop, scheduler and executor validate the launch arguments and directory identity. Invalid or repeated dedicated options are rejected. The old positional fault argument to the scheduler is no longer supported.
- A test launch pairs `--cx-test=<name>` with `--cx-fault=<case>`. Use a new name of 1–32 ASCII letters, digits or hyphens. To recover, reopen with the same test name and omit the fault option. A saved fault cannot trigger another interruption when stopping a recovered operation.
- The executor starts recording test events after validating the launch context and request. Missing events cannot establish what happened before validation.

### Local checks and limits

On macOS 27.3 arm64 with Electron 45.8.1 and system Git, the source build and all 82 tests passed with no skips. The suite includes 54 isolation tests with Electron and Git stand-ins, 12 scheduler startup tests, 8 IPC tests (5 with injected transport conditions), 4 desktop tests, 3 CSV tests and 1 system Git workflow. The macOS host test uses Electron in Node mode. Earlier desktop checks covered rejected requests and nine fault cases in separate sample profiles.

After a write with no recorded result, inspect the diff and verify the process before continuing. A recovered write can retain an unknown result. An operation with no confirmed process identity stays locked.

### Internal scheduler startup

When startup checks reject an argument or the working directory as expected, the internal scheduler exits with code 1 before opening the database. It writes one line to standard error with `CX_STARTUP_INVALID` and a short reason, omitting the input, local paths and stack trace.

The 12 startup tests use an Electron stand-in to prepare directories. They then launch the real scheduler directly without a Git stand-in. Nine tests cover expected rejections. Three verify that unexpected I/O errors, programming errors and failures when opening storage retain their diagnostics. Those diagnostics and other logs may contain paths or stack traces.

### Stopping during a database failure

If the scheduler detects a broken IPC channel while sending a reply, it records one diagnostic and stops sending. It can still exit with a nonzero code. Neither a successful send callback nor an exit code confirms that the recipient received the reply.

The following observations come from the scheduler revision before the new macOS launcher was integrated. In the local `db-after` test, the sample write completed before the database rejected its result. We requested a stop and compared two shutdown sequences.

- **Immediate disconnect.** All three direct Node runs recorded one handled `EPIPE` each. The scheduler exited with code 1. In three Electron runs, the app requested quit as soon as it forwarded the stop request. Each send callback succeeded and the scheduler exited with code 0. We observed no stop reply in the main process or the page before shutdown. The timing of IPC disconnection depends on the desktop shutdown sequence.
- **Controlled shutdown.** In all six Node and Electron runs, the caller received one stop error reply. We waited for the executor and its process group to exit, checked the exit record and read back the task state before closing. The scheduler exited with code 0.

Each interrupted sample had one dispatch and one write. Reopening kept the task locked until the process group had exited and the working tree was verified. The original result stayed unknown. Recovery did not repeat the write or accept the task.

In a separate run with the current development host, all three immediate shutdowns produced one handled `EPIPE` each. The scheduler exited with code 1 and the desktop app with code 0. Each of the three controlled shutdowns delivered one stop error reply and the scheduler exited with code 0. All six tasks retained an unknown result after recovery, without a second write.

With Chromium offline emulation enabled, the page reported `online=false` at load time. Rendering timing, system-wide disconnection, network traffic, other platforms and distribution signing or notarization remain unverified.
