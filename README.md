# Pi Agent Mobile · 测试版

当前测试版本 **0.3.18**。首页和「今天」共用 Obsidian 的浅色、深色外观。Obsidian 基础配色设为「跟随系统」时，两页会一起随系统切换。更新说明见 [UI-CHANGELOG.md](UI-CHANGELOG.md)。

Android / iPhone 上的 Obsidian 交互插件：手机聊天，电脑执行模型、Skills、MCP、笔记与命令任务。

**目前仅供测试，不是手机本地运行完整 Pi。** 配套电脑请使用 Pi Agent 0.9.14 或更新的兼容版本，并启用“手机连接”。电脑完整版暂未在本仓库发布。

## 用 BRAT 安装

1. 手机 Obsidian 升级到 **1.11.4 或更新版本**，在第三方插件中安装并启用最新版 **BRAT**（至少 1.1.0）。
2. 打开 BRAT 设置，选择 **Add Beta plugin**，填入：

   ```text
   kabui35783578-cmd/obsidian-pi-agent-mobile
   ```

3. 选择测试版本 **0.3.18**，安装并启用 **Pi Agent Mobile**。已安装旧版的用户，也请在 BRAT 中选择此版本更新。
4. 电脑进入“设置 → Obot → 连接 → 手机连接”，启用连接。远程连接使用自建 HTTPS 中转地址生成远程配对码；局域网或 VPN 连接选择手机能访问的电脑地址生成配对码。
5. 手机打开“Pi Agent Mobile → 电脑连接”，粘贴配对码连接。配对码是 `pi-agent:…` 开头的完整文本，可用扫码工具读取电脑二维码后复制。

从底部 Tasks 进入「今天」，点 Chat 回到原来的聊天或通讯录。Make 可选择创作类型，编辑草稿后再发送。

「今天」的待办读取与勾选需要支持该功能的配套电脑端，沿用已有配对。正式保存以电脑端原笔记为准。助手结果仍通过现有的手机连接读取。

手机聊天支持产物卡片和全屏预览。点击助手回复下方的卡片，或从聊天菜单进入「聊天产物」。可切换版本、编辑草稿源码和确认保存到电脑库。此功能需要配套更新电脑插件，原配对继续使用。

只需安装 Release 中的 `main.js`、`manifest.json`、`styles.css`，由 BRAT 自动处理。不需要下载源码、Node、Pi SDK 或配置账号。默认头像已内嵌，独立 ID `pi-agent-mobile` 不覆盖电脑插件 `pi-agent`。

如果手机通过同步已经装有旧的 **Pi Agent**，请先在手机停用旧插件，再启用 **Pi Agent Mobile**，避免两个手机入口重复注册。电脑端继续使用原来的 Pi Agent。

## 可以测试什么

- 助手通讯录、手机发消息、流式回复、停止任务。
- 总管委派记录、进入子助手会话与共同历史。
- 电脑笔记只读预览、将会话归档为电脑所属文件夹中的 Markdown。
- 前后台恢复、断线重连、重复提交去重、电脑撤销设备。
- 在「助手资料」选择电脑已连接的模型。保存助手默认模型需要电脑端也支持这项功能，旧电脑端会显示更新提示。

手机可使用自建 HTTPS 中转远程连接，也可通过同一局域网或已有 VPN 连接；局域网连接必要时在 Windows 防火墙允许配置的监听端口。远程连接需要配套支持自建中转的电脑端及其生成的远程配对码。电脑必须开机、唤醒并保持 Obsidian 和 Pi Agent 运行。手机锁屏后暂停接收，恢复前台后重新读取进度，电脑上的任务继续执行。

支持新中转协议的电脑端会通过同一条端到端加密连接处理手机请求和推送。旧版电脑端继续使用原有轮询，已有配对可直接使用。

手机无需与电脑同步同一个库。历史与归档默认在电脑；手机发出的任务使用电脑助手现有权限，包含总管已获准的库外文件和终端权限。仅与自己的电脑配对。ChatGPT/API、微信、Bark 与 MCP 凭证留在电脑；手机连接密钥使用本机 Obsidian SecretStorage，不进入插件同步配置。

## 测试与反馈

已检查三文件入口只依赖 Obsidian API，默认头像无需额外资源目录。发布前会执行 TypeScript、构建和入口回归检查，并对下载的 Release 文件核对 SHA-256。现有电脑项目还有加密通信、去重、权限及受控 Pi SDK 测试。

**Android/iPhone 真机安装、配对、系统局域网权限和跨设备往返尚需你测试。** 如有问题，在 Issues 提供手机系统、Obsidian/插件版本、操作步骤及错误文字；不要提交配对码、密钥、账号信息或私人聊天。

## 开发与发布

```sh
npm ci
npm run verify
```

此仓库仅包含手机端源码和必要的浏览器共享模块；来自本地 Pi Agent 开发项目的手机入口，不包含电脑运行进程、账号或个人笔记。修改应先在主开发目录完成，再更新此手机发布目录。

GitHub Actions 在提交时验证构建；版本 tag 必须与 manifest/package/versions 一致（例如 `0.1.0`），随后发布标记为 **Pre-release** 的三文件测试版本。不会提交 Obsidian 社区插件市场。

遵循 [BRAT 开发者指南](https://github.com/TfTHacker/obsidian42-brat/blob/main/BRAT-DEVELOPER-GUIDE.md)。MIT 许可证；Obsidian API 由宿主提供，不包含 Pi、微信、Node 等桌面依赖。

## 第三方表情头像

表情头像引擎与素材移植自 [NX_emotion-ball](https://github.com/jackyrx/NX_emotion-ball/tree/b4f97df96c022e08e24afad266dddf5f62cfb5fd)，版权归 sam70361 所有，按[仅供学习交流许可](licenses/NX_emotion-ball-LICENSE.txt)分发。该许可适用于表情头像引擎与素材，发布文件内附原始许可。
