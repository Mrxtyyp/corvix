[English](CHANGELOG.md) / [简体中文](CHANGELOG.zh-CN.md) · [Getting started](README.md)

# Corvix release notes

## 0.1.4 RC5 · Unreleased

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
