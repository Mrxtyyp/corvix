# 桌面账号与官方模型域名迁移

[中文说明](../../README.zh-CN.md) · [English](../../README.md) · [任务 #39](https://github.com/iquhe/corvix/issues/39)

新版固定使用 `https://corvix.cc`。在浅色工作台点击左下角头像打开「登录 / 注册」，可以使用已有账号。无需重新注册。未登录仍可使用本地项目、自备模型和 CLI。

## 入口核对

| 用途 | 主域名下的路径 | 预期 |
|---|---|---|
| 官网、注册、登录 | `/`、`/register`、`/login` | 浏览器使用 HTTPS，www 同路径跳转至主域名 |
| 账号、积分与设备 | `/account`、`/device` | 只在官网输入本人设备显示的一次性代码 |
| 设备密码登录与配对 | `/api/device/login`、`/api/device/start`、`/api/device/approve`、`/api/device/poll` | 浏览器负责批准，客户端轮询。取消或过期后重新获取 |
| 账号状态、登录能力与退出 | `/api/me`、`/api/options`、`/api/logout` | 设备登录与网页登录分开。退出后检查设备状态 |
| 官方模型 | `/api/device/model-key`、`/api/device/revoke-model`、`/v1` | 新授权只保存在本机钥匙串，保存不会直接调用模型 |
| Google 与 GitHub | `/device?via=google`、`/device?via=github` | 仅在官网启用对应提供商后开放。回调使用下列完整地址 |

- Google 回调为 `https://corvix.cc/api/oauth/google/callback`。
- GitHub 回调为 `https://corvix.cc/api/oauth/github/callback`。
- 站点维护者应在上线前和每次续期后核对主域名与 www 的证书、信任链、到期日、自动续期任务和最近一次成功记录。确认 www 跳转保留路径和参数。桌面账号请求不跟随重定向。

## 升级与回退

1. 退出旧版，保留原应用、对应数据目录和版本记录。不要导出或复制钥匙串内容。分别检查全新安装、旧版登录、已有新版登录和自备服务。
2. 账号凭据按站点与数据目录隔离。发现旧条目只提示重新登录，不携带旧凭据访问新站。新登录过期时不尝试旧站。退出新会话不会撤销独立的旧会话，旧设备须另在官网核对。
3. 旧版本没有记录服务来源。原默认官方名称和旧版地址都匹配的服务会暂停使用，密钥仍参与本机脱敏。改过名称或地址的服务需手动核对。只有同一账号、同一模型、唯一匹配且没有自定义媒体或其他模型时才提供原位更新。不同账号、冲突项及多模型配置不作自动迁移。
4. 取消不会签发授权。确认后换用新密钥，保留可匹配服务的编号，原检测和旧外发许可不再适用。核对执行者、复核者与智能体的选择。重新检测可能消耗积分，需另行确认。旧会话或收费状态不明时先在官网核对，不反复点更新。
5. 授权保存失败时先刷新设置。写盘失败会恢复原配置并尝试撤销新授权。若设置已落盘但旧密钥清理失败，新授权也可能被撤销。请在官网核对设备，在设置中重试旧密钥清理，确认后再添加模型。若提示保存或撤销结果未知，不假定回滚成功。
6. 若需回退，先停止外发、确认没有在途任务，退出新版。使用已验证的旧构建及匹配的升级前数据副本，保留新版数据。切回程序不会恢复已替换的模型密钥，不能把新密钥填回旧站。旧端不支持主域名时，暂停官方功能并升级到修正版本。生产站点切换、证书变更和回退另行审批。

## 离线复验

在安装依赖、准备 Electron 运行时的独立客户端检出内执行。账号、密钥、远程响应都用测试替身。不要把真实账号、一次性代码或请求正文写入公开报告。

```sh
npm run build
node --test --test-concurrency=2 test/account.test.mjs test/official-domain.test.mjs test/official-model.test.mjs test/runtime-isolation.test.mjs
node_modules/.bin/electron test/account-oauth.electron.cjs
node_modules/.bin/electron test/account-input.electron.cjs
```
