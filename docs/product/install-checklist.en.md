[English](install-checklist.en.md) / [简体中文](install-checklist.md)

# Install and upgrade checklist for a second Mac

Use this list to check first install, upgrade and rollback of the private test DMG on a Mac with Apple silicon other than the maintainer's. The steps come from the README and the source code. **Every item below still needs to be verified on a real machine.** Record results in [#43](https://github.com/iquhe/corvix/issues/43).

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
| A2 | Create a writable folder in your home directory, drag `Corvix.app` into it and eject the disk image | The app is copied out of the read-only image | To verify |
| A3 | Launch the copy | The build is not notarized and macOS may block it. Record the exact message and follow [Apple's guidance](https://support.apple.com/en-us/102445). Leave system security features on | To verify |
| A4 | Look in the folder that holds the app | `CorvixData` appears beside it and contains `local` | To verify |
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

Note the number of canvases and chats and take a screenshot of one canvas first, so you can compare afterwards.

| ID | Action | Expected | Result |
| --- | --- | --- | --- |
| C1 | Quit Corvix and move the old `Corvix.app` elsewhere to keep it | `CorvixData` stays where it is | To verify |
| C2 | Put the new `Corvix.app` in the same folder and launch it | It uses the existing `CorvixData/local` and does not start with empty data | To verify |
| C3 | Repeat B1 to B5 and compare with your notes | Counts and content match | To verify |

## Do not move or copy the data folder

Upgrades and rollbacks replace only `Corvix.app`. Keep the location and name of `CorvixData` and the folder that holds it unchanged.

| Case | Result |
| --- | --- |
| Replace only `Corvix.app` and leave `CorvixData` in place | This is how upgrades work. The folder identity and the paths recorded in tasks stay the same |
| Move or rename `CorvixData` or the folder that holds it | Existing tasks stop working. After a move within the same volume the folder identity check still passes, but tasks record the absolute path of their worktree and report 工作树不存在 (worktree does not exist) |
| Copy it with Finder, `cp -Rp` or `ditto`, or move it to another disk | The app refuses the copy with 目录身份待核实 (folder identity unverified). A copy preserves the content but cannot replace the original folder |

- When tasks exist, do not migrate data by moving or renaming folders. There is no verified way to migrate yet.
- If you have already moved it, quit the app, put the folder back in its original location under its original name, then open the app and check.
- Do not edit or delete the `.corvix-local` marker files.

This was checked with sample folders and a script. `checkDir` checks the folder identity and `resolveWorkspace` checks the worktree path. It has not been tried on an installed build.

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
