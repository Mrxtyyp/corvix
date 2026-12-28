// 只在同一台 Mac 的同一目录交换两个已核对的应用，不请求管理员权限。
import Foundation
import Darwin

let args = CommandLine.arguments
guard args.count == 5 else { exit(2) }
let original = URL(fileURLWithPath: args[1])
let incoming = URL(fileURLWithPath: args[2])
let stage = incoming.deletingLastPathComponent()
func matches(_ url: URL, _ expected: String) -> Bool {
    var st = stat()
    // Foundation 会把 /private/tmp 展示为 /tmp。与 Node 一致，比较系统真实路径。
    guard let resolved = realpath(url.path, nil) else { return false }
    defer { free(resolved) }
    return String(cString: resolved) == url.path &&
        lstat(url.path, &st) == 0 && (st.st_mode & S_IFMT) == S_IFDIR &&
        String(st.st_ino) == expected
}
guard original.lastPathComponent == "Corvix.app", incoming.lastPathComponent == "Corvix.app",
      original.deletingLastPathComponent().path == stage.deletingLastPathComponent().path,
      stage.lastPathComponent.hasPrefix(".corvix-update-"),
      matches(original, args[3]), matches(incoming, args[4]) else { exit(3) }
if renamex_np(original.path, incoming.path, UInt32(RENAME_SWAP)) != 0 {
    perror("应用交换失败")
    exit(1)
}
