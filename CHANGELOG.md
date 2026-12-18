[English](CHANGELOG.md) / [简体中文](CHANGELOG.zh-CN.md) · [Getting started](README.md)

# Corvix release notes

## 0.1.4 RC5 · Unreleased

**Source candidate `v0.1.4-rc.5`.** No prebuilt installer has been published. The source manifest reports `0.1.4-rc.5`. The earlier local macOS test package and the version shown in the workbench are both `0.1.4`. The source candidate includes the runtime changes below. Tests of the earlier package do not cover those changes.

### Order sample

The Chinese desktop interface shows Git changes in an isolated sample, asks for approval before each simulated operation, and keeps evidence with the version it describes. C1 checks the original two-column export. C2 checks optional notes. A failed check blocks acceptance for that version. Coding CLI and model connections are planned.

### Changes since the local test package

- Fault injection requires a matching isolated test profile. The desktop, scheduler and executor validate the launch arguments and directory identity. Invalid or repeated dedicated options are rejected. The old positional fault argument to the scheduler is no longer supported.
- A test launch pairs `--cx-test=<name>` with `--cx-fault=<case>`. Use a new name of 1–32 ASCII letters, digits or hyphens. To recover, reopen with the same test name and omit the fault option. A saved fault cannot trigger another interruption when stopping a recovered operation.
- The executor starts recording test events after validating the launch context and request. Missing events cannot establish what happened before validation.

### Local checks and limits

We built the source and tested startup, acceptance and reopening with Electron 45.8.1 and system Git on macOS arm64. In fresh sample profiles we exercised rejected requests and all nine fault cases. The 54 isolation tests use stand-ins for Electron and Git. Additional tests exercise CSV output and real local Git repositories. These local checks do not establish release readiness.

After a write with no recorded result, inspect the diff and verify the process before continuing. A recovered write can retain an unknown result. An operation with no confirmed process identity stays locked.

**Known issue.** In the `db-after` test, disconnecting IPC immediately after requesting a stop can cause `EPIPE` and scheduler exit code 1. Waiting for the stop response, executor exit and a state update before closing the channel gave scheduler exit code 0. Neither exit code establishes the outcome of the interrupted operation.

The app uses Chromium offline emulation. System-wide disconnection, network traffic, other platforms and a new signed or notarized package have not been verified.
