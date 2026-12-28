## 版本接口 v1

`GET /api/releases/latest?platform=darwin&arch=arm64&channel=stable`

只读、匿名，无需登录。platform、arch 必传，channel 可选，默认 stable，可传 beta。两个通道独立，不回退或混用，未开放或暂停时返回 HTTP 200 和 `{"available":false}`，不附下载链接。参数错误 400，限流 429，服务错误 5xx。错误、缺字段与未批准均不显示可下载按钮。禁止猜测链接或使用 GitHub latest 代替。

可用时 HTTP 200，JSON 顶层按以下字段提供。以下示例仅用于联调，非开放官网发布指令。

```json
{
  "available": true, "approved": true,
  "platform": "darwin", "arch": "arm64", "channel": "beta",
  "version": "0.1.4-rc.5", "build": "104.5.11",
  "commit": "f5771b4e88153729140cad52bcd877b5cc1fe97b",
  "tag": "v0.1.4-rc.5-build.104.5.11",
  "fileName": "Corvix-104.5.11-f5771b4-arm64-notarized.dmg",
  "downloadUrl": "https://github.com/iquhe/corvix/releases/download/v0.1.4-rc.5-build.104.5.11/Corvix-104.5.11-f5771b4-arm64-notarized.dmg",
  "sha256": "fe4ae8e096238fe4042d9a359c0657de99a9011975bc76d134f20f421de40aaa", "size": 131227859,
  "publishedAt": "2026-12-28T15:29:27Z",
  "releaseNotes": ["已签名并通过 Apple 公证。"],
  "releaseNotesEn": ["Signed and notarized by Apple."]
}
```

版本和三段构建号用字符串，大小为字节，时间为 UTC RFC 3339，更新说明为纯文本数组。仅接受 iquhe/corvix 对应版本的 GitHub Release 公证 DMG。默认稳定版，用户主动选择内测通道。无强制更新。官网只渲染批准的元数据，安装前另作安全核验。

## 客户端行为

- 源码版本与构建号分开显示。稳定版只接收正式版本，内测通道只接收 beta.N 或 rc.N。按数字比较主、次、修订号，再比较 beta、rc、正式版。同版本只接受更大的三段构建号。切换通道立即作废当前候选。
- 默认不开启定期检查。用户可在「关于 Corvix」开启，开启后每次启动和持续运行满 24 小时检查一次。手动检查也无需登录。只请求目标平台、架构和通道，不上传项目、账号或本机版本。检查不会触发下载。
- 安装包最大 1 GiB。只接受指定发行路径，可跟随 GitHub 到 release-assets.githubusercontent.com 的 HTTPS 跳转。对包大小、SHA-256、Apple 准入、开发团队、应用标识、版本和完整提交号分别校验。切勿绕过系统拦截。
- 选择「稍后」会在本次运行内保留已验证的候选。选择「更新并重启」后会再次核对服务端是否仍批准该版本。安装需要原名 Corvix.app、可写入的同卷目录和有效的开发者签名。源码版可检查，不能直接安装。
- 准备阶段出错，原应用不变。交换完成但提交重启请求同步失败时尝试换回。系统异步启动失败时请核对应用版本和数据备份，保留现场，不要用旧版强行打开新库。成功加载新版本后，只把已核对目录身份的上一个应用移入废纸篓。不能核实时保留原目录。

[维护者构建和发布说明](../../scripts/macos/README.md) · [验收记录](acceptance.md#a22-update)
