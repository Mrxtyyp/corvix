[English](install-checklist.en.md) / [简体中文](install-checklist.md)

# Install and upgrade checklist for a second Mac

Run these checks on a separate Mac with Apple silicon. Record the exact DMG build and download results in [#43](https://github.com/iquhe/corvix/issues/43). Leave system protections enabled.

## Before you start

- Use fictional projects and sample images only. No paid model is needed. Do not run 远程检测 (Remote check) or submit a generation.
- Remove user names, personal paths, accounts and authorization codes from screenshots and notes.
- Mark each item as passed, failed or not tested. For a failure, add the item number, the exact message, whether it can be repeated and a redacted screenshot.

| Environment | Value |
| --- | --- |
| Model and chip (`uname -m` should print `arm64`) | |
| macOS version (`sw_vers`, the package declares 13 as its minimum) | |
| Package file name and app version | |
| App version before the upgrade | |
| Test date | |

## First install

| ID | Action | Expected | Result |
| --- | --- | --- | --- |
| A1 | Run `shasum -a 256 <DMG file>` and compare it with the supplied digest | Exact match. Stop if it differs | To verify |
| A2 | Drag Corvix onto Applications and eject the DMG | The installed copy opens from /Applications | To verify |
| A3 | Launch the copy | Verify the notarized build and the first-launch prompt. Stop if macOS blocks the app. Record the exact message and follow [Apple's guidance](https://support.apple.com/en-us/102445). Leave system security features on | To verify |
| A4 | Choose Corvix → 显示当前数据文件夹 | A new install uses `~/Library/Application Support/Corvix/local`. No new store appears beside the app | To verify |
| A5 | Quit and launch again | The app opens without the first-launch system prompt | To verify |

## Feature checks

| ID | Action | Expected | Result |
| --- | --- | --- | --- |
| B1 | Select 登录 / 注册 (Sign in / Register) at the bottom left | The sign-in page opens. Earlier test builds lack it, so mark those as not applicable | To verify |
| B2 | With a test account, sign in, quit and reopen | Still signed in. Record the exact message if macOS asks for Keychain access | To verify |
| B3 | Select 画布 → 新建画布 → 放一组示例 (Canvas → New canvas → Add example cards), move a card, edit some text, quit and reopen | Positions, text and connections are unchanged | To verify |
| B4 | Create a task from a sample Git repository without sending a request | The task uses a separate worktree and the original folder is unchanged | To verify |
| B5 | Open an existing chat (upgrade only) | The history is complete and no new request is sent | To verify |

## Upgrade

Finish reviews, handoffs, model checks and canvas generation before switching. The switch guard does not cover all of these operations. Note the number of canvases and chats and take a screenshot of one canvas first, so you can compare afterwards.

| ID | Action | Expected | Result |
| --- | --- | --- | --- |
| C1 | Quit Corvix and move the old `Corvix.app` elsewhere to keep it | `CorvixData` stays where it is | To verify |
| C2 | First launch the upgrade in place, quit, then move the app into Applications | Both launches use the original `CorvixData/local` | To verify |
| C3 | Repeat B1 to B5 and compare with your notes | Counts and content match | To verify |
| C4 | In a separate account, install first, link a previous store through the menu, cancel once, confirm, restart and switch back | Cancel keeps the current store. Both stores remain separate and worktrees keep their paths | To verify |

## Do not move or copy the data folder

Upgrades and rollbacks replace only `Corvix.app`. Keep the location and name of `CorvixData` and the folder that holds it unchanged.

| Case | Result |
| --- | --- |
| Replace only `Corvix.app` and leave `CorvixData` in place | This is how upgrades work. The folder identity and the paths recorded in tasks stay the same |
| Move or rename the original store or its parent | The registered path can no longer be used. Quit and restore the original absolute path |
| Copy it with Finder, `cp -Rp` or `ditto`, or move it to another disk | The app refuses the copy with 目录身份待核实 (folder identity unverified). A copy preserves the content but cannot replace the original folder |

- If you installed elsewhere first, choose Corvix → 接续旧版数据… and select the original `CorvixData`. Quit and reopen. Only the location is registered.
- If you have already moved it, quit the app, put the folder back in its original location under its original name, then open the app and check.
- Do not edit or delete the `.corvix-local` marker files.

Leave `~/Library/Application Support/Corvix/location.json` intact. If startup stops, check the disk and original path. Preserve both stores.

## Rollback

**Decide on compatibility before you swap the app.** An old version may misread data written by a new one. For example, it treats a collaboration task accepted in the new version as an ordinary chat, and continuing that chat sends another request. Leaving agents and model settings unedited does not make a rollback safe, because using an existing agent is enough to write a collaboration task.

| ID | Action | Expected | Result |
| --- | --- | --- | --- |
| D1 | Look in #43 for a verified rollback between these two versions. Confirm that the old version supports the current data and that the new version has not written any collaboration task | Continue only if both are confirmed. Otherwise stop the rollback: quit the app, do not launch the old version, keep `CorvixData` and both copies of the app, and report it in #43 | To verify |
| D2 | After D1 passes, quit the new version, move the new `Corvix.app` away, put back the old one from C1 and launch it | Canvases, chats and task states match what you saw before the rollback and no request is sent automatically. If anything differs, quit at once, keep everything as it is and do not continue any chat | To verify |

No pair of versions has passed a rollback check yet. Until one is recorded, the outcome of D1 is to stop.

## Summary

| Item | Value |
| --- | --- |
| IDs passed, failed and not tested | |
| Does anything block distribution, and why | |
| Environments not covered | |

## Additional check for developers

Use Node.js 22, Git and tar in a full checkout that contains commits `7ae87b1` and `4d61329`. The script reads the old source from local Git objects. Run it separately.

```sh
node --test scripts/upgrade-check.mjs
```

The commits correspond to the [early build in #43](https://github.com/iquhe/corvix/issues/43) and the [later build for the second Mac](https://github.com/iquhe/corvix/issues/43#issuecomment-8089560045). Both have the same app version. Identify each by its commit and match the checksum to the exact filename.

The script runs the five checks below for each build. Build `4d61329` also supports workflows, so it gets one additional parallel review check, for eleven checks in total. The old scheduler writes to a temporary test profile. Once it has exited, the script replaces only the scheduler code and starts the current version twice. It uses a CLI stand-in, loopback services and a temporary file for test credentials.

- An upgrade with a patch awaiting approval preserves the worktree lock and versions. The old approval expires. A manual retry requires confirming that the previous process exited.
- After a service timeout, a late reply cannot change the result. Restarting sends nothing. A manual retry adds one request.
- Two read-only chats in the same project resume their own sessions. Switching between them sends nothing.
- If one parallel review finished and the other was interrupted, the upgrade preserves the first result and the second task’s lock. After manual verification, only the missing review can be retried. Restarting invalidates the preview. Confirming a new preview sends one read-only retry.
- A video with a saved job ID is submitted once. The new version checks that ID, retrieves the result and preserves the canvas and cost on the next restart.

These results cover the two one-way source upgrades. The DMG on a second Mac, the system Keychain and rollback still need separate verification. Leave A1–D2 unchanged.
