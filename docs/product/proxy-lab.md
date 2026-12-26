# 代理回环测试环境

用来离线验证复核请求走没走代理。模拟代理和模拟复核服务都只监听 `127.0.0.1`，不读取也不修改本机的代理设置。产品的复核发送层已经接入 `runtime/proxy.cjs`，只读取调用方显式传入的 `https_proxy`、`HTTPS_PROXY`、`no_proxy` 和 `NO_PROXY`。

## 运行

```bash
node --test test/proxy-lab.test.mjs
node --test test/review-proxy.test.mjs
```

需要 macOS 自带的 `/usr/bin/openssl`，用来现做一张自签证书。证书只放在临时目录，测试结束就删除，不加进系统信任。

其中“设置页远程检测”用例启动隔离调度器，仅给该子进程传入本地证书。它核对文本响应、工具调用和工具结果回传三个请求均经指定代理，代理认证只出现在 CONNECT 请求，模型认证只交给模拟服务。小写代理地址带无效路径时，检测在第一步停止，即使大写变量仍有效也不会继续。

## 在新测试里使用

```js
import { proxyLab, send } from './helpers/proxy-lab.mjs'

const lab = await proxyLab(t, { respond: (body, n) => ({ status: 200, text: '{}' }) })
await send(lab, { proxy: lab.proxy })
lab.requests[0].via // 'proxy' 或 'direct'
```

| 要模拟的情况 | 做法 |
| --- | --- |
| 直连例外 | 不传 `proxy`，由 `runtime/proxy.cjs` 的 `route()` 决定 |
| 代理端口关闭 | `await lab.stopProxy()` |
| 代理返回 502 | `lab.mode = 'broken'` |
| 代理收下连接但不回复 | `lab.mode = 'silent'` |
| 代理要求账号 | `proxyLab(t, { auth: '用户:密码' })` |
| 服务一直不回复 | `respond` 返回 `null` |

`lab.tunnels` 是代理看到的连接，`lab.requests` 是服务收到的请求。`closed` 为真表示回复完成前连接已断开。

`send()` 是自检用的参考客户端。产品的真实复核发送函数会通过 HTTP CONNECT 隧道复用这两份记录。直连时需要传入 `lab.lookup` 和 `lab.ca`，模拟域名 `review.corvix.test` 才能指向本机并通过证书校验。产品测试使用回环地址或测试进程临时信任证书，不修改系统信任库。

## 不会访问公网

代理只转发登记过的模拟域名，其他目标返回 403，不解析、不连接。`lab.lookup` 对其他域名直接报错。

## 未覆盖

真实代理软件、系统网络设置、PAC 文件、SOCKS 代理，以及到代理本身的 TLS 连接。
