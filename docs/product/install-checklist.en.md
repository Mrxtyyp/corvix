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

## A copied data folder cannot be restored

`CorvixData` and some of its subfolders check their own identity (inode and creation time).

- A copy made with Finder, `cp -Rp` or `ditto` is a new folder. The app refuses it with 目录身份待核实 (folder identity unverified). A copy preserves the content but cannot replace the original folder.
- Moving or renaming the folder within the same disk volume keeps its identity. Moving it to another disk makes a copy.
- Do not edit or delete the `.corvix-local` marker files.

This was checked with a script that calls the app's own folder check. It has not been tried on an installed build.

## Rollback

| ID | Action | Expected | Result |
| --- | --- | --- | --- |
| D1 | Quit the new version, move the new `Corvix.app` away and put back the old one from C1. Do not launch it yet | `CorvixData` is untouched | To verify |
| D2 | Confirm that the new version has not saved model and tool settings or edited an agent, then launch the old version | Canvases and chats open. The old version does not understand the new `cliCatalog` and agent permissions, so do not use it once those have been used | To verify |

There is no verified way to roll back fully after the new version has written data. In that case keep everything as it is and report it in #43. Do not keep switching versions.

## Summary

| Item | Value |
| --- | --- |
| IDs passed, failed and not tested | |
| Does anything block distribution, and why | |
| Environments not covered | |
