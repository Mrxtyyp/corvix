# Windows 签名选型与预算

2026-12-29 调研，面向在中国大陆注册、准备通过官网或 GitHub 直接分发的企业。以下按公开价格估算预算，实际费用以购买时的报价为准。当前测试包未签名，不公开分发。签名凭据、采购、提交给第三方签名和发布都需单独确认。

## 建议

先用免费 Windows CI 跑未签名的本地验收。准备对外分发时，先核对营业执照登记主体、公司地址、可回拨的对公电话、申请人权限及收件地址。参考 [SSL.com 企业核验材料](https://www.ssl.com/how-to/validation-process-for-document-signing-code-signing-and-ev-code-signing-certificates/)及[火山引擎的名称显示提示](https://docs.volcengine.com/docs/CertificateCenter/Purchasecodesigningcertificate?lang=zh)。如需英文发布者名，先让 CA 确认可核验的登记形式，不自行翻译替代法定名称。向能服务本主体的 CA 确认发布者显示名、硬件介质、续费和补发费用。首选企业 OV。优先询价 SSL.com 企业 OV 配云签名，确认可受理本主体、付款及签名服务在国内可用，再按签名次数比价。需要境内采购和硬件令牌交付时，评估火山引擎 DigiCert OV，由维护者在受控的 Windows 签名机上确认版本并签名。不要把令牌、PIN 或私钥交给一般 CI，也不要为签名降低系统安全设置。

| 方案 | 公开成本 | 适用边界 |
| --- | --- | --- |
| [火山引擎 DigiCert OV / EV](https://docs.volcengine.com/docs/certificate-center/Billinginstructions-2-1?lang=zh) | OV 7,750 元/年，EV 11,570 元/年 | 官方参考价格，企业核验后以 UKey 邮寄交付。下单前确认是否另有介质、邮寄等费用。已签发不退款 |
| [SSL.com 企业 OV](https://www.ssl.com/products/software-integrity/code-signing/ov/) | 单年证书 129 美元，加一枚页面列价 379 美元的 YubiKey，首年合计 508 美元，未算税费运费 | 先确认中国大陆企业受理、发货和后续令牌能否复用。云签名需另购服务。不能按证书裸价估算总成本 |
| [SSL.com OV 配云签名](https://www.ssl.com/guide/esigner-pricing-for-code-signing/) | 按年证书 129 美元加 eSigner Tier 1 年付 180 美元估算，共 309 美元/年，含每年 240 次签名 | 超量每次 1 美元。按两个 EXE 加一个 MSI 最少三次估算，每年最多 80 个这样的构建；重签或签其他文件会增加次数。须先确认大陆企业资质、实际套餐与自动化授权 |
| [Azure Artifact Signing](https://azure.microsoft.com/en-gb/products/artifact-signing/) | Basic 每月 9.99 美元，含 5,000 次，全年基础费 119.88 美元 | [公开信任资格名单](https://learn.microsoft.com/en-us/azure/artifact-signing/quickstart)未列中国大陆主体。私有信任不适合向公众直接分发。创建账户即[开始计费](https://azure.microsoft.com/en-us/pricing/details/artifact-signing/) |
| [SignPath Foundation](https://signpath.org/terms) | 合格开源项目可申请免费签名 | 要求满足 OSI 许可及其他条件。当前客户端仓库没有明确的根许可证，商业模式与项目资格需单独核实。签名发布者会是 SignPath Foundation，不能展示为自己的企业证书 |

EV 每年比上述 OV 多 3,820 元。只有客户采购或特定政策明确需要 EV 时再考虑。微软说明[签名和 SmartScreen 声誉](https://learn.microsoft.com/en-us/windows/apps/package-and-deploy/smartscreen-reputation)是不同环节，EV 已无首次自动放行特权。签名有助识别发布者、检测篡改，不能保证全新程序在所有电脑上免提示。macOS 的 Developer ID 不能替代 Windows 代码签名。

## 正式发行前

1. 固定经复核的 Git 提交、构建号和工具版本。开发预览使用 CI 预装的 WiX 3.14.1，[上游已结束社区支持](https://docs.firegiant.com/wix/wix3/)。正式发行前评估受维护版本及其许可费用，重新核对安装与升级行为。
2. 使用受控 Windows 机器，按 CA 支持的方式先签最终的 Corvix.exe 与 CorvixHost.exe，核实第三方二进制原签名。然后生成内嵌 CAB 的 MSI，再对最终 MSI 签名。不要在签名之后重新改写包内容。
3. 采用 SHA-256 文件摘要和可信 RFC 3161 时间戳，逐件验签并核对证书链、时间戳及发布者。参考 [Microsoft SignTool](https://learn.microsoft.com/en-us/windows/win32/seccrypto/signtool)。最后重新生成签名后交付文件的 SHA-256。发布前需另行实现签名构建步骤，当前脚本只有未签名开发流程。
4. 在 Windows 11 标准用户账户，从真实下载入口验证系统提示、快捷方式、正常退出、跨版本升级和卸载。单独验收官方更新通道及拒绝错误签名、篡改和降级，保持 Windows 与 Mac 包严格分离。
