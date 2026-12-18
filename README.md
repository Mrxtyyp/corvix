[English](README.md) / [简体中文](README.zh-CN.md)

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/assets/corvix-logo-origami-dark.svg">
  <source media="(prefers-color-scheme: light)" srcset="docs/assets/corvix-logo-origami-light.svg">
  <img alt="Corvix" src="docs/assets/corvix-logo-origami-light.svg" width="72" height="72">
</picture>

# Corvix

**Inspect Git changes, run checks, and approve each requirement against a specific version.**

Corvix is a local-first workbench for coding agents. This candidate includes only built-in order samples and a simulated executor. The interface is in Chinese.

**Source candidate `v0.1.4-rc.5` (0.1.4 RC5).** No prebuilt installer has been published. [Release notes](CHANGELOG.md)

![The order sample has changes in orders.cjs. Both requirements are still unverified.](docs/assets/corvix-rc5-workbench-diff.png)

*The Chinese interface in a local RC5 sample shows changes to `orders.cjs` with both requirements still unverified. This screenshot comes from the earlier packaged app and does not establish the verification result for this source candidate.*

## Quick start (RC5)

### Run from source

We tested on macOS 27.3 (Apple silicon, arm64) with Node.js 24.1.0, npm 11.3.0, Apple Git 2.54.0 (`/usr/bin/git`) and Electron 45.8.1. The macOS launcher uses `sips`, `iconutil`, `plutil` and `codesign` from `/usr/bin`. Other environments are unverified.

Run these commands in a fresh, writable source directory. The first installation needs internet access to download the locked npm dependencies and the official Electron runtime. Create a writable `installs` directory before starting. Allow space for one additional local copy of Electron.

```sh
npm ci --ignore-scripts
npm run runtime
mkdir -p installs
npm start
```

`npm start` builds the interface and runs `scripts/start.cjs`. On first launch on macOS, it creates an ad hoc signed `Corvix.app` under `.cache/` with a separate development bundle ID and the Corvix icon. The official Electron installation stays intact. Subsequent launches verify the cached app’s contents and signature before reuse.

The workbench footer shows the full version from the root `package.json`, `0.1.4-rc.5`. The earlier local macOS test ZIP remains at `0.1.4`. Run `npm start` again from the same directory to reopen tasks saved in `installs/CorvixData/development/`.

### Try the order export

The simulator edits real files in an isolated Git repository. RC5 supports built-in samples only. Real coding CLI and model integrations are planned. No account or API key is needed.

1. Create the **订单导出新增可选备注列** task (add an optional notes column). Preview and approve the change in **执行** (Run). Inspect the `orders.cjs` diff in **变更与复核** (Changes & review). Expect **待验证** (unverified).
2. In **执行**, request and approve each check separately. **C1** verifies the original two columns and three fictional orders with the option omitted or `false`. **C2** verifies that `true` appends one column and preserves empty notes, commas, double quotes and embedded line breaks.
3. Compare the actual and expected CSV in **验收** (Acceptance). When both checks pass for this version, select **确认验收** (Confirm acceptance), then **确认记录** (Save). Quit and reopen Corvix to see the saved decision. Acceptance does not commit changes.

Run C2 on a separate fresh sample before applying the change to see how a missing column blocks acceptance.

**Recovery.** Reopen the task and inspect the diff. In a separate test of the locally packaged RC5 app, the app stopped after a write but before recording its result. The diff survived, the result stayed unknown, and no repeat write was observed. If Corvix cannot identify the writer, the task stays read-only. Changes to the lockfile or acceptance criteria invalidate earlier checks.

**Offline scope.** With Chromium offline emulation enabled, the page reported `online=false` at load time. Rendering timing, system-wide disconnection and network traffic have not been verified.

## Verification

After completing setup on the Mac described above, quit the app and run these commands at the repository root. Keep the system Git executable available and the temporary directory writable.

```sh
npm run typecheck
npm run build
npm test
```

All three commands passed locally. The build repeats the type check and writes the interface to `dist/`. All 82 tests passed with no skips on the Mac above.

- 54 isolation tests use stand-ins for Electron and Git.
- 12 scheduler startup tests use an Electron stand-in to prepare directories, then launch the real scheduler directly without a Git stand-in. Nine check expected rejections. Three check that unexpected I/O, programming and database startup errors still surface.
- 8 scheduler IPC tests cover three local workflows and five injected transport conditions.
- 4 desktop tests cover the footer version and macOS startup. The host integration test uses Electron in Node mode and skips when macOS or the installed runtime is unavailable.
- 3 tests cover CSV behavior and 1 exercises an isolated system Git workflow.

For expected argument or directory rejections, the internal scheduler now reports only a short reason before opening the database. Other errors can still include diagnostic details. See the [scope of startup diagnostics](CHANGELOG.md).

These checks cover built-in samples. Real coding CLI and model integrations remain untested. See [IPC delivery and recovery limits](CHANGELOG.md).

## Product and architecture

These documents describe the planned product. Some features are still in development.

- [Product requirements and 16 features](docs/product/requirements.en.md)
- [Eight modules and their responsibilities](docs/architecture/modules.en.md)
- [Nine acceptance scenarios](docs/product/acceptance.en.md)

We plan to group future commits by feature and create annotated tags at milestones that can be independently reproduced.

## Feedback

Report issues through [GitHub Issues](https://github.com/iquhe/corvix/issues). Include the source version, environment, steps, expected result and actual result. Use fictional or redacted examples. Omit credentials, private code, personal paths and customer data.
