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

We tested this local candidate on macOS 27.3 (Apple silicon, arm64) with Node.js 24.1.0, npm 11.3.0, Apple Git 2.54.0 (`/usr/bin/git`) and Electron 45.8.1. Other environments are unverified.

Run these commands from the root of a fresh, writable copy of the source. The first two steps need internet access to download the locked npm dependencies and Electron. Create the writable `installs` directory before starting the app.

```sh
npm ci --ignore-scripts
npm run runtime
mkdir -p installs
npm start
```

`npm start` builds and launches Corvix. Run it again from the same directory to reopen tasks saved in `installs/CorvixData/development/`.

### Try the order export

The simulator edits real files in an isolated Git repository. RC5 supports built-in samples only. Real coding CLI and model integrations are planned. No account or API key is needed.

1. Create the **订单导出新增可选备注列** task (add an optional notes column). Preview and approve the change in **执行** (Run). Inspect the `orders.cjs` diff in **变更与复核** (Changes & review). Expect **待验证** (unverified).
2. In **执行**, request and approve each check separately. **C1** verifies the original two columns and three fictional orders with the option omitted or `false`. **C2** verifies that `true` appends one column and preserves empty notes, commas, double quotes and embedded line breaks.
3. Compare the actual and expected CSV in **验收** (Acceptance). When both checks pass for this version, select **确认验收** (Confirm acceptance), then **确认记录** (Save). Quit and reopen Corvix to see the saved decision. Acceptance does not commit changes.

Run C2 on a separate fresh sample before applying the change to see how a missing column blocks acceptance.

**Recovery.** Reopen the task and inspect the diff. In a separate test of the locally packaged RC5 app, the app stopped after a write but before recording its result. The diff survived, the result stayed unknown, and no repeat write was observed. If Corvix cannot identify the writer, the task stays read-only. Changes to the lockfile or acceptance criteria invalidate earlier checks.

**Offline scope.** The app enables Chromium offline emulation. Both local launches reported an offline first frame. System-wide disconnection and network traffic remain unverified.

## Verification

After completing setup on the Mac described above, quit the app and run these commands at the repository root. Keep the system Git executable available and the temporary directory writable.

```sh
npm run typecheck
npm run build
npm test
```

All three commands passed locally. The build runs TypeScript checks again and creates the renderer in `dist/`. All 58 tests passed. Of these, 54 use stand-ins for Electron and Git, three check CSV behavior, and one runs an isolated system Git workflow. We separately tested the desktop app with real Git, including recovery. See the [known IPC issue](CHANGELOG.md). This covers the built-in samples. The planned CLI and model integrations remain untested.

## Product and architecture

These documents describe the planned product. Some features are still in development.

- [Product requirements and 16 features](docs/product/requirements.en.md)
- [Eight modules and their responsibilities](docs/architecture/modules.en.md)
- [Nine acceptance scenarios](docs/product/acceptance.en.md)

We plan to group future commits by feature and create annotated tags at milestones that can be independently reproduced.

## Feedback

Report issues through [GitHub Issues](https://github.com/iquhe/corvix/issues). Include the source version, environment, steps, expected result and actual result. Use fictional or redacted examples. Omit credentials, private code, personal paths and customer data.
